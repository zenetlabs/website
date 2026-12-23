// Fails unless .cloudflare/output holds the production Worker with the bindings
// the assistant and the voice need. CI and the deploy run it after the build.
import { existsSync, readFileSync } from 'node:fs';

const WORKER = '.cloudflare/output/v1/workers/default';
const NAME = 'prod-zenet-web';
const NEEDED = {
  AI: 'ai',
  DB: 'd1',
  CHAT_LIMITER: 'rate-limit',
  VOICE_LIMITER: 'rate-limit',
  ELEVENLABS_API_KEY: 'secrets-store-secret',
};

const missing = ['worker.config.json', 'assets/assets', 'bundle/assets'].filter(
  (path) => !existsSync(`${WORKER}/${path}`),
);
if (missing.length > 0) {
  console.error(`::error::${WORKER} lacks ${missing.join(', ')}`);
  process.exit(1);
}

const config = JSON.parse(readFileSync(`${WORKER}/worker.config.json`, 'utf8'));
const problems = Object.entries(NEEDED)
  .filter(([name, type]) => config.env?.[name]?.type !== type)
  .map(([name, type]) => `no ${type} binding ${name}`);
if (config.name !== NAME) problems.unshift(`the Worker is ${config.name}`);
if (problems.length > 0) {
  console.error(`::error::Not the production build: ${problems.join(', ')}`);
  process.exit(1);
}
console.log(`${NAME}: production bindings present`);
