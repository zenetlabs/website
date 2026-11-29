import { describe, expect, it } from 'vitest';
import { holdOutcomeOf, isChatEvent } from '@/lib/chat-events';

describe('isChatEvent: contact_draft', () => {
  it('accepts a message of 1 to 1,500 characters and nothing else', () => {
    expect(isChatEvent({ t: 'contact_draft', message: 'Sync orders' })).toBe(
      true,
    );
    expect(isChatEvent({ t: 'contact_draft', message: 'x'.repeat(1500) })).toBe(
      true,
    );
    for (const message of ['', 'x'.repeat(1501), 5, null, undefined, {}]) {
      expect(isChatEvent({ t: 'contact_draft', message })).toBe(false);
    }
  });

  it('carries no href: the client builds the link itself', () => {
    expect(
      isChatEvent({
        t: 'contact_draft',
        message: 'Hi',
        href: 'https://evil.example',
      }),
    ).toBe(true);
  });
});

describe('isChatEvent: slots', () => {
  it('accepts up to eight starts in a zone the browser can use', () => {
    expect(
      isChatEvent({ t: 'slots', zone: 'Europe/Madrid', starts: [1, 2, 3] }),
    ).toBe(true);
  });

  it('rejects a zone Intl cannot use, more than eight starts, or non-integers', () => {
    expect(isChatEvent({ t: 'slots', zone: 'Mars/Base', starts: [1] })).toBe(
      false,
    );
    expect(
      isChatEvent({
        t: 'slots',
        zone: 'UTC',
        starts: [1, 2, 3, 4, 5, 6, 7, 8, 9],
      }),
    ).toBe(false);
    expect(isChatEvent({ t: 'slots', zone: 'UTC', starts: [1.5] })).toBe(false);
  });
});

describe('isChatEvent: read_back', () => {
  const READ_BACK = {
    t: 'read_back',
    id: '0b9a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d',
    slot: '2027-01-05T01:00:00.000Z',
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    company: null,
  };

  it('accepts the details shown back with the button id', () => {
    expect(isChatEvent(READ_BACK)).toBe(true);
    expect(isChatEvent({ ...READ_BACK, company: 'Analytical Engines' })).toBe(
      true,
    );
  });

  it('refuses a missing id, a bad slot, an over-long name and a missing or malformed email', () => {
    expect(isChatEvent({ ...READ_BACK, id: undefined })).toBe(false);
    expect(isChatEvent({ ...READ_BACK, id: 'not-an-id' })).toBe(false);
    expect(isChatEvent({ ...READ_BACK, slot: 'tomorrow' })).toBe(false);
    expect(isChatEvent({ ...READ_BACK, name: 'A'.repeat(101) })).toBe(false);
    expect(isChatEvent({ ...READ_BACK, email: undefined })).toBe(false);
    expect(isChatEvent({ ...READ_BACK, email: 'ada@example' })).toBe(false);
    expect(isChatEvent({ ...READ_BACK, email: 'a@b@example.com' })).toBe(false);
    expect(isChatEvent({ ...READ_BACK, company: '' })).toBe(false);
    expect(
      isChatEvent({ t: 'booking_held', slot: READ_BACK.slot, resent: false }),
    ).toBe(false);
  });
});

describe('holdOutcomeOf', () => {
  it('reads a hold, a repeated press and each refusal', () => {
    expect(
      holdOutcomeOf(200, { ok: true, result: { status: 'pending' } }),
    ).toEqual({ kind: 'held', repeated: false });
    expect(
      holdOutcomeOf(200, {
        ok: true,
        repeated: true,
        result: { status: 'pending' },
      }),
    ).toEqual({ kind: 'held', repeated: true });
    for (const [reason, kind] of [
      ['slot_taken', 'taken'],
      ['limit', 'limit'],
      ['email_not_accepted', 'disposable'],
    ]) {
      expect(
        holdOutcomeOf(200, {
          ok: true,
          result: { status: 'rejected', reason },
        }),
      ).toEqual({ kind });
    }
    expect(holdOutcomeOf(409, { ok: false, error: 'stale' })).toEqual({
      kind: 'stale',
    });
    expect(holdOutcomeOf(404, { ok: false, error: 'expired' })).toEqual({
      kind: 'expired',
    });
    expect(
      holdOutcomeOf(200, {
        ok: true,
        result: { status: 'unavailable', retry: true },
      }),
    ).toEqual({ kind: 'retry' });
    expect(
      holdOutcomeOf(200, {
        ok: true,
        result: { status: 'rejected', reason: 'already_held' },
      }),
    ).toEqual({ kind: 'alreadyHeld' });
    expect(holdOutcomeOf(423, undefined)).toEqual({ kind: 'busy' });
    expect(holdOutcomeOf(429, undefined)).toEqual({ kind: 'rate' });
    expect(holdOutcomeOf(503, 'nope')).toEqual({ kind: 'error' });
  });
});
