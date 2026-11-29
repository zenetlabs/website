import {
  type LanguageModel,
  type LanguageModelMiddleware,
  wrapLanguageModel,
} from 'ai';
import { createWorkersAI } from 'workers-ai-provider';
import { noop } from '@/lib/time';
import { errorName } from '@/server/responses';
import type { AssistantServerConfig, ChatModelId } from '../../../site.config';

// Thinking is on by default for these models and bills inside the output budget,
// so each candidate gets the switch it needs. glm takes it as a setting; the
// candidates need reasoning_effort "none" per call, because the provider's
// null (its only "off") is read by Workers AI as "high".
function settingsFor(model: ChatModelId) {
  return model === '@cf/zai-org/glm-4.7-flash'
    ? { chat_template_kwargs: { enable_thinking: false } }
    : {};
}

type CallOptions = {
  temperature: number;
  providerOptions?: Record<string, Record<string, string>>;
};

const REASONING_OFF = {
  'workers-ai': { reasoning_effort: 'none' },
};

const CALL_OPTIONS: Record<ChatModelId, CallOptions> = {
  '@cf/zai-org/glm-4.7-flash': { temperature: 0.5 },
  '@cf/google/gemma-4-26b-a4b-it': { temperature: 0.2 },
  '@cf/meta/llama-4-scout-17b-16e-instruct': { temperature: 0.2 },
  '@cf/deepseek-ai/deepseek-v4.1-flash-1017': {
    temperature: 0.5,
    providerOptions: REASONING_OFF,
  },
  '@cf/thinkingmachines/inkling-2-small': {
    temperature: 0.5,
    providerOptions: REASONING_OFF,
  },
};

// What every streamText call of a turn sends for the model; the scripted model
// ignores it.
export function chatCallOptions(model: ChatModelId | 'fake'): CallOptions {
  return model === 'fake' ? { temperature: 0 } : CALL_OPTIONS[model];
}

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

// Workers AI's per-minute limit is error 3021 ("rate limiting: inference
// request per min rate reached"); anything else is logged by its name.
function fallbackReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return /\b3021\b|rate limit/i.test(message) ? 'rate_limit' : errorName(error);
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
// that model's rates.
export function fallbackMiddleware(
  fallback: StreamingModel,
  served: (which: 'chosen' | 'fallback') => void = noop,
): LanguageModelMiddleware {
  return {
    wrapStream: async ({ doStream, params }) => {
      const switchModel = (error: unknown) => {
        console.warn('chat: model fallback', { reason: fallbackReason(error) });
        served('fallback');
        return fallback.doStream({ ...params, providerOptions: undefined });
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
  const provider = createWorkersAI({
    binding: ai,
    ...(config.aiGatewayName
      ? {
          gateway: {
            id: config.aiGatewayName,
            skipCache: true,
            collectLog: false,
            metadata: { site: 'zenetlabs-web' },
          },
        }
      : {}),
  });
  const model = config.model;
  const chosen = provider(model, {
    sessionAffinity: sessionId,
    ...settingsFor(model),
  });
  if (model === FALLBACK_MODEL) return chosen;
  const fallback = provider(FALLBACK_MODEL, {
    sessionAffinity: sessionId,
    ...settingsFor(FALLBACK_MODEL),
  });
  return wrapLanguageModel({
    model: chosen,
    middleware: fallbackMiddleware(fallback, (which) =>
      served(which === 'chosen' ? model : FALLBACK_MODEL),
    ),
  });
}
