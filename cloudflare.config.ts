import { bindings, defineConfig, triggers } from 'cf/config';

const STORE_ID = '5a96b366abb34e3991c881dab187adfd';

function secret(secretName: string) {
  return bindings.secretsStoreSecret({ storeId: STORE_ID, secretName });
}

function perMinute(namespace: string, limit: number) {
  return bindings.rateLimit({ namespace, simple: { limit, period: 60 } });
}

const shared = {
  entrypoint: './src/server.ts',
  compatibilityDate: '2026-03-01',
  compatibilityFlags: ['nodejs_compat'],
  workersDev: false,
  observability: { enabled: true, headSamplingRate: 1 },
};

const secrets = {
  RESEND_API_KEY: secret('PROD_RESEND_API_KEY'),
  TURNSTILE_SECRET_KEY: secret('ZENETLABS_PROD_TURNSTILE_SECRET'),
  GOOGLE_CALENDAR: secret('ZENETLABS_PROD_GOOGLE_CALENDAR'),
  TOOLS_BEARER_SECRET: secret('ZENETLABS_PROD_ELEVENLABS_TOOL_SECRET'),
  ELEVENLABS_API_KEY: secret('ZENETLABS_PROD_ELEVENLABS_API_KEY'),
};

const local = {
  ...shared,
  name: 'local-zenet-web',
  env: {
    ...secrets,
    DB: bindings.d1({
      name: 'local-zenet-web',
      id: '00000000-0000-4000-8000-000000000001',
    }),
    LEAD_LIMITER: perMinute('7301', 100),
    TOOLS_LIMITER: perMinute('7302', 1000),
    BOOK_LIMITER: perMinute('7303', 100),
    CHAT_LIMITER: perMinute('7304', 100),
    VOICE_LIMITER: perMinute('7305', 100),
  },
};

const production = {
  ...shared,
  name: 'prod-zenet-web',
  previewUrls: true,
  domains: [
    'zenetlabs.com',
    'www.zenetlabs.com',
    'zenettech.com',
    'www.zenettech.com',
    'zenettechnology.com',
    'www.zenettechnology.com',
    'sabatemartinez.com',
    'www.sabatemartinez.com',
  ],
  triggers: [triggers.scheduled({ schedule: '*/10 * * * *' })],
  env: {
    ...secrets,
    DB: bindings.d1({
      name: 'prod-zenet-web',
      id: 'c0d356ee-e64a-469d-b076-78ab56473aa4',
    }),
    AI: bindings.ai(),
    LEAD_LIMITER: perMinute('7301', 5),
    TOOLS_LIMITER: perMinute('7302', 30),
    BOOK_LIMITER: perMinute('7303', 5),
    CHAT_LIMITER: perMinute('7304', 10),
    VOICE_LIMITER: perMinute('7305', 3),
  },
};

// Workers AI has no local simulator, so only the assistant check gets the
// binding, on the local Worker.
const assistantCheck = {
  ...local,
  env: { ...local.env, AI: bindings.ai({ dev: { remote: true } }) },
};

// CLOUDFLARE_ENV picks the Worker, as it picks site.config.ts. The Vite mode
// never does: `vite build` defaults to "production".
export function workerFor(env: string | undefined, check = false) {
  if (check) {
    if (env) throw new Error('ASSISTANT_CHECK builds are local only');
    return assistantCheck;
  }
  if (!env) return local;
  if (env === 'production') return production;
  throw new Error(`Unknown CLOUDFLARE_ENV: ${env}`);
}

export default defineConfig({
  accountId: 'a77225fbdf7bcff161325563e9c2063b',
  worker: () =>
    workerFor(process.env.CLOUDFLARE_ENV, process.env.ASSISTANT_CHECK === '1'),
});
