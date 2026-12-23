import { wrapLanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forcedCallMiddleware } from '@/server/chat/forced-call';
import { fallbackMiddleware } from '@/server/chat/model';

type Options = Parameters<MockLanguageModelV4['doStream']>[0];
type Stream = Awaited<ReturnType<MockLanguageModelV4['doStream']>>['stream'];
type Part = Stream extends ReadableStream<infer Item> ? Item : never;

const USAGE = {
  inputTokens: { total: 10, noCache: 1, cacheRead: 9, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
};
const FINISH: Part = {
  type: 'finish',
  finishReason: { unified: 'stop', raw: 'stop' },
  usage: USAGE,
};
const tool = (name: string) => ({
  type: 'function' as const,
  name,
  inputSchema: { type: 'object' as const },
});
const FORCED: Options = {
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  tools: [tool('look'), tool('book')],
  toolChoice: { type: 'tool', toolName: 'look' },
};

const text = (...deltas: string[]): Part[] => [
  { type: 'text-start', id: 't' },
  ...deltas.map((delta): Part => ({ type: 'text-delta', id: 't', delta })),
  { type: 'text-end', id: 't' },
];

function model(parts: Part[], failure?: Error) {
  return new MockLanguageModelV4({
    doStream: async () => {
      const left = [...parts];
      return {
        stream: new ReadableStream<Part>({
          pull(controller) {
            const next = left.shift();
            if (next) controller.enqueue(next);
            else if (failure) controller.error(failure);
            else controller.close();
          },
        }),
      };
    },
  });
}

async function run(source: MockLanguageModelV4, options: Options = FORCED) {
  const wrapped = wrapLanguageModel({
    model: source,
    middleware: forcedCallMiddleware,
  });
  const { stream } = await wrapped.doStream(options);
  const reader = stream.getReader();
  const parts: Part[] = [];
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) return { parts, error: null };
      parts.push(next.value);
    }
  } catch (error) {
    return { parts, error };
  }
}

const callsIn = (parts: Part[]) =>
  parts.flatMap((part) =>
    part.type === 'tool-call' ? [[part.toolName, part.input]] : [],
  );

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('forcedCallMiddleware', () => {
  it('turns a written call into the parts of a real one, with the usage kept', async () => {
    const { parts } = await run(
      model([...text('{"name":"look",', '"arguments":{"day":1}}'), FINISH]),
    );
    const id = expect.stringMatching(/^written-.+/);
    expect(parts).toEqual([
      { type: 'tool-input-start', id, toolName: 'look' },
      { type: 'tool-input-delta', id, delta: '{"day":1}' },
      { type: 'tool-input-end', id },
      {
        type: 'tool-call',
        toolCallId: id,
        toolName: 'look',
        input: '{"day":1}',
      },
      { ...FINISH, finishReason: { unified: 'tool-calls', raw: 'stop' } },
    ]);
  });

  it.each([
    ['flat arguments', '{"name":"look","day":1}', '{"day":1}'],
    ['parameters', '{"name":"look","parameters":{"day":1}}', '{"day":1}'],
    [
      'arguments as text',
      '{"name":"look","arguments":"{\\"day\\":1}"}',
      '{"day":1}',
    ],
    ['no arguments', ' {"name":"look","arguments":null}\n', '{}'],
  ])('reads %s', async (_, written, input) => {
    const { parts } = await run(model([...text(written), FINISH]));
    expect(callsIn(parts)).toEqual([['look', input]]);
  });

  it('makes each call of a list under its own id, for any offered tool when one is required', async () => {
    const written =
      '[{"name":"look","arguments":{}},{"name":"book","arguments":{}},{"name":"rm","arguments":{}}]';
    const source = () => model([...text(written), FINISH]);
    const required = await run(source(), {
      ...FORCED,
      toolChoice: { type: 'required' },
    });
    expect(callsIn(required.parts)).toEqual([
      ['look', '{}'],
      ['book', '{}'],
    ]);
    const ids = required.parts.flatMap((part) =>
      part.type === 'tool-call' ? [part.toolCallId] : [],
    );
    expect(new Set(ids).size).toBe(2);
    expect(callsIn((await run(source())).parts)).toEqual([['look', '{}']]);
  });

  it.each([
    '{"name":"rm","arguments":{}}',
    '{"name":"look","arguments":[1]}',
    '{"name":"look","arguments":"soon"}',
    '{"name":"look"',
    '{',
    '[{"name":',
    '["look"]',
    '{"day":1}',
    '```json\n{"name":"look"}\n```',
  ])('drops JSON that is no valid call: %j', async (written) => {
    const { parts } = await run(model([...text(...written), FINISH]));
    expect(parts).toEqual([FINISH]);
  });

  it.each(['[', '```json', '```json\n[ '])(
    'keeps only the words before JSON cut at its start: %j',
    async (cut) => {
      const { parts } = await run(
        model([...text('Let me look. ', cut), FINISH]),
      );
      const shown = parts.map((part) =>
        part.type === 'text-delta' ? part.delta : '',
      );
      expect(shown.join('')).toBe('Let me look. ');
    },
  );

  it.each([
    'Which day suits you?',
    'See [the contact page](/contact).',
    '<|DSML| calls>',
    'Sets look like {a, b}.',
  ])('releases other text part by part, unchanged: %j', async (words) => {
    const parts = [...text(...words), FINISH];
    expect((await run(model(parts))).parts).toEqual(parts);
  });

  it('keeps the words before a real call in their place and does not repeat the call', async () => {
    const call: Part = {
      type: 'tool-call',
      toolCallId: 'c',
      toolName: 'look',
      input: '{}',
    };
    const words = text('Let me look.');
    const { parts } = await run(
      model([...words, call, ...text('{"name":"look"}'), FINISH]),
    );
    expect(parts).toEqual([...words, call, FINISH]);
  });

  it('shows the held words, then fails, when the stream breaks', async () => {
    const failure = new Error('cut');
    const words = text('One moment').slice(0, 2);
    expect(await run(model(words, failure))).toEqual({
      parts: words,
      error: failure,
    });
    const part: Part = { type: 'error', error: failure };
    expect((await run(model([...words, part]))).parts).toEqual([
      ...words,
      part,
    ]);
  });

  it('counts held text as an answer: no fallback once the chosen model has written', async () => {
    const other = model([...text('From the other.'), FINISH]);
    const served: string[] = [];
    const wrapped = wrapLanguageModel({
      model: model(text('{"name":').slice(0, 2), new Error('cut')),
      middleware: [
        forcedCallMiddleware,
        fallbackMiddleware(other, (which) => served.push(which)),
      ],
    });
    const { stream } = await wrapped.doStream(FORCED);
    await expect(stream.getReader().read()).rejects.toThrow('cut');
    expect(other.doStreamCalls).toHaveLength(0);
    expect(served).toEqual(['chosen']);
  });

  it.each([undefined, { type: 'auto' as const }, { type: 'none' as const }])(
    'hands over the very same stream when nothing is forced (%j)',
    async (toolChoice) => {
      const stream = new ReadableStream<Part>();
      const wrapped = wrapLanguageModel({
        model: new MockLanguageModelV4({ doStream: async () => ({ stream }) }),
        middleware: forcedCallMiddleware,
      });
      const result = await wrapped.doStream({ ...FORCED, toolChoice });
      expect(result.stream).toBe(stream);
    },
  );
});
