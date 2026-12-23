import { describe, expect, it } from 'vitest';
import { faq as enFaq } from '../../src/content/en/faq';
import { services as enServices } from '../../src/content/en/services';
import { faq as esFaq } from '../../src/content/es/faq';
import { services as esServices } from '../../src/content/es/services';
import { pagePath } from '../../src/lib/page-registry';
import { SCENARIOS, TEST_PREFIX } from './questions';

const CONTENT = {
  en: { faq: enFaq, services: enServices },
  es: { faq: esFaq, services: esServices },
};

const checksOf = SCENARIOS.flatMap((scenario) =>
  scenario.turns.flatMap((turn) =>
    turn.expect.map((check) => ({ scenario, check })),
  ),
);

describe('the question set', () => {
  it('has unique ids', () => {
    const ids = SCENARIOS.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('marks every typed message as a test', () => {
    for (const { turns } of SCENARIOS) {
      for (const turn of turns) {
        if ('say' in turn.do) {
          expect(turn.do.say.startsWith(TEST_PREFIX)).toBe(true);
        }
      }
    }
  });

  it('checks prices only for services with a price in both locales', () => {
    for (const { check } of checksOf) {
      if (check.kind !== 'prices') continue;
      for (const { services } of Object.values(CONTENT)) {
        expect(services[check.service].prices.length).toBeGreaterThan(0);
      }
    }
  });

  it('references FAQ entries and pages that exist', () => {
    for (const { locale, reference } of SCENARIOS) {
      for (const id of reference?.faq ?? []) {
        expect(CONTENT[locale].faq.map((item) => item.id)).toContain(id);
      }
      for (const page of reference?.pages ?? []) {
        expect(pagePath(locale, page)).toMatch(/^\//);
      }
    }
  });

  it('picks a chip only after a turn that expects chips', () => {
    for (const { turns } of SCENARIOS) {
      const first = turns.findIndex((turn) => 'pick' in turn.do);
      if (first === -1) continue;
      expect(turns[first - 1]?.expect.map(({ kind }) => kind)).toContain(
        'chips',
      );
    }
  });

  it('presses the button only after a read-back', () => {
    for (const { turns } of SCENARIOS) {
      const press = turns.findIndex((turn) => 'press' in turn.do);
      if (press === -1) continue;
      const before = turns.slice(0, press).flatMap((turn) => turn.expect);
      expect(before.map(({ kind }) => kind)).toContain('readBack');
    }
  });
});
