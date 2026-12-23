import { jsonSchema, streamText, tool, wrapLanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  chatCallOptions,
  chatModel,
  FALLBACK_MODEL,
  fallbackMiddleware,
} from '@/server/chat/model';
import {
  CHAT_MODELS,
  type ChatModelId,
  serverConfig,
} from '../../../site.config';

type Stream = Awaited<ReturnType<MockLanguageModelV4['doStream']>>['stream'];
type Part = Stream extends ReadableStream<infer Item> ? Item : never;

const USAGE = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
};

function streaming(parts: Part[]): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream<Part>({
        start(controller) {
          for (const part of parts) controller.enqueue(part);
          controller.close();
        },
      }),
    }),
  });
}

const answer = (text: string): Part[] => [
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: text },
  { type: 'text-end', id: 't' },
  {
    type: 'finish',
    finishReason: { unified: 'stop', raw: undefined },
    usage: USAGE,
  },
];

async function reply(
  primary: MockLanguageModelV4,
  fallback: MockLanguageModelV4,
) {
  const result = streamText({
    model: wrapLanguageModel({
      model: primary,
      middleware: fallbackMiddleware(fallback),
    }),
    prompt: 'hi',
    onError: () => {},
  });
  let text = '';
  for await (const part of result.stream) {
    if (part.type === 'text-delta') text += part.text;
  }
  return text;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('fallbackMiddleware', () => {
  it('answers with glm when the chosen model is rate limited (3021), and says why', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const limited = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error(
          '3021: rate limiting: inference request per min rate reached',
        );
      },
    });
    expect(await reply(limited, streaming(answer('From glm.')))).toBe(
      'From glm.',
    );
    expect(warn).toHaveBeenCalledWith('chat: model fallback', {
      reason: 'rate_limit',
    });
  });

  it('switches on an error part before the first token, without the candidate-only options', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = streaming([
      { type: 'stream-start', warnings: [] },
      { type: 'error', error: new TypeError('upstream') },
    ]);
    const fallback = streaming(answer('From glm.'));
    expect(await reply(broken, fallback)).toBe('From glm.');
    expect(fallback.doStreamCalls[0]?.providerOptions).toBeUndefined();
  });

  it('switches when the stream itself errors before the first token', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const erroring = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream<Part>({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
            controller.error(new Error('3021: rate limiting'));
          },
        }),
      }),
    });
    const served: string[] = [];
    const result = streamText({
      model: wrapLanguageModel({
        model: erroring,
        middleware: fallbackMiddleware(
          streaming(answer('From glm.')),
          (which) => served.push(which),
        ),
      }),
      prompt: 'hi',
      onError: () => {},
    });
    let text = '';
    for await (const part of result.stream) {
      if (part.type === 'text-delta') text += part.text;
    }
    expect(text).toBe('From glm.');
    expect(served).toEqual(['fallback']);
  });

  it('switches when the stream ends in error before the first token', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cut = streaming([
      { type: 'stream-start', warnings: [] },
      {
        type: 'finish',
        finishReason: { unified: 'error', raw: 'stream-truncated' },
        usage: USAGE,
      },
    ]);
    expect(await reply(cut, streaming(answer('From glm.')))).toBe('From glm.');
  });

  it('keeps the chosen model once it has started answering', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fallback = streaming(answer('From glm.'));
    expect(await reply(streaming(answer('From deepseek.')), fallback)).toBe(
      'From deepseek.',
    );
    expect(fallback.doStreamCalls).toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('reports a request once, however often both models refuse it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const refuse = async () => {
      throw new Error('3040: Capacity temporarily exceeded');
    };
    const served: string[] = [];
    const middleware = fallbackMiddleware(
      new MockLanguageModelV4({ doStream: refuse }),
      (which) => served.push(which),
    );
    const model = wrapLanguageModel({
      model: new MockLanguageModelV4({ doStream: refuse }),
      middleware,
    });
    await expect(
      model.doStream({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      }),
    ).rejects.toThrow('3040');
    expect(served).toEqual([]);
  });
});

const DEEPSEEK = '@cf/deepseek-ai/deepseek-v4.1-flash-1017';
const RAW_USAGE = {
  prompt_tokens: 1000,
  completion_tokens: 20,
  total_tokens: 1020,
  prompt_tokens_details: { cached_tokens: 900 },
};

function sse(...events: unknown[]) {
  return new Response(
    [...events.map((event) => JSON.stringify(event)), '[DONE]']
      .map((data) => `data: ${data}\n\n`)
      .join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

const said = (content: string) =>
  sse(
    { choices: [{ index: 0, delta: { content } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: RAW_USAGE },
  );

type Sent = { model: string; input: unknown; options: unknown };

function isAi(value: unknown): value is Ai {
  return typeof value === 'object' && value !== null && 'run' in value;
}

// A binding whose private state breaks when `run` loses its `this`, as the
// real one's does.
class FakeAi {
  aiGatewayLogId = null;
  #sent: Sent[] = [];
  #answers: Array<() => Response>;
  constructor(answers: Array<() => Response>) {
    this.#answers = answers;
  }
  async run(model: string, input: unknown, options: unknown) {
    this.#sent.push({ model, input, options });
    const next = this.#answers.shift();
    if (!next) throw new Error('unexpected request');
    return next();
  }
  get sent() {
    return this.#sent;
  }
}

async function ask(
  answers: Array<() => Response>,
  model: ChatModelId = DEEPSEEK,
  aiGatewayName: string | null = null,
) {
  const binding: unknown = new FakeAi(answers);
  if (!isAi(binding) || !(binding instanceof FakeAi)) throw new Error('fake');
  const served: string[] = [];
  const chat = await chatModel(
    binding,
    { ...serverConfig('production').assistant, model, aiGatewayName },
    'session-1',
    (which) => served.push(which),
  );
  if (chat === null) throw new Error('no model');
  const result = streamText({
    model: chat,
    prompt: 'hi',
    maxRetries: 0,
    ...chatCallOptions(model),
    onError: () => {},
  });
  let text = '';
  for await (const part of result.stream) {
    if (part.type === 'text-delta') text += part.text;
  }
  return { sent: binding.sent, served, text, result };
}

const refused =
  (message: string, status = 429) =>
  () =>
    Response.json({ internalCode: 3021, message, name: 'AiError' }, { status });

describe('chatModel', () => {
  const unlogged = {
    id: 'default',
    skipCache: true,
    collectLog: false,
    metadata: { site: 'zenetlabs-web' },
  };

  it('sends the chosen model an unlogged, uncached request with reasoning off', async () => {
    const { sent, served, text } = await ask([() => said('Hello.')]);
    expect(text).toBe('Hello.');
    expect(served).toEqual([DEEPSEEK]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      model: DEEPSEEK,
      input: { reasoning_effort: 'none', temperature: 0.5, stream: true },
      options: { extraHeaders: { 'x-session-affinity': 'session-1' } },
    });
    expect(sent[0]?.input).not.toHaveProperty('chat_template_kwargs');
    expect(sent[0]?.options).toHaveProperty('gateway', unlogged);
  });

  it.each(CHAT_MODELS)(
    'makes a forced call that %s wrote as text, billed once to it',
    async (model) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const binding: unknown = new FakeAi([
        () => said('{"name":"look","arguments":{"day":1}}'),
      ]);
      if (!isAi(binding)) throw new Error('fake');
      const served: string[] = [];
      const chat = await chatModel(
        binding,
        { ...serverConfig('production').assistant, model },
        'session-1',
        (which) => served.push(which),
      );
      if (chat === null) throw new Error('no model');
      const result = streamText({
        model: chat,
        prompt: 'hi',
        tools: { look: tool({ inputSchema: jsonSchema({ type: 'object' }) }) },
        toolChoice: { type: 'tool', toolName: 'look' },
      });
      expect(await result.toolCalls).toMatchObject([
        { toolName: 'look', input: { day: 1 } },
      ]);
      expect(await result.text).toBe('');
      expect(await result.finishReason).toBe('tool-calls');
      expect(await result.totalUsage).toMatchObject({
        inputTokens: 1000,
        outputTokens: 20,
        inputTokenDetails: { cacheReadTokens: 900 },
      });
      expect(served).toEqual(model === FALLBACK_MODEL ? [] : [model]);
    },
  );

  it('keeps every model it can run out of the gateway log and cache', async () => {
    for (const model of CHAT_MODELS) {
      const { sent } = await ask([() => said('Hello.')], model);
      expect(sent[0]?.options, model).toHaveProperty('gateway', unlogged);
    }
  });

  it('switches thinking off for glm through its template, not an effort', async () => {
    const { sent } = await ask([() => said('Hello.')], FALLBACK_MODEL);
    expect(sent[0]?.input).toHaveProperty('chat_template_kwargs', {
      enable_thinking: false,
    });
    expect(sent[0]?.input).not.toHaveProperty('reasoning_effort');
  });

  it('uses a named gateway when one is set', async () => {
    const { sent } = await ask([() => said('Hello.')], DEEPSEEK, 'our-own');
    expect(sent[0]?.options).toHaveProperty('gateway', {
      ...unlogged,
      id: 'our-own',
    });
  });

  it.each([
    [
      'a thrown binding error',
      () => {
        throw new Error('3021: rate limiting: inference request per min rate');
      },
    ],
    ['a refusal that says so', refused('rate limiting: inference request')],
    ['a refusal with only the code', refused('AiError')],
    ['another status', refused('AiError', 400)],
    [
      'an error inside the stream',
      () => sse({ error: { message: '3021: rate limiting' } }),
    ],
  ])('goes to glm once on a 3021: %s', async (_, limited) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { sent, served, text } = await ask([
      limited,
      () => said('From glm.'),
    ]);
    expect(text).toBe('From glm.');
    expect(warn).toHaveBeenCalledWith('chat: model fallback', {
      reason: 'rate_limit',
    });
    expect(served).toEqual([FALLBACK_MODEL]);
    expect(sent.map((request) => request.model)).toEqual([
      DEEPSEEK,
      FALLBACK_MODEL,
    ]);
    expect(sent[1]).toMatchObject({
      input: { chat_template_kwargs: { enable_thinking: false } },
      options: { extraHeaders: { 'x-session-affinity': 'session-1' } },
    });
    expect(sent[1]?.options).toHaveProperty('gateway', unlogged);
    expect(sent[1]?.input).not.toHaveProperty('reasoning_effort');
  });

  it('names any other failure and adds no request of its own', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { sent } = await ask([
      () => Response.json({ message: 'upstream' }, { status: 500 }),
      () => said('From glm.'),
    ]);
    expect(sent).toHaveLength(2);
    expect(warn).toHaveBeenCalledWith('chat: model fallback', {
      reason: 'CloudflareAIError',
    });
  });

  it('reports usage with the cached input tokens', async () => {
    const { result } = await ask([() => said('Hello.')]);
    const usage = await result.totalUsage;
    expect(usage.inputTokens).toBe(1000);
    expect(usage.inputTokenDetails.cacheReadTokens).toBe(900);
    expect(usage.outputTokens).toBe(20);
  });
});

describe('chatCallOptions', () => {
  it('gives every model a temperature and nothing else', () => {
    expect(chatCallOptions(DEEPSEEK)).toEqual({ temperature: 0.5 });
    expect(chatCallOptions('@cf/zai-org/glm-4.7-flash')).toEqual({
      temperature: 0.5,
    });
    for (const model of CHAT_MODELS) {
      expect(chatCallOptions(model).temperature).toBeGreaterThan(0);
    }
  });
});
