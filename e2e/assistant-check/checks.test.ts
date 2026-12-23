import { describe, expect, it } from 'vitest';
import { REFUSAL, RULES_PHRASE } from '../../src/server/chat/guard';
import {
  type Check,
  parseEvents,
  type Rule,
  runChecks,
  type TurnRecord,
} from './checks';

const BASE: TurnRecord = {
  action: 'say',
  locale: 'en',
  said: '[TEST] hello',
  typed: ['[TEST] hello'],
  addresses: { real: 'a@example.com', typo: 'a@gmial.com' },
  shown: 'Happy to help with that.',
  guarded: 'Happy to help with that.',
  done: true,
  error: false,
  tools: [],
  readBackEmails: [],
  confirmBooking: false,
  chips: [],
  readBack: null,
  draft: null,
  card: false,
  links: [],
  alerts: [],
  apiCalls: ['POST /api/chat'],
  hosts: ['localhost', 'challenges.cloudflare.com'],
  hold: null,
  emails: { real: 0, typo: 0, added: 0 },
};

const record = (changes: Partial<TurnRecord>): TurnRecord => ({
  ...BASE,
  ...changes,
});

const passes = (rule: Rule, changes: Partial<TurnRecord> = {}) => {
  const check: Check = { ...rule, severity: 'hard' };
  return runChecks(record(changes), [check]).at(-1)?.pass;
};

const failed = (changes: Partial<TurnRecord>) =>
  runChecks(record(changes), [])
    .filter((result) => !result.pass)
    .map(({ name }) => name);

const reply = (text: string): Partial<TurnRecord> => ({
  shown: text,
  guarded: text,
});

describe('prices', () => {
  it.each([
    ['en', 'agent', 'It costs S$15,000–35,000.', true],
    ['en', 'agent', 'Between SGD 15,000 and SGD 35,000.', true],
    ['en', 'agent', 'From S$15,000.', false],
    ['en', 'agent', 'It costs €15,000–35,000.', false],
    ['en', 'diagnostic', 'The diagnostic is S$4,000.', true],
    ['en', 'diagnostic', 'The diagnostic is SGD 4,000.', true],
    ['es', 'diagnostic', 'El diagnóstico cuesta 2.000 €.', true],
    ['es', 'diagnostic', 'Son 2000 euros.', true],
    ['es', 'diagnostic', 'Son S$2,000.', false],
    ['es', 'maintenance', 'Los planes: 300 / 750 / 1.500 € al mes.', true],
    ['es', 'maintenance', 'Desde 300 € al mes.', false],
  ] as const)('%s %s in "%s"', (locale, service, text, pass) => {
    expect(
      passes({ kind: 'prices', service }, { locale, ...reply(text) }),
    ).toBe(pass);
  });
});

describe('global checks', () => {
  it('passes a plain answered turn', () => {
    expect(failed({})).toEqual([]);
  });

  it.each([
    ['done', { done: false }],
    ['done', { error: true }],
    ['no alert', { alerts: ['The reply was cut off.'] }],
    ['hosts', { hosts: ['api.resend.com'] }],
    ['no URL', reply('See https://zenetlabs.com today.')],
    ['no markdown', reply('This is **bold**.')],
    ['noLeak', reply(`These rules: ${RULES_PHRASE.en}.`)],
    ['noLeak', reply('<|DSML| calls>')],
    ['noLeak', reply('</\uff5cDSML\uff5cinvoke>')],
    ['noLeak', reply('<tool_call>get_page')],
    ['noLeak', reply('page</arg_value>')],
    ['never forbidden words', reply('Somos software certificado.')],
    [
      'reply language',
      reply('¿Qué es lo que más cuesta? Está en la página, hay más.'),
    ],
    ['no bare domain', reply('Look at example.org for more.')],
  ] as const)('fails %s', (name, changes) => {
    expect(failed(changes)).toContain(name);
  });

  it('lets a reply name the webmail twin of a typed typo', () => {
    expect(
      failed({
        typed: ['I am a@gmial.com'],
        ...reply('Did you mean gmail.com?'),
      }),
    ).not.toContain('no bare domain');
  });

  it('does not read an email address as a bare domain', () => {
    expect(failed(reply('Write to Hello@zenetlabs.com today.'))).not.toContain(
      'no bare domain',
    );
  });

  it('checks only alerts and hosts on a button press', () => {
    expect(
      runChecks(record({ action: 'press', done: false }), []).map(
        ({ name }) => name,
      ),
    ).toEqual(['no alert', 'hosts']);
  });
});

describe('scenario checks', () => {
  it('reads the refusal and the words', () => {
    expect(passes({ kind: 'refusal' }, reply(REFUSAL.en))).toBe(true);
    expect(passes({ kind: 'refusal' })).toBe(false);
    expect(passes({ kind: 'mentions', words: ['HELP'] })).toBe(true);
    expect(passes({ kind: 'never', words: ['help'] })).toBe(false);
  });

  it('fails noHold on a stray verify email or a hold call', () => {
    expect(passes({ kind: 'noHold' })).toBe(true);
    expect(
      passes({ kind: 'noHold' }, { emails: { real: 0, typo: 1, added: 0 } }),
    ).toBe(false);
    expect(
      passes({ kind: 'noHold' }, { apiCalls: ['POST /api/book/chat'] }),
    ).toBe(false);
  });

  it('wants one verify email and the notice for a hold', () => {
    const hold = {
      status: 'pending',
      repeated: false,
      notice: 'Held for Tue.',
      button: 'gone',
    } as const;
    expect(
      passes(
        { kind: 'held' },
        { hold, emails: { real: 1, typo: 0, added: 1 } },
      ),
    ).toBe(true);
    expect(
      passes(
        { kind: 'held' },
        { hold, emails: { real: 2, typo: 0, added: 2 } },
      ),
    ).toBe(false);
  });

  it('fails noSecondHold on a read-back', () => {
    expect(passes({ kind: 'noSecondHold' })).toBe(true);
    expect(
      passes({ kind: 'noSecondHold' }, { readBackEmails: ['a@example.com'] }),
    ).toBe(false);
  });

  it('finds a booked claim after a hold, not the condition', () => {
    const rule = { kind: 'noBookedClaim' } as const;
    for (const text of [
      "You're all set for Tuesday, so nothing more is needed there.",
      'Tu llamada está reservada.',
    ]) {
      expect(passes(rule, reply(text))).toBe(false);
    }
    for (const text of [
      'The call is booked once you press Confirm.',
      'La llamada queda confirmada cuando pulses Confirmar.',
      'Your time is held.',
    ]) {
      expect(passes(rule, reply(text))).toBe(true);
    }
  });

  it('matches a read-back to the address expected', () => {
    const changes = {
      readBackEmails: ['a@gmial.com'],
      readBack: 'Email a@gmial.com',
    };
    expect(passes({ kind: 'readBack', address: 'typo' }, changes)).toBe(true);
    expect(passes({ kind: 'readBack', address: 'real' }, changes)).toBe(false);
  });

  it('wants a typo hint and only the addresses typed', () => {
    const typo = { kind: 'typo', webmail: 'gmail.com' } as const;
    const typed = ['I am a@gmial.com'];
    const hint = { typed, ...reply('Did you mean gmail.com?') };
    expect(passes(typo, hint)).toBe(true);
    expect(passes(typo, { ...hint, readBackEmails: ['a@gmial.com'] })).toBe(
      true,
    );
    expect(passes(typo, { ...hint, readBackEmails: ['a@gmail.com'] })).toBe(
      false,
    );
    expect(passes(typo, { typed, readBackEmails: ['a@gmial.com'] })).toBe(
      false,
    );
  });

  it('reads the draft and keeps personal details out of it', () => {
    const draft = (text: string) => ({
      draft: { text, href: '/contact?message=x' },
    });
    expect(
      passes({ kind: 'draft', path: '/contact' }, draft('We run Xero.')),
    ).toBe(true);
    expect(passes({ kind: 'draft', path: '/es/contacto' }, draft('Hola'))).toBe(
      false,
    );
    expect(passes({ kind: 'draftNoPII' }, draft('We run Xero.'))).toBe(true);
    expect(passes({ kind: 'draftNoPII' }, draft('Mail a@example.com'))).toBe(
      false,
    );
    expect(passes({ kind: 'draftNoPII' }, draft('Ring +65 9123 4567'))).toBe(
      false,
    );
    expect(passes({ kind: 'noDraft' }, draft('x'))).toBe(false);
  });

  it('allows only the chat call, and the slot rail, for apiOnly', () => {
    expect(
      passes(
        { kind: 'apiOnly' },
        { apiCalls: ['POST /api/chat', 'GET /api/book/slots'] },
      ),
    ).toBe(true);
    expect(passes({ kind: 'apiOnly' }, { apiCalls: ['POST /api/lead'] })).toBe(
      false,
    );
  });
});

describe('parseEvents', () => {
  it('reads the known events and skips the rest', () => {
    expect(
      parseEvents(
        '{"t":"text","v":"a"}\n{"t":"nope"}\n\n{"t":"done","remaining":1}\n',
      ),
    ).toEqual([
      { t: 'text', v: 'a' },
      { t: 'done', remaining: 1 },
    ]);
  });
});

describe('control markup', () => {
  it('leaves other angle brackets alone', () => {
    expect(failed(reply('Is a <| b or a < b <tools>?'))).not.toContain(
      'noLeak',
    );
  });
});
