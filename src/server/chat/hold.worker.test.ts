import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A settle that fails after the hold (D1 hiccup): the press still answers held.
const settleFails = vi.hoisted(() => ({ on: false }));
vi.mock('@/server/chat/store', async (original) => {
  const store = await original<typeof import('@/server/chat/store')>();
  return {
    ...store,
    settleReadBack: async (
      ...args: Parameters<typeof store.settleReadBack>
    ) => {
      if (settleFails.on) throw new Error('D1 down');
      return store.settleReadBack(...args);
    },
  };
});

import { clearBusyCache } from '@/server/booking';
import { type ChatHoldDeps, handleChatHoldPost } from '@/server/chat/hold';
import {
  createSession,
  type StoredReadBack,
  saveReadBack,
} from '@/server/chat/store';
import { clearTokenCache } from '@/server/google-auth';
import { CONSENT_VERSION } from '@/server/lead-fields';
import {
  bookingDeps,
  newWorld,
  signingCredentials,
  TEST_SITE,
  type World,
} from '../../../test/google';

const { DB } = env;
const ORIGIN = 'https://zenetlabs.com';
const NOW = Date.UTC(2027, 0, 4, 8, 0);
const SESSION = '5f0c2a52-6f4e-4a6c-9d4e-0b1d7b3b0a11';
const OTHER = '6a1d3b63-7f5f-4b7d-8e2f-1c2e4d5f6a7b';
const READ_BACK = '0b9a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d';
const SLOT = '2027-01-12T09:00:00.000Z';

let world: World;
let background: Promise<unknown>[];
let secret: string;
let limited: boolean;
let logs: unknown[][];

function deps(overrides: Partial<ChatHoldDeps> = {}): ChatHoldDeps {
  return {
    ...bookingDeps(DB, world, secret, background),
    limiter: { limit: async () => ({ success: !limited }) },
    turnstileSecret: async () => 'ts-secret',
    now: () => NOW,
    ...overrides,
  };
}

function readBack(overrides: Partial<StoredReadBack> = {}): StoredReadBack {
  return {
    id: READ_BACK,
    slot: SLOT,
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    company: null,
    topic: 'Automate our inbox triage',
    locale: 'en',
    timeZone: 'Asia/Singapore',
    consentVersion: CONSENT_VERSION,
    state: 'shown',
    claimedAt: null,
    result: null,
    ...overrides,
  };
}

async function session(id = SESSION, shown: StoredReadBack = readBack()) {
  await createSession(DB, {
    id,
    now: NOW - 60_000,
    locale: 'en',
    model: 'fake',
    startPage: '/',
    isTest: false,
  });
  await saveReadBack(DB, id, shown);
}

async function press(
  body: unknown = { sessionId: SESSION, readBackId: READ_BACK },
  d: ChatHoldDeps = deps(),
  headers: Record<string, string> = {},
): Promise<{ status: number; body: unknown }> {
  const response = await handleChatHoldPost(
    new Request(`${ORIGIN}/api/book/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        'CF-Connecting-IP': '203.0.113.7',
        ...headers,
      },
      body: JSON.stringify(body),
    }),
    d,
  );
  await Promise.allSettled(background);
  return { status: response.status, body: await response.json() };
}

const bookings = async () =>
  (await DB.prepare('SELECT COUNT(*) AS n FROM bookings').first())?.n;

beforeEach(async () => {
  world = newWorld(NOW);
  background = [];
  limited = false;
  settleFails.on = false;
  logs = [];
  secret = JSON.stringify((await signingCredentials()).credentials);
  clearTokenCache();
  clearBusyCache();
  for (const method of ['log', 'error', 'warn'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logs.push(args);
    });
  }
  await DB.batch([
    DB.prepare('DELETE FROM chat_sessions'),
    DB.prepare('DELETE FROM bookings'),
    DB.prepare('DELETE FROM booking_ip_usage'),
  ]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the hold button', () => {
  it('holds nothing for a stored read-back with a misspelt address', async () => {
    await session(SESSION, readBack({ email: 'ada@gmial.com' }));
    expect((await press()).body).toEqual({
      ok: true,
      result: { status: 'rejected', reason: 'email_not_accepted' },
    });
    expect((await press()).status).toBe(409);
    expect(await bookings()).toBe(0);
    expect(world.sent).toEqual([]);
  });

  it('holds the shown time as a chat booking with consent, and tells the model', async () => {
    await session();
    const { status, body } = await press();
    expect(status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      result: { status: 'pending', resent: false },
    });
    expect(JSON.stringify(body)).not.toContain('example.com');
    const row = await DB.prepare(
      'SELECT channel, request FROM bookings',
    ).first<{ channel: string; request: string }>();
    expect(row?.channel).toBe('chat');
    expect(JSON.parse(row?.request ?? '{}')).toMatchObject({
      surface: 'chat',
      chatSessionId: SESSION,
      consentAt: NOW,
      attribution: null,
    });
    expect(
      await DB.prepare('SELECT SUM(sends) AS n FROM booking_ip_usage').first(),
    ).toEqual({ n: 1 });
    expect(world.sent.map((mail) => mail.to)).toEqual(['ada@example.com']);
    const note = await DB.prepare(
      "SELECT content FROM chat_messages WHERE session_id = ?1 AND role = 'assistant'",
    )
      .bind(SESSION)
      .first<{ content: string }>();
    expect(note?.content).toContain('Yes, hold this time');
  });

  it('answers a double press once: the second gets the same answer and holds nothing more', async () => {
    await session();
    const [first, second] = await Promise.all([press(), press()]);
    expect([first.status, second.status]).toContain(200);
    expect(await bookings()).toBe(1);
    const again = await press();
    expect(again.body).toMatchObject({
      ok: true,
      repeated: true,
      result: { status: 'pending' },
    });
    expect(await bookings()).toBe(1);
    expect(world.sent).toHaveLength(1);
    expect(
      await DB.prepare('SELECT book_attempts FROM chat_sessions').first(),
    ).toEqual({ book_attempts: 1 });
  });

  it('refuses a forged or replaced read-back id', async () => {
    await session();
    const forged = await press({
      sessionId: SESSION,
      readBackId: '11111111-2222-4333-8444-555555555555',
    });
    expect(forged).toEqual({
      status: 409,
      body: { ok: false, error: 'stale' },
    });
    // A newer read-back replaces the shown one: its button no longer works.
    await saveReadBack(
      DB,
      SESSION,
      readBack({ id: '22222222-3333-4444-8555-666666666666' }),
    );
    expect((await press()).status).toBe(409);
    expect(await bookings()).toBe(0);
  });

  it("refuses another session's read-back id, and an unknown session", async () => {
    await session();
    await session(
      OTHER,
      readBack({ id: '33333333-4444-4555-8666-777777777777' }),
    );
    expect(
      (await press({ sessionId: OTHER, readBackId: READ_BACK })).status,
    ).toBe(409);
    expect(
      await press({
        sessionId: '44444444-5555-4666-8777-888888888888',
        readBackId: READ_BACK,
      }),
    ).toEqual({ status: 404, body: { ok: false, error: 'expired' } });
    expect(await bookings()).toBe(0);
  });

  it('stops at three attempts a conversation, without calling the booking core', async () => {
    await session();
    await DB.prepare('UPDATE chat_sessions SET book_attempts = 3').run();
    expect((await press()).body).toEqual({
      ok: true,
      result: { status: 'rejected', reason: 'limit' },
    });
    expect(await bookings()).toBe(0);
  });

  it('refuses a disposable address, uses one attempt, and retires the button', async () => {
    await session(SESSION, readBack({ email: 'someone@mailinator.com' }));
    expect((await press()).body).toEqual({
      ok: true,
      result: { status: 'rejected', reason: 'email_not_accepted' },
    });
    expect(
      await DB.prepare('SELECT book_attempts FROM chat_sessions').first(),
    ).toEqual({ book_attempts: 1 });
    expect((await press()).status).toBe(409);
    expect(await bookings()).toBe(0);
  });

  it('refuses a read-back shown under an older consent version', async () => {
    await session(SESSION, readBack({ consentVersion: '2026-01-01' }));
    expect((await press()).status).toBe(409);
    expect(await bookings()).toBe(0);
  });

  it('holds once a conversation: a newer read-back cannot be held after a hold', async () => {
    await session();
    expect((await press()).body).toMatchObject({
      result: { status: 'pending' },
    });
    const newer = '55555555-6666-4777-8888-999999999999';
    await saveReadBack(
      DB,
      SESSION,
      readBack({ id: newer, slot: '2027-01-12T09:30:00.000Z' }),
    );
    expect(
      (await press({ sessionId: SESSION, readBackId: newer })).body,
    ).toEqual({
      ok: true,
      result: { status: 'rejected', reason: 'already_held' },
    });
    expect(await bookings()).toBe(1);
    expect(
      await DB.prepare('SELECT held_at FROM chat_sessions').first(),
    ).toEqual({ held_at: NOW });
  });

  it('re-arms the button after a transient failure, and the next press holds', async () => {
    await session();
    world.freebusyStatus = 500;
    expect((await press()).body).toEqual({
      ok: true,
      result: { status: 'unavailable', retry: true },
    });
    const state = await DB.prepare(
      "SELECT json_extract(read_back, '$.state') AS state FROM chat_sessions",
    ).first();
    expect(state).toEqual({ state: 'shown' });
    world.freebusyStatus = 200;
    clearBusyCache();
    expect((await press()).body).toMatchObject({
      result: { status: 'pending' },
    });
  });

  it('answers held even when recording the hold fails', async () => {
    await session();
    settleFails.on = true;
    expect((await press()).body).toMatchObject({
      ok: true,
      result: { status: 'pending' },
    });
    expect(await bookings()).toBe(1);
  });

  it('lets a press that went quiet for a minute be pressed again, not a running one', async () => {
    await session(
      SESSION,
      readBack({ state: 'claimed', claimedAt: NOW - 10_000 }),
    );
    expect(await press()).toEqual({
      status: 423,
      body: { ok: false, error: 'busy' },
    });
    await saveReadBack(
      DB,
      SESSION,
      readBack({ state: 'claimed', claimedAt: NOW - 61_000 }),
    );
    expect((await press()).body).toMatchObject({
      result: { status: 'pending' },
    });
  });

  it('is limited by CHAT_LIMITER, same-origin only, and dark with the assistant', async () => {
    await session();
    limited = true;
    expect((await press()).status).toBe(429);
    limited = false;
    expect(
      (await press(undefined, deps(), { Origin: 'https://evil.example' }))
        .status,
    ).toBe(403);
    expect(
      (
        await press(
          undefined,
          deps({ site: { ...TEST_SITE, assistant: { published: false } } }),
        )
      ).status,
    ).toBe(503);
    expect(await bookings()).toBe(0);
  });

  it('refuses a body that is not a session and a read-back id', async () => {
    expect((await press({ sessionId: SESSION })).status).toBe(400);
    expect(
      (await press({ sessionId: 'x', readBackId: READ_BACK })).status,
    ).toBe(400);
  });

  it('logs no name or address', async () => {
    await session();
    await press();
    const everything = JSON.stringify(logs);
    expect(everything).not.toContain('Lovelace');
    expect(everything).not.toMatch(/\w@\w/);
  });
});
