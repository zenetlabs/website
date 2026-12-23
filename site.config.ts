// Public ElevenLabs agent ids, one per locale. An id alone is useless without
// a conversation token from /api/voice/session.
export type VoiceSiteConfig = {
  published: boolean;
  agents: Record<'en' | 'es', string | null>;
  fakeSdk: boolean;
};

export type SiteConfig = {
  url: string;
  turnstileSiteKey: string;
  cfBeaconToken: string;
  ga4Id: string | null;
  calculator: { published: boolean };
  booking: { published: boolean };
  assistant: { published: boolean };
  webmcp: { published: boolean; originTrialToken: string | null };
  voice: VoiceSiteConfig;
};

const local: SiteConfig = {
  url: 'http://localhost:4173',
  turnstileSiteKey: '1x00000000000000000000AA',
  cfBeaconToken: '',
  ga4Id: 'G-LOCALTEST00',
  calculator: { published: true },
  booking: { published: true },
  assistant: { published: true },
  webmcp: { published: true, originTrialToken: null },
  voice: {
    published: true,
    agents: { en: 'local-agent-en', es: 'local-agent-es' },
    fakeSdk: true,
  },
};

const production: SiteConfig = {
  url: 'https://zenetlabs.com',
  turnstileSiteKey: '0x4AAAAAAFZQKfItYauQvdOW',
  cfBeaconToken: '7a7e520c91144021814e8063da778c05',
  ga4Id: 'G-EEX9THLNQ9',
  // TODO(albert): set true after reviewing src/content/pricing-rules.ts
  calculator: { published: false },
  booking: { published: true },
  assistant: { published: true },
  // Read-only tools plus a Turnstile-gated, visitor-confirmed booking, and nothing loads where the browser lacks WebMCP.
  webmcp: {
    published: true,
    originTrialToken:
      'Ai68U87nkMvdMJAtbhJdW1i0EEGYjLJs0jtbQYyhmwG8qz2+44WOuEHyLPokNPMwoqvpfcslFrSPZbrNqGGIcA0AAABNeyJvcmlnaW4iOiJodHRwczovL3plbmV0bGFicy5jb206NDQzIiwiZmVhdHVyZSI6IldlYk1DUCIsImV4cGlyeSI6MTgxMTIwMzIwMH0=',
  },
  voice: {
    published: true,
    agents: {
      en: 'agent_4701m72jq72wfsr8zqtr4yc52jtz',
      es: 'agent_3501m72jq8yafdcskb724xdx5er5',
    },
    fakeSdk: false,
  },
};

export function siteConfig(env: string | undefined): SiteConfig {
  if (!env) return local;
  if (env === 'production') return production;
  throw new Error(`Unknown CLOUDFLARE_ENV: ${env}`);
}

export type AccessConfig = { teamDomain: string; aud: string };

// Caps on confirmation emails (docs/ai-assistant.md "Email confirmation").
// Per IP and site-wide count a UTC day; per address counts a rolling 24 h.
export type BookingLimits = {
  perIpDaily: number;
  perAddressDaily: number;
  siteDaily: number;
  resendCooldownSeconds: number;
};

export type BookingServerConfig = {
  tokenUrl: string;
  calendarUrl: string;
  busyCacheMs: number;
  failureCacheMs: number;
  limits: BookingLimits;
};

// testingKeys: accept Siteverify answers made with Cloudflare's testing keys
// (local and CI only; production refuses them).
export type TurnstileServerConfig = { testingKeys: boolean };

// The Workers AI models the assistant can run on, each with its settings in
// src/server/chat/model.ts and its neuron rate in src/server/chat/usage.ts.
export const CHAT_MODELS = [
  '@cf/zai-org/glm-4.7-flash',
  '@cf/google/gemma-4-26b-a4b-it',
  '@cf/meta/llama-4-scout-17b-16e-instruct',
  '@cf/deepseek-ai/deepseek-v4.1-flash-1017',
  '@cf/thinkingmachines/inkling-2-small',
] as const;

export type ChatModelId = (typeof CHAT_MODELS)[number];

function isChatModel(value: string): value is ChatModelId {
  return CHAT_MODELS.some((model) => model === value);
}

export type AssistantServerConfig = {
  model: ChatModelId | 'fake';
  // null: the account's `default` AI Gateway, which Cloudflare creates on first
  // use. Every model request goes through one, unlogged and uncached.
  aiGatewayName: string | null;
  dailyNeuronBudget: number;
  perAddressDailyTurns: number;
};

export type VoiceServerConfig = {
  apiOrigin: string;
  dailySessions: number;
};

export type ServerConfig = {
  leads: { notifyTo: string };
  resendBaseUrl: string;
  access: AccessConfig | null;
  booking: BookingServerConfig;
  turnstile: TurnstileServerConfig;
  assistant: AssistantServerConfig;
  voice: VoiceServerConfig;
};

const localServer: ServerConfig = {
  leads: { notifyTo: 'owner-alerts@example.com' },
  resendBaseUrl: 'http://127.0.0.1:4175',
  access: { teamDomain: 'http://127.0.0.1:4175', aud: 'local-access-aud' },
  booking: {
    tokenUrl: 'http://127.0.0.1:4175/__google/token',
    calendarUrl: 'http://127.0.0.1:4175/__google/calendar/v3',
    busyCacheMs: 0,
    failureCacheMs: 0,
    limits: {
      perIpDaily: 10_000,
      perAddressDaily: 10_000,
      siteDaily: 100_000,
      resendCooldownSeconds: 0,
    },
  },
  turnstile: { testingKeys: true },
  assistant: {
    model: 'fake',
    aiGatewayName: null,
    dailyNeuronBudget: 1_000_000,
    perAddressDailyTurns: 100_000,
  },
  voice: {
    apiOrigin: 'http://127.0.0.1:4175/__elevenlabs',
    dailySessions: 1000,
  },
};

const productionServer: ServerConfig = {
  // TODO(albert): confirm the lead notification address
  leads: { notifyTo: 'admin@zenetlabs.com' },
  resendBaseUrl: 'https://api.resend.com',
  access: {
    teamDomain: 'https://odd-bush-dcff.cloudflareaccess.com',
    aud: '96c32a6cc61c8b596d3ae2e8a1b72f8a1649f83007db00ce4127796c168ea612',
  },
  booking: {
    tokenUrl: 'https://oauth2.googleapis.com/token',
    calendarUrl: 'https://www.googleapis.com/calendar/v3',
    busyCacheMs: 60_000,
    failureCacheMs: 45_000,
    limits: {
      perIpDaily: 5,
      perAddressDaily: 3,
      siteDaily: 40,
      resendCooldownSeconds: 60,
    },
  },
  turnstile: { testingKeys: false },
  assistant: {
    // Chosen in the 2026-11-29 bake-off; glm-4.7-flash answers a request it
    // cannot (rate limit, provider error before the first token).
    model: '@cf/deepseek-ai/deepseek-v4.1-flash-1017',
    // TODO(albert): a gateway of our own (docs/ai-assistant.md "Model, AI Gateway and budget"); null uses the account's `default` one
    aiGatewayName: null,
    dailyNeuronBudget: 100_000,
    // Two full 20-message sessions a day from one address; the same limit for every visitor behind a shared one.
    perAddressDailyTurns: 40,
  },
  voice: {
    apiOrigin: 'https://api.elevenlabs.io',
    // TODO(albert): the most voice calls a UTC day can start, previews included, across both locales. At most 30 x 5 minutes = 150 minutes a day: about US$12 a day at US$0.08 a minute for the agent platform (the model is billed on top), up to about US$360 a month if the cap is hit every day. Each ElevenLabs agent gets half of it as its own limit.
    dailySessions: 30,
  },
};

// `chatModel` (the CHAT_MODEL build variable) swaps the production model for
// a preview bake-off without a code change; local builds keep the fake.
export function serverConfig(
  env: string | undefined,
  { chatModel }: { chatModel?: string | undefined } = {},
): ServerConfig {
  if (!env) return localServer;
  if (env !== 'production') throw new Error(`Unknown CLOUDFLARE_ENV: ${env}`);
  if (!chatModel) return productionServer;
  return {
    ...productionServer,
    assistant: {
      ...productionServer.assistant,
      model: chatModelNamed(chatModel),
    },
  };
}

function chatModelNamed(value: string): ChatModelId {
  if (!isChatModel(value)) {
    throw new Error(
      `Unknown CHAT_MODEL: ${value} (one of ${CHAT_MODELS.join(', ')})`,
    );
  }
  return value;
}

// The local state of an `ASSISTANT_CHECK=1` build: throwaway D1 and secrets.
export const ASSISTANT_CHECK_STATE = '.cloudflare/assistant-check';

// A local build on the real model: everything else stays local (fakes, testing
// keys, caps).
export function assistantCheckServerConfig({
  chatModel,
}: {
  chatModel?: string | undefined;
} = {}): ServerConfig {
  return {
    ...localServer,
    assistant: {
      ...localServer.assistant,
      model: chatModel
        ? chatModelNamed(chatModel)
        : productionServer.assistant.model,
    },
  };
}
