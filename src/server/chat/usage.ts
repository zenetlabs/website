import type { ChatModelId } from '../../../site.config';

export type TurnUsage = {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
};

export const NO_USAGE: TurnUsage = {
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
};

type Rate = { input: number; cachedInput?: number; output: number };

// Neurons per million tokens (US$0.011 per 1,000 neurons). Cloudflare pricing
// page, checked 2026-11-29.
const NEURONS_PER_M: Record<ChatModelId, Rate> = {
  '@cf/zai-org/glm-4.7-flash': { input: 5_500, output: 36_400 },
  '@cf/google/gemma-4-26b-a4b-it': { input: 9_091, output: 27_273 },
  '@cf/meta/llama-4-scout-17b-16e-instruct': { input: 24_545, output: 77_273 },
  '@cf/deepseek-ai/deepseek-v4.1-flash-1017': {
    input: 27_273,
    cachedInput: 545,
    output: 109_091,
  },
  '@cf/thinkingmachines/inkling-2-small': {
    input: 27_273,
    cachedInput: 9_091,
    output: 90_909,
  },
};

function isRealModel(model: string): model is ChatModelId {
  return model in NEURONS_PER_M;
}

export function neuronsFor(model: string, usage: TurnUsage): number {
  if (!isRealModel(model)) return 0;
  const rate = NEURONS_PER_M[model];
  const uncached = Math.max(0, usage.inputTokens - usage.cachedInputTokens);
  const cached = usage.cachedInputTokens * (rate.cachedInput ?? rate.input);
  return Math.ceil(
    (uncached * rate.input + cached + usage.outputTokens * rate.output) / 1e6,
  );
}

// A provider that reports no usage is billed from the text length instead.
export function estimateTokens(chars: number): number {
  return Math.ceil(chars / 3);
}

// What a turn is expected to cost, set aside before it runs: `steps` model
// calls that each send a 16,000-token prompt (the Spanish prompt with the page
// tools is about 11,200 by the chars/3 estimate, before history and tool
// output), and a full-length answer. Most turns cost less; the day's total is
// corrected afterwards.
export function reservationFor(model: string, steps: number): number {
  return neuronsFor(model, {
    inputTokens: 16_000 * steps,
    cachedInputTokens: 0,
    outputTokens: 600,
  });
}
