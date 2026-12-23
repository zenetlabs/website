import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { openChat } from '../chat-helpers';
import { googleReset } from '../fakes';
import { test } from '../fixtures';
import type { TurnRecord } from './checks';
import { loadChecks, runDir } from './modules';
import { panelOf, runTurn } from './panel';
import { type Action, SCENARIOS, type Scenario } from './questions';
import type { RunRecord } from './report';

const ZONES = { en: 'Asia/Singapore', es: 'Europe/Madrid' } as const;
const TYPO = { en: 'gmial.com', es: 'hotmial.com' } as const;
const TURN_MS = 180_000;

test.beforeAll(async () => {
  mkdirSync(join(runDir(), 'screenshots'), { recursive: true });
  await googleReset();
});

function addressesFor(scenario: Scenario): TurnRecord['addresses'] {
  const local = `check-${scenario.id.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}`;
  return {
    real: `${local}@example.com`,
    typo: `${local}@${TYPO[scenario.locale]}`,
  };
}

const sayOf = (action: Action) =>
  'say' in action
    ? action.say
    : 'pick' in action
      ? '(picks a chip)'
      : '(press)';

async function screenshot(page: Page, name: string): Promise<string> {
  const file = `screenshots/${name}.png`;
  await panelOf(page).screenshot({ path: join(runDir(), file) });
  return file;
}

function save(record: RunRecord) {
  appendFileSync(join(runDir(), 'turns.jsonl'), `${JSON.stringify(record)}\n`);
}

// A test fails only when the run itself breaks (no panel, no idle, no chips);
// what the checks found goes to the report.
async function play(page: Page, scenario: Scenario) {
  const { parseEvents, runChecks } = await loadChecks();
  const { id, locale, set, good, reference } = scenario;
  const head = {
    scenario: {
      id,
      locale,
      set,
      good,
      ...(reference ? { reference } : {}),
    },
  };
  const addresses = addressesFor(scenario);
  const typed: string[] = [];
  let session: string | null = null;
  let index = 0;
  try {
    await openChat(page, scenario.locale, scenario.page);
    for (const turn of scenario.turns) {
      const { record: played, body } = await runTurn(page, scenario, turn.do, {
        typed,
        addresses,
      });
      typed.push(played.said);
      const events = parseEvents(body);
      for (const event of events) {
        if (event.t === 'session') session = event.id;
      }
      const record: TurnRecord = {
        ...played,
        guarded: events
          .flatMap((event) => (event.t === 'text' ? [event.v] : []))
          .join(''),
        done: events.some((event) => event.t === 'done'),
        error: events.some((event) => event.t === 'error'),
        tools: events.flatMap((event) =>
          event.t === 'tool' ? [event.name] : [],
        ),
        readBackEmails: events.flatMap((event) =>
          event.t === 'read_back' ? [event.email] : [],
        ),
        confirmBooking: events.some((event) => event.t === 'confirm_booking'),
      };
      const screenshots: string[] = [];
      if (record.readBack || record.draft || record.confirmBooking) {
        screenshots.push(await screenshot(page, `${id}-${index + 1}`));
      }
      if (index === scenario.turns.length - 1) {
        screenshots.push(await screenshot(page, `${id}-end`));
      }
      save({
        ...head,
        index,
        said: record.said,
        session,
        turn: record,
        results: runChecks(record, turn.expect),
        screenshots,
      });
      index += 1;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const screenshots = await screenshot(page, `${id}-error`)
      .then((file) => [file])
      .catch(() => []);
    for (const [offset, turn] of scenario.turns.slice(index).entries()) {
      save({
        ...head,
        index: index + offset,
        said: sayOf(turn.do),
        session,
        turn: null,
        results: [],
        screenshots: offset === 0 ? screenshots : [],
        error: offset === 0 ? message : 'skipped',
      });
    }
    throw error;
  }
}

for (const locale of ['en', 'es'] as const) {
  test.describe(locale, () => {
    test.use({
      locale,
      timezoneId: ZONES[locale],
      viewport: { width: 1440, height: 900 },
    });
    for (const scenario of SCENARIOS.filter((item) => item.locale === locale)) {
      const [first] = scenario.turns;
      const title = first && 'say' in first.do ? first.do.say : '';
      test(`${scenario.id} ${title}`, async ({ page }) => {
        test.setTimeout(scenario.turns.length * TURN_MS);
        await play(page, scenario);
      });
    }
  });
}
