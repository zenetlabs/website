import { streamText, wrapLanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatCallOptions, fallbackMiddleware } from '@/server/chat/model';
import { CHAT_MODELS } from '../../../site.config';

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

  it('keeps the chosen model once it has started answering', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fallback = streaming(answer('From glm.'));
    expect(await reply(streaming(answer('From deepseek.')), fallback)).toBe(
      'From deepseek.',
    );
    expect(fallback.doStreamCalls).toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('chatCallOptions', () => {
  it('turns reasoning off per call for the bake-off candidates ("none": Workers AI reads null as high)', () => {
    for (const model of [
      '@cf/deepseek-ai/deepseek-v4.1-flash-1017',
      '@cf/thinkingmachines/inkling-2-small',
    ] as const) {
      expect(chatCallOptions(model)).toEqual({
        temperature: 0.5,
        providerOptions: { 'workers-ai': { reasoning_effort: 'none' } },
      });
    }
  });

  it('gives every model a temperature, glm 0.5 with no per-call switch', () => {
    expect(chatCallOptions('@cf/zai-org/glm-4.7-flash')).toEqual({
      temperature: 0.5,
    });
    for (const model of CHAT_MODELS) {
      expect(chatCallOptions(model).temperature).toBeGreaterThan(0);
    }
  });
});
