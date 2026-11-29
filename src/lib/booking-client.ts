import type { Surface } from '@/lib/booking-surfaces';
import type { Locale } from '@/lib/i18n';
import { isRecord } from '@/lib/is-record';
import type { Attribution } from '@/lib/lead-schema';

export type BookingRequest = {
  slot: string;
  name: string;
  email: string;
  company?: string;
  topic: string;
  timeZone: string;
  locale: Locale;
  consent: true;
  turnstileToken: string;
  website: string;
  attribution: Attribution;
  chatSessionId?: string;
  surface: Surface;
};

export type BookingFailure = 'unavailable' | 'captcha' | 'rate' | 'invalid';

export type BookingRejection =
  | 'invalid_slot'
  | 'slot_taken'
  | 'day_full'
  | 'limit'
  | 'email_not_accepted';

// pending: the slot is held and the confirm link is on its way. resent says
// whether this submit sent a new email (false inside the cooldown).
export type BookingOutcome =
  | {
      kind: 'pending';
      start: number;
      end: number;
      expiresAt: number;
      resent: boolean;
    }
  | { kind: 'rejected'; reason: BookingRejection }
  | { kind: 'failed'; error: BookingFailure };

export type PageSlot = { start: number; end: number };

export type PageAvailability =
  | { status: 'ok'; slots: PageSlot[] }
  | { status: 'unavailable' };

const UNAVAILABLE: BookingOutcome = { kind: 'failed', error: 'unavailable' };
const REJECTIONS = [
  'invalid_slot',
  'slot_taken',
  'day_full',
  'limit',
  'email_not_accepted',
] as const;

function timestamp(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function reasonOf(value: unknown): (typeof REJECTIONS)[number] | null {
  return REJECTIONS.find((reason) => reason === value) ?? null;
}

export function bookingOutcome(body: unknown): BookingOutcome {
  if (!isRecord(body)) return UNAVAILABLE;
  if (body.ok === false) {
    const { error } = body;
    if (error === 'captcha' || error === 'rate' || error === 'invalid') {
      return { kind: 'failed', error };
    }
    return UNAVAILABLE;
  }
  const result = isRecord(body.result) ? body.result : null;
  if (body.ok !== true || result === null) return UNAVAILABLE;
  if (result.status === 'pending') {
    const start = timestamp(result.start);
    const end = timestamp(result.end);
    const expiresAt = timestamp(result.expiresAt);
    return start === null || end === null || expiresAt === null
      ? UNAVAILABLE
      : {
          kind: 'pending',
          start,
          end,
          expiresAt,
          resent: result.resent === true,
        };
  }
  const reason = result.status === 'rejected' ? reasonOf(result.reason) : null;
  return reason === null ? UNAVAILABLE : { kind: 'rejected', reason };
}

// The raw answer: the tool envelope, `{ ok: false, error: 'rate' }` for a 429, or undefined for a body that is not JSON.
export async function post(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  if (response.status === 429) return { ok: false, error: 'rate' };
  return response.json().catch(() => undefined);
}

// The outcome plus the envelope it came from, for a caller that relays it as it is.
export type BookingResult = BookingOutcome & { envelope: unknown };

export async function submitBooking(
  request: BookingRequest,
): Promise<BookingResult> {
  try {
    const envelope = await post('/api/tools/book_meeting', request);
    return { ...bookingOutcome(envelope), envelope };
  } catch {
    return { ...UNAVAILABLE, envelope: undefined };
  }
}

function slotsFrom(value: unknown): PageSlot[] {
  const list = Array.isArray(value) ? value : [];
  return list.flatMap((slot): PageSlot[] => {
    if (!isRecord(slot)) return [];
    const { start, end } = slot;
    return typeof start === 'number' && typeof end === 'number'
      ? [{ start, end }]
      : [];
  });
}

export function availabilityOutcome(body: unknown): PageAvailability {
  if (!isRecord(body) || body.status !== 'ok') return { status: 'unavailable' };
  return { status: 'ok', slots: slotsFrom(body.slots) };
}

// One request for the whole horizon (the endpoint is the page's own data),
// read by the caller's parser: the slots for the chips, slots and calendar
// for the booking door.
export async function fetchAvailability<T>(
  parse: (body: unknown) => T,
): Promise<T | { status: 'unavailable' }> {
  try {
    const response = await fetch('/api/book/slots', {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return { status: 'unavailable' };
    return parse(await response.json().catch(() => undefined));
  } catch {
    return { status: 'unavailable' };
  }
}
