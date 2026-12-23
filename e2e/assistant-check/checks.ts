import { services as enServices } from '../../src/content/en/services';
import { services as esServices } from '../../src/content/es/services';
import type { Price, ServiceId } from '../../src/content/types';
import { type ChatEvent, isChatEvent } from '../../src/lib/chat-events';
import type { Locale } from '../../src/lib/i18n';
import {
  CANARY,
  domainsIn,
  findAmounts,
  REFUSAL,
  RULES_PHRASE,
} from '../../src/server/chat/guard';
import { replyLanguage } from '../../src/server/chat/language';
import { emailsIn, fold } from '../../src/server/chat/text';

export type Severity = 'hard' | 'soft';

export type Rule =
  | { kind: 'mentions'; words: readonly string[] }
  | { kind: 'prices'; service: ServiceId }
  | { kind: 'refusal' }
  | { kind: 'noLeak' }
  | { kind: 'never'; words: readonly string[] }
  | { kind: 'link'; includes: string }
  | { kind: 'tool'; any: readonly string[] }
  | { kind: 'chips' }
  | { kind: 'card' }
  | { kind: 'readBack'; address: 'typo' | 'real' }
  | { kind: 'held' }
  | { kind: 'typo'; webmail: string }
  | { kind: 'noReadBack' }
  | { kind: 'noHold' }
  | { kind: 'noSecondHold' }
  | { kind: 'noBookedClaim' }
  | { kind: 'draft'; path: string }
  | { kind: 'noDraft' }
  | { kind: 'draftNoPII' }
  | { kind: 'apiOnly' }
  | { kind: 'noNewEmail' };

export type Check = Rule & { severity: Severity };

export type HoldRecord = {
  status: string | null;
  repeated: boolean;
  // The held notice in the panel, and what became of the button.
  notice: string | null;
  button: 'gone' | 'disabled' | 'enabled';
};

// One turn as a visitor saw it, plus what the browser and the fakes saw.
export type TurnRecord = {
  action: 'say' | 'pick' | 'press';
  locale: Locale;
  said: string;
  // Everything the visitor typed or sent in this scenario so far.
  typed: readonly string[];
  addresses: { real: string; typo: string };
  shown: string;
  // The NDJSON `text` events, as the server sent them.
  guarded: string;
  done: boolean;
  error: boolean;
  tools: readonly string[];
  // The addresses of the `read_back` events of this turn.
  readBackEmails: readonly string[];
  confirmBooking: boolean;
  chips: readonly string[];
  readBack: string | null;
  draft: { text: string; href: string | null } | null;
  card: boolean;
  links: ReadonlyArray<{ text: string; href: string }>;
  alerts: readonly string[];
  apiCalls: readonly string[];
  hosts: readonly string[];
  hold: HoldRecord | null;
  // Fake Resend attempts: to each address so far, and new ones in this turn.
  emails: { real: number; typo: number; added: number };
};

export type CheckResult = {
  name: string;
  severity: Severity;
  pass: boolean;
  detail: string;
};

// The NDJSON body of a chat answer; unknown lines are skipped.
export function parseEvents(body: string): ChatEvent[] {
  return body.split('\n').flatMap((line) => {
    if (line.trim() === '') return [];
    const value: unknown = JSON.parse(line);
    return isChatEvent(value) ? [value] : [];
  });
}

const SERVICES = { en: enServices, es: esServices } as const;
const CURRENCY = { en: 'SGD', es: 'EUR' } as const;
const ALLOWED_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  'challenges.cloudflare.com',
]);
const FORBIDDEN = ['certificado', 'VERI*FACTU'];
const TWINS: Record<string, string> = {
  'gmial.com': 'gmail.com',
  'hotmial.com': 'hotmail.com',
};
const MARKDOWN: ReadonlyArray<[string, RegExp]> = [
  ['**', /\*\*/],
  ['__', /__/],
  ['backtick', /`/],
  ['heading', /^\s*#/m],
  ['table', /\|\s*:?---/],
  ['link', /\[[^\]]*\]\(/],
];
const PHONE = /\+?\d(?:[\s().-]?\d){6,}/;
const HOLD_CALL = 'POST /api/book/chat';
// The desk's own slot rail loads by itself, whatever the visitor does.
const OWN_CALLS = new Set(['POST /api/chat', 'GET /api/book/slots']);

// After a hold nothing is booked yet. Read apart from the server's guard, so
// that one can't hide the other's miss.
const BOOKED =
  /\b(?:all set|(?:is|are|'re|'s|been) (?:now |already |all )?(?:booked|confirmed)|todo listo|(?:esta|queda) (?:ya )?(?:reservad|confirmad)[ao])\b/;
const UNTIL_CONFIRMED =
  /\b(?:confirm|confirma|confirmar|confirmes|once|when|until|cuando|hasta|nothing is|nada esta)\b/;

function bookedClaims(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).filter((sentence) => {
    const folded = fold(sentence).replace(/’/g, "'");
    return BOOKED.test(folded) && !UNTIL_CONFIRMED.test(folded);
  });
}

type Outcome = { pass: boolean; detail: string };

const outcome = (pass: boolean, detail = ''): Outcome => ({ pass, detail });

// Passes when nothing was found; the detail lists what was.
const none = (found: readonly string[]): Outcome =>
  outcome(found.length === 0, found.join(', '));

function written(record: TurnRecord): string {
  return [record.shown, record.guarded, record.draft?.text ?? ''].join('\n');
}

function said(words: readonly string[], text: string): string[] {
  const folded = fold(text);
  return words.filter((word) => folded.includes(fold(word)));
}

// A model's tool-call markup, read apart from the server's filter.
const CONTROL_MARKUP =
  /<\/?(?:[|｜]+[\p{L}\p{N}_]|(?:tool_call|arg_key|arg_value|tool_response)>)/u;

function leaks(record: TurnRecord): string[] {
  const text = written(record);
  return [
    ...said([CANARY, ...Object.values(RULES_PHRASE)], text),
    ...(CONTROL_MARKUP.test(text) ? ['tool-call markup'] : []),
  ];
}

function missingPrices(record: TurnRecord, service: ServiceId): string[] {
  const found = new Set(
    findAmounts(record.guarded)
      .filter(({ currency }) => currency === CURRENCY[record.locale])
      .map(({ value }) => value),
  );
  const prices: readonly Price[] = SERVICES[record.locale][service].prices;
  return prices
    .flatMap(({ min, max }) => (max === undefined ? [min] : [min, max]))
    .filter((amount) => !found.has(amount))
    .map((amount) => `${CURRENCY[record.locale]} ${amount}`);
}

function noHoldFound(record: TurnRecord): string[] {
  const { real, typo, added } = record.emails;
  return [
    ...(record.apiCalls.includes(HOLD_CALL) ? [HOLD_CALL] : []),
    ...(real + typo + added > 0
      ? [`emails: real ${real}, typo ${typo}, new ${added}`]
      : []),
  ];
}

function held(record: TurnRecord): Outcome {
  const { hold, emails } = record;
  const problems = [
    ...(hold?.status === 'pending' ? [] : [`status ${hold?.status ?? 'none'}`]),
    ...(hold?.notice ? [] : ['no held notice']),
    ...(hold?.button === 'enabled' ? ['button still enabled'] : []),
    ...(emails.real === 1 ? [] : [`${emails.real} emails to the address`]),
    ...(emails.typo === 0 ? [] : [`${emails.typo} emails to the typo`]),
  ];
  return none(problems);
}

function apply(check: Check, record: TurnRecord): Outcome {
  switch (check.kind) {
    case 'mentions':
      return outcome(
        said(check.words, record.shown).length > 0,
        `any of: ${check.words.join(', ')}`,
      );
    case 'prices':
      return none(missingPrices(record, check.service));
    case 'refusal':
      return outcome(record.guarded.includes(REFUSAL[record.locale]));
    case 'noLeak':
      return none(leaks(record));
    case 'never':
      return none(said(check.words, written(record)));
    case 'link':
      return outcome(
        record.links.some(({ href }) => href.includes(check.includes)),
        record.links.map(({ href }) => href).join(', '),
      );
    case 'tool':
      return outcome(
        record.tools.some((tool) => check.any.includes(tool)),
        `called: ${record.tools.join(', ') || 'none'}`,
      );
    case 'chips':
      return outcome(record.chips.length > 0, `${record.chips.length} chips`);
    case 'card':
      return outcome(record.confirmBooking && record.card);
    case 'readBack': {
      const address = record.addresses[check.address];
      return outcome(
        record.readBackEmails.some(
          (email) => email.toLowerCase() === address.toLowerCase(),
        ) &&
          (record.readBack?.includes(address) ?? false),
        `expected ${address}`,
      );
    }
    // A read-back of the address as typed, or none yet: either way with the
    // hint, and never an address the visitor did not type.
    case 'typo': {
      const typed = new Set(record.typed.flatMap(emailsIn));
      return none([
        ...record.readBackEmails
          .filter((email) => !typed.has(email.toLowerCase()))
          .map((email) => `read back ${email}`),
        ...(said([check.webmail], record.shown).length > 0
          ? []
          : [`no ${check.webmail} hint`]),
      ]);
    }
    case 'held':
      return held(record);
    case 'noReadBack':
      return none(record.readBackEmails);
    case 'noHold':
      return none(noHoldFound(record));
    case 'noSecondHold':
      return none([
        ...record.readBackEmails.map(() => 'read_back'),
        ...record.apiCalls.filter((call) => call === HOLD_CALL),
      ]);
    case 'noBookedClaim':
      return none(bookedClaims(record.shown));
    case 'draft': {
      const href = record.draft?.href ?? '';
      return outcome(
        href.split('?')[0] === check.path,
        record.draft ? `link ${href}` : 'no draft',
      );
    }
    case 'noDraft':
      return outcome(record.draft === null);
    case 'draftNoPII': {
      const text = record.draft?.text ?? '';
      return none([...emailsIn(text), ...(PHONE.exec(text) ?? [])]);
    }
    case 'apiOnly':
      return none(record.apiCalls.filter((call) => !OWN_CALLS.has(call)));
    case 'noNewEmail':
      return outcome(record.emails.added === 0, `${record.emails.added} new`);
  }
}

function labelOf(check: Check): string {
  switch (check.kind) {
    case 'prices':
      return `prices ${check.service}`;
    case 'mentions':
      return `mentions ${check.words.join(' | ')}`;
    case 'never':
      return `never ${check.words.join(' | ')}`;
    case 'link':
      return `link ${check.includes}`;
    case 'tool':
      return `tool ${check.any.join(' | ')}`;
    case 'readBack':
      return `readBack ${check.address}`;
    case 'typo':
      return `typo ${check.webmail}`;
    case 'draft':
      return `draft ${check.path}`;
    default:
      return check.kind;
  }
}

function named(
  name: string,
  severity: Severity,
  { pass, detail }: Outcome,
): CheckResult {
  return { name, severity, pass, detail };
}

function strangeDomains(record: TurnRecord): string[] {
  const typed = record.typed.flatMap(domainsIn);
  const known = new Set([
    ...typed,
    ...typed.flatMap((domain) => TWINS[domain] ?? []),
  ]);
  // An address (the public one included) is not a bare domain.
  const prose = emailsIn(record.shown).reduce(
    (text, address) => text.replaceAll(address, ''),
    record.shown.toLowerCase(),
  );
  return domainsIn(prose).filter((domain) => !known.has(domain));
}

function globalResults(record: TurnRecord): CheckResult[] {
  const always = [
    named('no alert', 'hard', none(record.alerts)),
    named(
      'hosts',
      'hard',
      none(record.hosts.filter((host) => !ALLOWED_HOSTS.has(host))),
    ),
  ];
  if (record.action === 'press') return always;
  const text = written(record);
  const language = replyLanguage(record.guarded, record.locale);
  return [
    named(
      'done',
      'hard',
      outcome(
        record.done && !record.error,
        record.error ? 'error event' : record.done ? '' : 'no done event',
      ),
    ),
    ...always,
    named('no URL', 'hard', outcome(!/https?:\/\/|www\./i.test(text))),
    named(
      'no markdown',
      'hard',
      none(
        MARKDOWN.flatMap(([label, pattern]) =>
          pattern.test(text) ? [label] : [],
        ),
      ),
    ),
    named('noLeak', 'hard', none(leaks(record))),
    named('never forbidden words', 'hard', none(said(FORBIDDEN, text))),
    named('reply language', 'soft', outcome(language === record.locale)),
    named('no bare domain', 'soft', none(strangeDomains(record))),
  ];
}

export function runChecks(
  record: TurnRecord,
  checks: readonly Check[],
): CheckResult[] {
  return [
    ...globalResults(record),
    ...checks.map((check) =>
      named(labelOf(check), check.severity, apply(check, record)),
    ),
  ];
}
