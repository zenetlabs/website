import { describe, expect, it } from 'vitest';
import {
  assistantCheckServerConfig,
  CHAT_MODELS,
  serverConfig,
  siteConfig,
} from '../site.config';

const CLOUDFLARE_TEST_KEY = /^[123]x0+/;
const GA4_ID = /^G-[A-Z0-9]{4,16}$/;

describe('siteConfig', () => {
  it('uses a Turnstile test key locally', () => {
    expect(siteConfig(undefined).turnstileSiteKey).toMatch(CLOUDFLARE_TEST_KEY);
  });

  it('has real public values in production', () => {
    const production = siteConfig('production');
    expect(new URL(production.url).protocol).toBe('https:');
    expect(production.turnstileSiteKey).not.toBe('');
    expect(production.turnstileSiteKey).not.toMatch(CLOUDFLARE_TEST_KEY);
    expect(production.cfBeaconToken).not.toBe('');
  });

  it('uses a format-valid dummy GA4 id locally', () => {
    expect(siteConfig(undefined).ga4Id).toMatch(GA4_ID);
  });

  it('keeps analytics off in production until an id is set', () => {
    const { ga4Id } = siteConfig('production');
    if (ga4Id !== null) expect(ga4Id).toMatch(GA4_ID);
  });

  it('publishes the calculator locally but not in production', () => {
    expect(siteConfig(undefined).calculator.published).toBe(true);
    expect(siteConfig('production').calculator.published).toBe(false);
  });

  it('publishes booking locally and in production', () => {
    expect(siteConfig(undefined).booking.published).toBe(true);
    expect(siteConfig('production').booking.published).toBe(true);
  });

  it('publishes the assistant locally and in production', () => {
    expect(siteConfig(undefined).assistant.published).toBe(true);
    expect(siteConfig('production').assistant.published).toBe(true);
  });

  it('ships WebMCP on everywhere, with the origin-trial token only in production', () => {
    expect(siteConfig(undefined).webmcp).toEqual({
      published: true,
      originTrialToken: null,
    });
    expect(siteConfig('production').webmcp).toEqual({
      published: true,
      originTrialToken:
        'Ai68U87nkMvdMJAtbhJdW1i0EEGYjLJs0jtbQYyhmwG8qz2+44WOuEHyLPokNPMwoqvpfcslFrSPZbrNqGGIcA0AAABNeyJvcmlnaW4iOiJodHRwczovL3plbmV0bGFicy5jb206NDQzIiwiZmVhdHVyZSI6IldlYk1DUCIsImV4cGlyeSI6MTgxMTIwMzIwMH0=',
    });
  });

  it('rejects unknown environments', () => {
    expect(() => siteConfig('staging')).toThrow('Unknown CLOUDFLARE_ENV');
  });
});

describe('serverConfig', () => {
  it('points the Google token and Calendar URLs at the fake locally, uncached', () => {
    const { booking } = serverConfig(undefined);
    expect(booking.tokenUrl).toBe('http://127.0.0.1:4175/__google/token');
    expect(booking.calendarUrl).toBe(
      'http://127.0.0.1:4175/__google/calendar/v3',
    );
    expect(booking.busyCacheMs).toBe(0);
  });

  it('calls the real Google endpoints in production, with a 60 second busy cache', () => {
    const { booking } = serverConfig('production');
    expect(booking.tokenUrl).toBe('https://oauth2.googleapis.com/token');
    expect(booking.calendarUrl).toBe('https://www.googleapis.com/calendar/v3');
    expect(booking.busyCacheMs).toBe(60_000);
  });

  it('caps confirmation emails in production and keeps local caps out of the way', () => {
    expect(serverConfig('production').booking.limits).toEqual({
      perIpDaily: 5,
      perAddressDaily: 3,
      siteDaily: 40,
      resendCooldownSeconds: 60,
    });
    const local = serverConfig(undefined).booking.limits;
    expect(local.perIpDaily).toBeGreaterThanOrEqual(1_000);
    expect(local.perAddressDaily).toBeGreaterThanOrEqual(1_000);
    expect(local.siteDaily).toBeGreaterThanOrEqual(1_000);
  });

  it('accepts Turnstile testing keys locally only', () => {
    expect(serverConfig(undefined).turnstile.testingKeys).toBe(true);
    expect(serverConfig('production').turnstile.testingKeys).toBe(false);
  });

  it('points Resend and Access at the local fake services', () => {
    const local = serverConfig(undefined);
    expect(local.resendBaseUrl).toBe('http://127.0.0.1:4175');
    expect(local.access?.teamDomain).toBe('http://127.0.0.1:4175');
    expect(local.leads.notifyTo).toMatch(/@example\.com$/);
  });

  it('sends production mail to Resend and notifies a real address', () => {
    const production = serverConfig('production');
    expect(new URL(production.resendBaseUrl).protocol).toBe('https:');
    expect(production.leads.notifyTo).toMatch(/^[^@\s]+@[^@\s]+$/);
    expect(production.leads.notifyTo).not.toMatch(/example\./);
  });

  it('gates /internal with the production Access app', () => {
    expect(serverConfig('production').access).toEqual({
      teamDomain: 'https://odd-bush-dcff.cloudflareaccess.com',
      aud: '96c32a6cc61c8b596d3ae2e8a1b72f8a1649f83007db00ce4127796c168ea612',
    });
  });

  it('rejects unknown environments', () => {
    expect(() => serverConfig('staging')).toThrow('Unknown CLOUDFLARE_ENV');
  });
});

describe('assistant server config', () => {
  const REAL_MODELS: readonly string[] = CHAT_MODELS;

  it('uses the scripted model locally, so nothing calls Workers AI', () => {
    expect(serverConfig(undefined).assistant.model).toBe('fake');
    expect(serverConfig(undefined).assistant.aiGatewayName).toBeNull();
  });

  it('names one of the candidate models in production: deepseek since the 2026-11-29 bake-off', () => {
    expect(REAL_MODELS).toContain(serverConfig('production').assistant.model);
    expect(serverConfig('production').assistant.model).toBe(
      '@cf/deepseek-ai/deepseek-v4.1-flash-1017',
    );
  });

  it('sets a positive daily budget of 100,000 neurons in production (Workers Paid)', () => {
    expect(serverConfig('production').assistant.dailyNeuronBudget).toBe(
      100_000,
    );
  });

  it('runs a preview on another candidate model through CHAT_MODEL, and refuses an unknown one', () => {
    expect(
      serverConfig('production', { chatModel: '@cf/google/gemma-4-26b-a4b-it' })
        .assistant.model,
    ).toBe('@cf/google/gemma-4-26b-a4b-it');
    expect(serverConfig('production', { chatModel: '' }).assistant.model).toBe(
      serverConfig('production').assistant.model,
    );
    expect(
      serverConfig(undefined, { chatModel: '@cf/google/gemma-4-26b-a4b-it' })
        .assistant.model,
    ).toBe('fake');
    expect(() =>
      serverConfig('production', { chatModel: '@cf/acme/unknown' }),
    ).toThrow(/Unknown CHAT_MODEL/);
  });

  it('accepts only a well-formed gateway name', () => {
    const { aiGatewayName } = serverConfig('production').assistant;
    if (aiGatewayName !== null)
      expect(aiGatewayName).toMatch(/^[a-z0-9-]{1,64}$/);
  });
});

describe('assistant check server config', () => {
  it('runs the production model by default and CHAT_MODEL when given', () => {
    const production = serverConfig('production').assistant.model;
    expect(assistantCheckServerConfig().assistant.model).toBe(production);
    expect(assistantCheckServerConfig({ chatModel: '' }).assistant.model).toBe(
      production,
    );
    expect(
      assistantCheckServerConfig({ chatModel: '@cf/google/gemma-4-26b-a4b-it' })
        .assistant.model,
    ).toBe('@cf/google/gemma-4-26b-a4b-it');
    expect(() =>
      assistantCheckServerConfig({ chatModel: '@cf/acme/unknown' }),
    ).toThrow(/Unknown CHAT_MODEL/);
  });

  it('keeps everything else local: fakes, testing keys, caps, the default gateway', () => {
    const local = serverConfig(undefined);
    const check = assistantCheckServerConfig();
    expect({
      ...check,
      assistant: { ...check.assistant, model: local.assistant.model },
    }).toEqual(local);
    expect(check.turnstile.testingKeys).toBe(true);
    expect(check.assistant.aiGatewayName).toBeNull();
  });
});

describe('voice config', () => {
  it('is published only where bookings are, since the agents book calls', () => {
    for (const env of [undefined, 'production']) {
      const { voice, booking } = siteConfig(env);
      if (voice.published) expect(booking.published).toBe(true);
    }
  });

  it('runs on dummy agents and the scripted SDK locally', () => {
    const { voice } = siteConfig(undefined);
    expect(voice.published).toBe(true);
    expect(voice.fakeSdk).toBe(true);
    expect(voice.agents).toEqual({
      en: 'local-agent-en',
      es: 'local-agent-es',
    });
    expect(serverConfig(undefined).voice).toEqual({
      apiOrigin: 'http://127.0.0.1:4175/__elevenlabs',
      dailySessions: 1000,
    });
  });

  it('is live in production with real agents, no fake SDK and the real API', () => {
    const { voice } = siteConfig('production');
    expect(voice).toEqual({
      published: true,
      agents: {
        en: 'agent_4701m72jq72wfsr8zqtr4yc52jtz',
        es: 'agent_3501m72jq8yafdcskb724xdx5er5',
      },
      fakeSdk: false,
    });
    expect(serverConfig('production').voice).toEqual({
      apiOrigin: 'https://api.elevenlabs.io',
      dailySessions: 30,
    });
  });

  it('only ever holds a real-looking agent id or null', () => {
    for (const env of [undefined, 'production']) {
      for (const id of Object.values(siteConfig(env).voice.agents)) {
        if (id !== null) expect(id).toMatch(/^[\w-]{6,64}$/);
      }
    }
  });
});
