// Seeds the LOCAL Secrets Store with the dummy values the built Worker needs
// under preview, creating only what is missing. Used by CI and the assistant
// check. Usage:
//   node scripts/local-secrets.mjs [--persist-to <dir>]
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { experimental_readRawConfig } from 'wrangler';

const DUMMIES = {
  // Cloudflare's always-pass Turnstile testing secret
  ZENETLABS_PROD_TURNSTILE_SECRET: '1x0000000000000000000000000000000AA',
  PROD_RESEND_API_KEY: 're_local_dummy',
  ZENETLABS_PROD_ELEVENLABS_TOOL_SECRET: 'local-tool-secret',
  ZENETLABS_PROD_ELEVENLABS_API_KEY: 'local-elevenlabs-key',
};

const options = process.argv.slice(2);
const { rawConfig } = experimental_readRawConfig({ config: 'wrangler.jsonc' });
const storeId = rawConfig.secrets_store_secrets?.[0]?.store_id;
if (!storeId) throw new Error('no Secrets Store id in wrangler.jsonc');

function wrangler(...args) {
  return execFileSync('pnpm', ['exec', 'wrangler', ...args, ...options], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

// Listing an empty store is an error in wrangler.
function existing() {
  try {
    return wrangler('secrets-store', 'secret', 'list', storeId);
  } catch (error) {
    if (`${error.stdout}${error.stderr}`.includes('returned no secrets')) {
      return '';
    }
    throw error;
  }
}

// A throwaway Google service-account bundle for the fake Google in
// scripts/fake-services.mjs: the key is generated here, never committed, and
// never valid for Google.
function calendarBundle() {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

  const bundle = {
    type: 'service_account',
    client_email: 'booking@local-project.iam.example.com',
    private_key_id: 'local-key-id',
    private_key: privateKey,
    subject: 'calendar-owner@example.com',
    calendar_id: 'local-main',
    test_calendar_id: 'local-test',
  };
  return JSON.stringify(bundle);
}

const SECRETS = {
  ...DUMMIES,
  ZENETLABS_PROD_GOOGLE_CALENDAR: calendarBundle,
};

const listed = existing();
for (const [name, value] of Object.entries(SECRETS)) {
  if (listed.includes(name)) continue;
  wrangler(
    'secrets-store',
    'secret',
    'create',
    storeId,
    '--name',
    name,
    '--value',
    typeof value === 'function' ? value() : value,
    '--scopes',
    'workers',
  );
  console.log(`created local ${name}`);
}
