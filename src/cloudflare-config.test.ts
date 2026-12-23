import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import config, { workerFor } from '../cloudflare.config';

const bindingTypes = (worker: ReturnType<typeof workerFor>) =>
  Object.values(worker.env).map((binding) => binding.type);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('cloudflare.config.ts', () => {
  it('builds the local Worker, without Workers AI, unless CLOUDFLARE_ENV says production', () => {
    vi.stubEnv('CLOUDFLARE_ENV', undefined);
    vi.stubEnv('ASSISTANT_CHECK', undefined);
    const worker = config.worker();
    expect(worker.name).toBe('local-zenet-web');
    expect(bindingTypes(worker)).not.toContain('ai');
    expect(worker).not.toHaveProperty('domains');
    expect(worker).not.toHaveProperty('triggers');
    vi.stubEnv('CLOUDFLARE_ENV', 'production');
    expect(config.worker().name).toBe('prod-zenet-web');
  });

  it('gives production its own database, Workers AI and the cron', () => {
    const worker = workerFor('production');
    expect(worker.env.DB.id).not.toBe(workerFor(undefined).env.DB.id);
    expect(bindingTypes(worker)).toContain('ai');
    expect(worker).toMatchObject({
      workersDev: false,
      previewUrls: true,
      triggers: [{ type: 'scheduled', schedule: '*/10 * * * *' }],
    });
  });

  it('keeps the production rate limits and secrets', () => {
    const { env } = workerFor('production');
    const limits = Object.entries(env).flatMap(([name, binding]) =>
      binding.type === 'rate-limit'
        ? [[name, binding.namespace, binding.simple.limit]]
        : [],
    );
    expect(limits).toEqual([
      ['LEAD_LIMITER', '7301', 5],
      ['TOOLS_LIMITER', '7302', 30],
      ['BOOK_LIMITER', '7303', 5],
      ['CHAT_LIMITER', '7304', 10],
      ['VOICE_LIMITER', '7305', 3],
    ]);
    const secrets = Object.entries(env).flatMap(([name, binding]) =>
      binding.type === 'secrets-store-secret'
        ? [[name, binding.secretName]]
        : [],
    );
    expect(secrets).toEqual([
      ['RESEND_API_KEY', 'PROD_RESEND_API_KEY'],
      ['TURNSTILE_SECRET_KEY', 'ZENETLABS_PROD_TURNSTILE_SECRET'],
      ['GOOGLE_CALENDAR', 'ZENETLABS_PROD_GOOGLE_CALENDAR'],
      ['TOOLS_BEARER_SECRET', 'ZENETLABS_PROD_ELEVENLABS_TOOL_SECRET'],
      ['ELEVENLABS_API_KEY', 'ZENETLABS_PROD_ELEVENLABS_API_KEY'],
    ]);
  });

  it('names the local database the package scripts use', () => {
    const { id } = workerFor(undefined).env.DB;
    const scripts = readFileSync('package.json', 'utf8');
    expect(scripts).toContain(`cf d1 migrations apply ${id} --local`);
    expect(scripts).toContain(`cf d1 raw ${id} --local`);
  });

  it('adds only Workers AI, remotely, to the local Worker for the assistant check', () => {
    const local = workerFor(undefined);
    const check = workerFor(undefined, true);
    expect(check).toEqual({
      ...local,
      env: { ...local.env, AI: { type: 'ai', dev: { remote: true } } },
    });
    expect(() => workerFor('production', true)).toThrow('local only');
  });

  it('refuses an environment it does not know', () => {
    expect(() => workerFor('staging')).toThrow('Unknown CLOUDFLARE_ENV');
  });
});
