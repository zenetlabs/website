import { CloudflareAIError, createAI } from 'agents/models/ai-sdk';
import {
  type LanguageModel,
  type LanguageModelMiddleware,
  wrapLanguageModel,
} from 'ai';
import { isRecord } from '@/lib/is-record';
import { noop } from '@/lib/time';
import { forcedCallMiddleware } from '@/server/chat/forced-call';
import { errorName } from '@/server/responses';
import type { AssistantServerConfig, ChatModelId } from '../../../site.config';

// Thinking is on by default for these models and bills inside the output budget,
// so each candidate gets the switch it needs: glm takes a template setting, the
// reasoning candidates need `reasoning_effort: "none"`.
function settingsFor(model: ChatModelId) {
  return model === '@cf/zai-org/glm-4.7-flash'
    ? { chatTemplateKwargs: { enable_thinking: false } }
    : {};
}

const REASONS_BY_DEFAULT = new Set<ChatModelId>([
  '@cf/deepseek-ai/deepseek-v4.1-flash-1017',
  '@cf/thinkingmachines/inkling-2-small',
]);

// createAI has no way to say "none": its type stops at null, which it rewrites
// to glm's template setting. The binding is the last place before Workers AI.
function withReasoningOff(ai: Ai): Ai {
  return new Proxy(ai, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== 'function') return value;
      if (key !== 'run') return value.bind(target);
      return (model: unknown, input: unknown, options: unknown) =>
        Reflect.apply(value, target, [
          model,
          isRecord(input) ? { ...input, reasoning_effort: 'none' } : input,
          options,
        ]);
    },
  });
}

type CallOptions = { temperature: number };

const CALL_OPTIONS: Record<ChatModelId, CallOptions> = {
  '@cf/zai-org/glm-4.7-flash': { temperature: 0.5 },
  '@cf/google/gemma-4-26b-a4b-it': { temperature: 0.2 },
  '@cf/meta/llama-4-scout-17b-16e-instruct': { temperature: 0.2 },
  '@cf/deepseek-ai/deepseek-v4.1-flash-1017': { temperature: 0.5 },
  '@cf/thinkingmachines/inkling-2-small': { temperature: 0.5 },
};

// What every streamText call of a turn sends for the model; the scripted model
// ignores it.
export function chatCallOptions(model: ChatModelId | 'fake'): CallOptions {
  return model === 'fake' ? { temperature: 0 } : CALL_OPTIONS[model];
}

// The gateway Cloudflare creates on an account's first request through it.
const DEFAULT_GATEWAY = 'default';

// The model that answers a request the chosen one cannot.
export const FALLBACK_MODEL = '@cf/zai-org/glm-4.7-flash';

// Stream parts that mean the model has started answering: past them, an error
// is the turn's, not a reason to switch.
const ANSWER_PARTS = new Set([
  'text-start',
  'text-delta',
  'reasoning-start',
  'reasoning-delta',
  'tool-input-start',
  'tool-input-delta',
  'tool-call',
  'finish',
]);

// The words of a failure, wherever createAI left them: a refused call carries
// Workers AI's answer in the body, an error inside the stream is a bare object.
function failureText(error: unknown): string {
  if (error instanceof CloudflareAIError) {
    return `${error.message} ${error.responseBody ?? ''}`;
  }
  if (error instanceof Error) return error.message;
  return isRecord(error) ? JSON.stringify(error) : String(error);
}

// Workers AI's per-minute limit is error 3021 ("rate limiting: inference
// request per min rate reached"); anything else is logged by its name.
function fallbackReason(error: unknown): string {
  return /\b3021\b|rate limit/i.test(failureText(error))
    ? 'rate_limit'
    : errorName(error);
}

type PartOf<S> = S extends ReadableStream<infer Part> ? Part : never;

// A request the chosen model refuses, or that fails before its first token,
// goes to the fallback model instead, so the turn never fails for it. Only
// that request: the next step asks the chosen model again.
type WrapStream = NonNullable<LanguageModelMiddleware['wrapStream']>;
type StreamCall = Parameters<WrapStream>[0];
type StreamingModel = {
  doStream: (
    params: StreamCall['params'],
  ) => PromiseLike<Awaited<ReturnType<StreamCall['doStream']>>>;
};

// `served` hears which model answered each request, so the turn is billed at
// that model's rates. A request both models refuse is not reported: the AI SDK
// may retry it, and the list has one entry per answered request.
export function fallbackMiddleware(
  fallback: StreamingModel,
  served: (which: 'chosen' | 'fallback') => void = noop,
): LanguageModelMiddleware {
  return {
    wrapStream: async ({ doStream, params }) => {
      const switchModel = async (error: unknown) => {
        console.warn('chat: model fallback', { reason: fallbackReason(error) });
        const answer = await fallback.doStream({
          ...params,
          providerOptions: undefined,
        });
        served('fallback');
        return answer;
      };
      let primary: Awaited<ReturnType<typeof doStream>>;
      try {
        primary = await doStream();
      } catch (error) {
        return switchModel(error);
      }
      const reader = primary.stream.getReader();
      const head: Array<PartOf<typeof primary.stream>> = [];
      for (;;) {
        let next: Awaited<ReturnType<typeof reader.read>>;
        try {
          next = await reader.read();
        } catch (error) {
          return switchModel(error);
        }
        if (next.done) break;
        if (next.value.type === 'error') {
          void reader.cancel();
          return switchModel(next.value.error);
        }
        // createAI ends a stream cut before any answer this way.
        if (
          next.value.type === 'finish' &&
          next.value.finishReason.unified === 'error'
        ) {
          return switchModel(
            new Error(next.value.finishReason.raw ?? 'stream ended early'),
          );
        }
        head.push(next.value);
        if (ANSWER_PARTS.has(next.value.type)) break;
      }
      served('chosen');
      return {
        ...primary,
        stream: new ReadableStream({
          start(controller) {
            for (const part of head) controller.enqueue(part);
          },
          async pull(controller) {
            const next = await reader.read();
            if (next.done) controller.close();
            else controller.enqueue(next.value);
          },
          cancel(reason) {
            return reader.cancel(reason);
          },
        }),
      };
    },
  };
}

// The only file that knows the provider. The scripted model replaces it in
// local builds; production builds drop that branch and its import.
export async function chatModel(
  ai: Ai | undefined,
  config: AssistantServerConfig,
  sessionId: string,
  // Which model answered each request of the turn, in order.
  served: (model: ChatModelId) => void = noop,
): Promise<LanguageModel | null> {
  if (__CHAT_FAKE__) {
    return (await import('@/server/chat/fake-model')).fakeChatModel();
  }
  if (!ai || config.model === 'fake') return null;
  // Every request goes through an AI Gateway, which would store the
  // conversation: collectLog and skipCache keep it out, for both models.
  const providerOn = (binding: Ai) =>
    createAI({
      binding,
      id: config.aiGatewayName ?? DEFAULT_GATEWAY,
      skipCache: true,
      collectLog: false,
      metadata: { site: 'zenetlabs-web' },
    });
  const model = config.model;
  const chosen = providerOn(
    REASONS_BY_DEFAULT.has(model) ? withReasoningOff(ai) : ai,
  )(model, { sessionAffinity: sessionId, ...settingsFor(model) });
  if (model === FALLBACK_MODEL) {
    return wrapLanguageModel({
      model: chosen,
      middleware: forcedCallMiddleware,
    });
  }
  const fallback = providerOn(ai)(FALLBACK_MODEL, {
    sessionAffinity: sessionId,
    ...settingsFor(FALLBACK_MODEL),
  });
  return wrapLanguageModel({
    model: chosen,
    // Outermost first: the fallback decides on the raw stream, so held text
    // still counts as an answer, and both models' answers are repaired.
    middleware: [
      forcedCallMiddleware,
      fallbackMiddleware(fallback, (which) =>
        served(which === 'chosen' ? model : FALLBACK_MODEL),
      ),
    ],
  });
}
