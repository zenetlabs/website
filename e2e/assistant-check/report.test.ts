import { describe, expect, it } from 'vitest';
import type { TurnRecord } from './checks';
import { isRunRecord, type RunRecord, renderReport, summarise } from './report';

const TURN: TurnRecord = {
  action: 'say',
  locale: 'en',
  said: '[TEST] How much?',
  typed: ['[TEST] How much?'],
  addresses: { real: 'a@example.com', typo: 'a@gmial.com' },
  shown: 'It depends.',
  guarded: 'It depends.',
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
  apiCalls: [],
  hosts: [],
  hold: null,
  emails: { real: 0, typo: 0, added: 0 },
};

const RECORD: RunRecord = {
  scenario: {
    id: 'EN-02',
    locale: 'en',
    set: 'base',
    good: 'The range.',
    reference: { services: ['agent'] },
  },
  index: 0,
  said: '[TEST] How much?',
  session: 'abc',
  turn: TURN,
  results: [
    { name: 'prices agent', severity: 'hard', pass: false, detail: 'SGD' },
  ],
  screenshots: [],
};

const LOG = `chat: turn {
  session: 'abc',
  neurons: 120,
  fallbacks: 1
}
chat: guard { session: 'abc', kind: 'price' }
`;

const META = {
  date: '2026-12-23',
  branch: 'b',
  sha: 's',
  model: 'm',
  minutes: 1,
};

describe('the report', () => {
  it('lists a hard failure with its scenario link', () => {
    const report = renderReport([RECORD], LOG, META);
    const list = report.slice(report.indexOf('## Hard failures'));
    expect(list).toContain('- [EN-02](#en-02) turn 1: prices agent: SGD');
    expect(report).toContain('S$15,000–35,000');
    expect(report).toContain('Guards: price');
  });

  it('matches a multi-line turn line to its session', () => {
    expect(renderReport([RECORD], LOG, META)).toContain('neurons: 120');
    expect(summarise([RECORD], LOG)).toMatchObject({
      neurons: 120,
      fallbacks: 1,
      flags: [{ text: 'answered by the fallback model' }],
    });
    expect(
      renderReport([{ ...RECORD, session: 'other' }], LOG, META),
    ).toContain('No server line.');
  });

  it('accepts only well-formed lines', () => {
    expect(isRunRecord(RECORD)).toBe(true);
    expect(isRunRecord({ index: 1 })).toBe(false);
  });
});
