import { BOOKING_LIMITS } from '@/lib/booking-limits';
import { AGENT_MESSAGE_MAX } from '@/lib/contact-draft';
import type { GuardError } from '@/lib/guard-error';
import type { Locale } from '@/lib/i18n';
import { isRecord } from '@/lib/is-record';
import {
  NAVIGATE_TARGETS,
  type NavigateSection,
  type NavigateTarget,
} from '@/lib/navigate';

export type ChatError = GuardError | 'session' | 'session-full' | 'budget';

// Written out for the browser, which must not import the server module; the
// Record type fails to compile if a ChatError is missing.
const CHAT_ERRORS: Record<ChatError, true> = {
  origin: true,
  unsupported: true,
  rate: true,
  'too-large': true,
  invalid: true,
  captcha: true,
  session: true,
  'session-full': true,
  budget: true,
  unavailable: true,
};

export type Proposal = { slot: string; topic: string };

// The booking details the assistant was given, shown back with the hold
// button; `id` is what the button sends.
export type ReadBack = {
  id: string;
  slot: string;
  name: string;
  email: string;
  company: string | null;
};

const MAX_SLOTS = 8;

// A zone the browser can format times in (an unknown one throws).
function isUsableZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export type ChatEvent =
  | { t: 'session'; id: string }
  | { t: 'tool'; name: string }
  | { t: 'text'; v: string }
  | {
      t: 'navigate';
      page: NavigateTarget;
      section?: NavigateSection;
      href: string;
    }
  | { t: 'confirm_booking'; proposal: Proposal }
  | ({ t: 'read_back' } & ReadBack)
  // The message the assistant drafted for the contact form; the client builds the link.
  | { t: 'contact_draft'; message: string }
  // The free slots check_availability returned this turn, as epoch ms.
  | { t: 'slots'; zone: string; starts: number[] }
  | { t: 'error'; code: 'unavailable' }
  | { t: 'done'; remaining: number };

export type ChatRequestBody = {
  locale: Locale;
  message: string;
  page: string;
  timeZone: string;
} & ({ sessionId: string } | { turnstileToken: string });

export type ChatFailure = { ok: false; error: ChatError };

export function isChatFailure(value: unknown): value is ChatFailure {
  return (
    isRecord(value) &&
    value.ok === false &&
    typeof value.error === 'string' &&
    Object.hasOwn(CHAT_ERRORS, value.error)
  );
}

function isInstant(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function isText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

// One @, something before it, and a dot inside the domain.
function looksLikeEmail(value: unknown): boolean {
  if (!isText(value, BOOKING_LIMITS.email)) return false;
  const [local, domain, ...rest] = value.split('@');
  return (
    rest.length === 0 &&
    local !== undefined &&
    local !== '' &&
    domain !== undefined &&
    /^[^.\s]+(?:\.[^.\s]+)+$/.test(domain)
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// What a press of "Yes, hold this time" came to, for the panel.
type HoldRefusal =
  | 'taken'
  | 'limit'
  | 'disposable'
  | 'alreadyHeld'
  | 'stale'
  | 'expired'
  | 'retry'
  | 'busy'
  | 'rate'
  | 'error';

export type HoldOutcome =
  | { kind: 'held'; repeated: boolean }
  | { kind: HoldRefusal };

const REJECTED: Record<string, HoldRefusal> = {
  slot_taken: 'taken',
  invalid_slot: 'taken',
  day_full: 'taken',
  limit: 'limit',
  email_not_accepted: 'disposable',
  already_held: 'alreadyHeld',
};

// A refusal is read from its status: 404 the conversation expired, 409 the
// read-back was replaced or refused, 423 a press still running, 429 the rate
// limit. A transient failure (`retry`) keeps the button.
export function holdOutcomeOf(status: number, body: unknown): HoldOutcome {
  if (status === 404) return { kind: 'expired' };
  if (status === 409) return { kind: 'stale' };
  if (status === 423) return { kind: 'busy' };
  if (status === 429) return { kind: 'rate' };
  if (status !== 200 || !isRecord(body)) return { kind: 'error' };
  const result = isRecord(body.result) ? body.result : {};
  if (result.status === 'pending') {
    return { kind: 'held', repeated: body.repeated === true };
  }
  if (result.status === 'unavailable') return { kind: 'retry' };
  if (result.status === 'rejected' && typeof result.reason === 'string') {
    return { kind: REJECTED[result.reason] ?? 'error' };
  }
  return { kind: 'error' };
}

export function isChatEvent(value: unknown): value is ChatEvent {
  if (!isRecord(value)) return false;
  switch (value.t) {
    case 'session':
      return typeof value.id === 'string';
    case 'tool':
      return typeof value.name === 'string';
    case 'text':
      return typeof value.v === 'string';
    case 'navigate':
      return (
        typeof value.href === 'string' &&
        NAVIGATE_TARGETS.some((page) => page === value.page)
      );
    case 'confirm_booking':
      return (
        isRecord(value.proposal) &&
        typeof value.proposal.slot === 'string' &&
        typeof value.proposal.topic === 'string'
      );
    case 'read_back':
      return (
        typeof value.id === 'string' &&
        UUID.test(value.id) &&
        isInstant(value.slot) &&
        isText(value.name, BOOKING_LIMITS.name) &&
        looksLikeEmail(value.email) &&
        (value.company === null ||
          isText(value.company, BOOKING_LIMITS.company))
      );
    case 'contact_draft':
      return (
        typeof value.message === 'string' &&
        value.message.length > 0 &&
        value.message.length <= AGENT_MESSAGE_MAX
      );
    case 'slots':
      return (
        typeof value.zone === 'string' &&
        isUsableZone(value.zone) &&
        Array.isArray(value.starts) &&
        value.starts.length <= MAX_SLOTS &&
        value.starts.every(Number.isSafeInteger)
      );
    case 'error':
      return value.code === 'unavailable';
    case 'done':
      return typeof value.remaining === 'number';
    default:
      return false;
  }
}
