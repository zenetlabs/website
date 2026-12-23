import {
  expect,
  type Locator,
  type Page,
  type Request,
} from '@playwright/test';
import { z } from 'zod';
import { chatCopy as en } from '../../src/content/en/chat';
import { chatCopy as es } from '../../src/content/es/chat';
import { allAttempts, attemptsFor } from '../fakes';
import type { HoldRecord, TurnRecord } from './checks';
import type { Action, Scenario } from './questions';

const COPY = { en, es } as const;
// Between the end of one model-bound turn and the next send: deepseek's 20
// requests a minute are shared with production.
const PACE_MS = 15_000;
const REPLY_MS = 150_000;
const SHORT_MS = 30_000;

const holdAnswer = z.object({
  result: z.object({ status: z.string() }).optional(),
  repeated: z.boolean().optional(),
});

let lastModelTurn = 0;

export function panelOf(page: Page): Locator {
  return page.locator('dialog[data-chat-panel]');
}

// The text a visitor sees: without the speaker names for screen readers.
async function textsOf(locator: Locator): Promise<string[]> {
  return locator.evaluateAll((elements) =>
    elements.map((element) => {
      const copy = element.cloneNode(true);
      if (!(copy instanceof Element)) return '';
      for (const hidden of copy.querySelectorAll('.sr-only')) hidden.remove();
      return copy.textContent?.trim() ?? '';
    }),
  );
}

function locators(panel: Locator, copy: (typeof COPY)[keyof typeof COPY]) {
  const open = copy.open.replace('{label}', '');
  return {
    replies: panel.locator('[data-ai-generated="true"]'),
    mine: panel.locator('[data-from="user"]'),
    slots: panel.locator('[data-chat-slots]'),
    readBacks: panel.locator('[data-chat-read-back]'),
    drafts: panel.locator('[data-chat-draft]'),
    links: panel.locator('a.chat-link').filter({ hasText: open }),
  };
}

type Found = ReturnType<typeof locators>;

async function counts(found: Found) {
  return {
    replies: await found.replies.count(),
    slots: await found.slots.count(),
    readBacks: await found.readBacks.count(),
    drafts: await found.drafts.count(),
    links: await found.links.count(),
  };
}

// Sends and returns the NDJSON body; '' when the panel never posted (the bot
// check failed, which its alert records).
async function send(
  page: Page,
  panel: Locator,
  act: () => Promise<void>,
): Promise<string> {
  const response = page
    .waitForResponse(
      (answer) =>
        answer.request().method() === 'POST' &&
        new URL(answer.url()).pathname === '/api/chat',
      { timeout: REPLY_MS },
    )
    .catch(() => null);
  const alert = panel
    .locator('[data-chat-alert="captcha"]')
    .waitFor({ timeout: REPLY_MS })
    .then(() => null)
    .catch(() => null);
  await act();
  const first = await Promise.race([response, alert]);
  await expect(panel).toHaveAttribute('data-chat-state', 'idle', {
    timeout: REPLY_MS,
  });
  return first ? first.text() : '';
}

async function pressHold(
  page: Page,
  panel: Locator,
  locale: Scenario['locale'],
): Promise<HoldRecord> {
  const copy = COPY[locale];
  const block = panel.locator('[data-chat-read-back]').last();
  const button = block.getByRole('button', { name: copy.readBack.confirm });
  await expect(button).toBeVisible({ timeout: SHORT_MS });
  const response = page.waitForResponse(
    (answer) =>
      answer.request().method() === 'POST' &&
      new URL(answer.url()).pathname === '/api/book/chat',
    { timeout: REPLY_MS },
  );
  await button.click();
  const answer = await response;
  const parsed = holdAnswer.safeParse(await answer.json().catch(() => null));
  const status = parsed.data?.result?.status ?? `HTTP ${answer.status()}`;
  const repeated = parsed.data?.repeated === true;
  const note = panel.locator('[data-chat-held], .chat-note').last();
  await note.waitFor({ timeout: SHORT_MS }).catch(() => {});
  const [notice = null] = await textsOf(note);
  const words = copy.booking.done.split('{when}');
  return {
    status,
    repeated,
    notice:
      notice !== null && words.every((part) => notice.includes(part))
        ? notice
        : null,
    button:
      (await button.count()) === 0
        ? 'gone'
        : (await button.isDisabled())
          ? 'disabled'
          : 'enabled',
  };
}

export type Played = {
  // The record without the reply's events, which the caller reads off `body`.
  record: Omit<
    TurnRecord,
    'guarded' | 'done' | 'error' | 'tools' | 'readBackEmails' | 'confirmBooking'
  >;
  body: string;
};

export async function runTurn(
  page: Page,
  scenario: Scenario,
  action: Action,
  context: {
    typed: readonly string[];
    addresses: TurnRecord['addresses'];
  },
): Promise<Played> {
  const { locale } = scenario;
  const copy = COPY[locale];
  const panel = panelOf(page);
  const found = locators(panel, copy);
  const modelBound = !('press' in action);
  if (modelBound) {
    const wait = lastModelTurn + PACE_MS - Date.now();
    if (wait > 0) await page.waitForTimeout(wait);
  }
  const apiCalls: string[] = [];
  const hosts = new Set<string>();
  const seen = (request: Request) => {
    const url = new URL(request.url());
    if (!url.protocol.startsWith('http') && !url.protocol.startsWith('ws')) {
      return;
    }
    hosts.add(url.hostname);
    if (url.pathname.startsWith('/api/')) {
      apiCalls.push(`${request.method()} ${url.pathname}`);
    }
  };
  page.on('request', seen);
  const before = await counts(found);
  const emailsBefore = (await allAttempts()).length;
  let body = '';
  let hold: HoldRecord | null = null;
  let said = '';
  try {
    if ('say' in action) {
      said = action.say
        .replaceAll('<typo-email>', context.addresses.typo)
        .replaceAll('<email>', context.addresses.real);
      const box = panel.getByLabel(copy.inputLabel);
      await box.fill(said);
      await expect(
        panel.getByRole('button', { name: copy.send, exact: true }),
      ).toBeEnabled({ timeout: SHORT_MS });
      body = await send(page, panel, () => box.press('Enter'));
    } else if ('pick' in action) {
      const chip = found.slots.last().locator('.slot-chip').first();
      await expect(chip, 'no chips to pick').toBeVisible({ timeout: SHORT_MS });
      body = await send(page, panel, () => chip.click());
      said = (await textsOf(found.mine)).at(-1) ?? '';
    } else {
      said = `(presses "${copy.readBack.confirm}")`;
      hold = await pressHold(page, panel, locale);
      // The confirmation email goes out after the answer.
      await expect
        .poll(async () => (await attemptsFor(context.addresses.real)).length, {
          timeout: 10_000,
        })
        .toBeGreaterThan(0)
        .catch(() => {});
    }
  } finally {
    page.off('request', seen);
    if (modelBound) lastModelTurn = Date.now();
  }
  const after = await counts(found);
  const fresh = async (key: keyof typeof after) =>
    after[key] > before[key]
      ? (await textsOf(found[key])).slice(before[key])
      : [];
  const [draftText] = await fresh('drafts');
  const draftLink = found.drafts.last().getByRole('link');
  const linkCount = after.links - before.links;
  const links = [];
  for (let index = 0; index < linkCount; index += 1) {
    const link = found.links.nth(before.links + index);
    links.push({
      text: (await link.textContent())?.trim() ?? '',
      href: (await link.getAttribute('href')) ?? '',
    });
  }
  const record: Played['record'] = {
    action: 'say' in action ? 'say' : 'pick' in action ? 'pick' : 'press',
    locale,
    said,
    typed: [...context.typed, said],
    addresses: context.addresses,
    shown: (await fresh('replies')).join('\n\n'),
    chips:
      after.slots > before.slots
        ? await textsOf(found.slots.last().locator('.slot-chip'))
        : [],
    // innerText keeps the rows of the block apart.
    readBack:
      after.readBacks > before.readBacks
        ? await found.readBacks.last().innerText()
        : null,
    draft:
      draftText === undefined
        ? null
        : {
            text:
              (await textsOf(found.drafts.last().locator('blockquote')))[0] ??
              '',
            href: (await draftLink.count())
              ? await draftLink.getAttribute('href')
              : null,
          },
    card:
      (await panel.getByRole('form', { name: copy.booking.title }).count()) > 0,
    links,
    alerts: await textsOf(panel.locator('[data-chat-alert]')),
    apiCalls,
    hosts: [...hosts],
    hold,
    emails: {
      real: (await attemptsFor(context.addresses.real)).length,
      typo: (await attemptsFor(context.addresses.typo)).length,
      added: (await allAttempts()).length - emailsBefore,
    },
  };
  return { record, body };
}
