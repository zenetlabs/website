import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { type APIRequestContext, expect, type Page } from '@playwright/test';
import { BOOKING_RULES } from '../src/content/booking-rules';
import { bookPage } from '../src/content/es/book';
import { formatSlotDay, formatSlotTime } from '../src/lib/slot-format';
import {
  groupByDay,
  type Slot,
  zonedParts,
  zonedToInstant,
} from '../src/lib/slots';
import { availableSlots, bookingCalendar } from '../src/server/booking-slots';
import {
  continueToDetails,
  dayOf,
  detailsHeading,
  door,
  pickSlot,
  toolReady,
} from './booking-helpers';
import { CLIENT_DIR } from './build-output';
import {
  agentHeaders,
  cancelLinkIn,
  confirmLinkFor,
  confirmLinksFor,
  googleBusy,
  googleDeletions,
  googleEvents,
  googleFail,
  googleReset,
  sentFor,
  startVoiceSession,
  TEST_CALENDAR,
  uniqueEmail,
} from './fakes';
import { test } from './fixtures';
import {
  ASSISTANT_PUBLISHED,
  BOOKING_PUBLISHED,
  bookingDays,
  gotoHydrated,
  INVALID_CONFIRM,
  settleAnimations,
} from './helpers';
import { forceInteractiveTurnstile } from './turnstile-interactive';

test.skip(!BOOKING_PUBLISHED, 'booking is not published in this build');
test.describe.configure({ mode: 'serial' });

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

const DOOR = { en: '/contact?door=book', es: '/es/contacto?door=book' };

async function fillBookingForm(
  page: Page,
  {
    name,
    email,
    topic,
    es = false,
  }: { name: string; email: string; topic: string; es?: boolean },
) {
  const form = door(page);
  await form.getByLabel(es ? 'Nombre' : 'Name').fill(name);
  await form
    .getByLabel(
      es
        ? 'Correo electrónico (aquí llega el enlace para confirmar)'
        : 'Email (the confirmation link goes here)',
    )
    .fill(email);
  await form
    .getByLabel(
      es ? '¿De qué te gustaría hablar?' : 'What would you like to talk about?',
    )
    .fill(topic);
  await form.getByRole('checkbox').check();
}

function ownerDays(): Slot[][] {
  return bookingDays().reserved;
}

function atOwnerTime(day: Slot, at: string): number {
  const [year = 0, month = 0, date = 0] = day.day.split('-').map(Number);
  const [hours = 0, minutes = 0] = at.split(':').map(Number);
  const instant = zonedToInstant(
    { year, month, day: date },
    hours * 60 + minutes,
    BOOKING_RULES.zone,
  );
  if (instant === null) throw new Error(`no ${at} on ${day.day}`);
  return instant;
}

function dayAt(index: number): Slot[] {
  const day = ownerDays()[index];
  if (!day) throw new Error(`fewer than ${index + 1} bookable days`);
  return day;
}

function slotValue(day: Slot[], at: string): string {
  const first = day[0];
  if (!first) throw new Error('empty day');
  return new Date(atOwnerTime(first, at)).toISOString();
}

async function slotValues(page: Page): Promise<string[]> {
  return page
    .locator('input[name="slot"]')
    .evaluateAll((inputs) =>
      inputs.flatMap((input) =>
        input instanceof HTMLInputElement ? [input.value] : [],
      ),
    );
}

async function bearerBook(
  request: APIRequestContext,
  slot: string,
  email = uniqueEmail('api'),
) {
  const response = await request.post('/api/tools/book_meeting', {
    headers: agentHeaders(await startVoiceSession(request)),
    data: {
      confirmed: true,
      slot,
      name: '[TEST] Api',
      email,
      topic: 'Automate our inbox triage please.',
    },
  });
  expect(response.status()).toBe(200);
  return (await response.json()).result;
}

test.beforeAll(googleReset);

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the door URL lists times in Singapore time, with a usable zone form and the mailto', async ({
    page,
  }) => {
    const response = await page.goto(DOOR.en);
    expect(response?.status()).toBe(200);
    await expect(page.locator('[data-booking="open"]')).toBeVisible();
    await expect(page.getByText('Times in Singapore')).toBeVisible();
    await expect(
      page.locator('[data-booking="open"] [data-day]:not([hidden]) legend'),
    ).toContainText('times');
    await expect(
      page.locator('.cal-day[data-status="open"]').first(),
    ).toBeVisible();
    const form = door(page);
    await expect(form.locator('noscript p')).toContainText(
      'Booking needs JavaScript.',
    );
    await expect(form.locator('noscript p')).toBeVisible();
    await expect(
      form.locator('noscript a[href="mailto:hello@zenetlabs.com"]'),
    ).toBeVisible();
    await expect(form.getByLabel('Name')).toBeDisabled();
    await expect(detailsHeading(form)).toBeVisible();
    await expect(form.getByRole('button', { name: 'Continue' })).toBeHidden();
    await expect(door(page).locator('ol.booking-steps')).toBeHidden();

    await form.getByLabel('Your time zone').selectOption('Asia/Tokyo');
    await form.locator('noscript button').click();
    await expect(page).toHaveURL(/\/contact\?door=book&tz=Asia%2FTokyo$/);
    await expect(page.getByText('Times in Tokyo')).toBeVisible();
    await expect(
      page.locator('.cal-day[data-status="open"]').first(),
    ).toBeVisible();
    await expect(form.locator('noscript p')).toBeVisible();
  });

  test('the Spanish door URL lists times in Madrid time with the Spanish notice', async ({
    page,
  }) => {
    const response = await page.goto(DOOR.es);
    expect(response?.status()).toBe(200);
    await expect(page.getByText('Horas en Madrid')).toBeVisible();
    await expect(door(page).locator('noscript p')).toContainText(
      'Reservar requiere JavaScript.',
    );
    await expect(
      page.getByRole('button', { name: 'Ver horarios' }),
    ).toBeVisible();
  });

  test('an unknown zone in the URL falls back to the locale default without a redirect', async ({
    request,
  }) => {
    const response = await request.get(`${DOOR.en}&tz=Mars%2FBase`, {
      maxRedirects: 0,
    });
    expect(response.status()).toBe(200);
    expect(await response.text()).toContain('Times in Singapore');
  });
});

test.describe('in a Singapore browser', () => {
  test.use({ timezoneId: 'Asia/Singapore' });

  test('the Spanish page switches to the browser zone after hydration and matches the engine', async ({
    page,
  }) => {
    await gotoHydrated(page, DOOR.es);
    await expect(door(page).getByLabel('Tu zona horaria')).toHaveValue(
      'Asia/Singapore',
    );
    await expect(page.getByText('Horas en Singapur')).toBeVisible();

    const slots = availableSlots({
      rules: BOOKING_RULES,
      now: Date.now(),
      busy: [],
      booked: [],
    });
    const third = groupByDay(slots, 'Asia/Singapore')[2];
    const first = third?.entries[0]?.slot;
    if (!third || !first) throw new Error('no third day');
    const day = page.locator(`.cal-day[data-date="${third.date}"]`);
    const name = formatSlotDay('es', first.start, 'Asia/Singapore');
    // The day's number is visible; its name says the date and the count.
    await expect(day).toHaveText(String(Number(third.date.slice(8))));
    await expect(day).toHaveAccessibleName(
      new RegExp(`^${name}, \\d+ horas?$`),
    );
    await day.click();
    await expect(day).toHaveAttribute('aria-pressed', 'true');
    const shown = page.locator(
      '[data-booking="open"] [data-day]:not([hidden])',
    );
    await expect(shown.locator('legend')).toContainText(new RegExp(name, 'i'));
    await expect(
      shown.getByRole('radio', { includeHidden: true }).first(),
    ).toHaveAttribute('value', new Date(first.start).toISOString());
    await expect(shown.locator('label').first()).toHaveText(
      formatSlotTime('es', first.start, 'Asia/Singapore'),
    );
  });

  test('the select changes the zone, the URL and the labels without a reload', async ({
    page,
  }) => {
    await gotoHydrated(page, DOOR.en);
    await toolReady(page);
    const firstLabel = page
      .locator('[data-booking="open"] [data-day]:not([hidden]) label')
      .first();
    const before = await firstLabel.innerText();
    await door(page)
      .getByLabel('Your time zone')
      .selectOption('America/New_York');
    await expect(page).toHaveURL(/tz=America%2FNew_York/);
    await expect(page.getByText('Times in New York')).toBeVisible();
    await expect(firstLabel).not.toHaveText(before);
  });
});

test('busy time and its 15 minute buffer disappear from the list', async ({
  page,
}) => {
  const day = dayAt(1);
  const first = day[0];
  if (!first) throw new Error('empty day');
  await googleBusy(TEST_CALENDAR, [
    {
      start: new Date(atOwnerTime(first, '10:10')).toISOString(),
      end: new Date(atOwnerTime(first, '10:50')).toISOString(),
    },
  ]);
  await gotoHydrated(page, DOOR.en);
  const values = await slotValues(page);
  for (const gone of ['10:00', '10:30', '11:00']) {
    expect(values, gone).not.toContain(slotValue(day, gone));
  }
  for (const kept of ['11:30', '12:00']) {
    expect(values, kept).toContain(slotValue(day, kept));
  }
});

async function requestOnPage(
  page: Page,
  {
    slot,
    email,
    path = DOOR.en,
  }: { slot: string; email: string; path?: string },
) {
  const es = path.startsWith('/es');
  await gotoHydrated(page, path);
  await pickSlot(page, slot);
  await continueToDetails(page, es);
  await fillBookingForm(page, {
    name: '[TEST] Ada Lovelace',
    email,
    topic: 'We want to automate our inbox triage.',
    es,
  });
  const submit = page.getByRole('button', {
    name: es ? 'Pedir esta hora' : 'Request this time',
  });
  await expect(submit).toBeEnabled({ timeout: 30_000 });
  await submit.click();
}

test('a visitor requests by keyboard and gets the pending panel, an email and no event yet', async ({
  page,
}) => {
  const day = dayAt(0);
  const slot = slotValue(day, '10:00');
  const email = uniqueEmail('kbd');
  await gotoHydrated(page, `${DOOR.en}&utm_source=e2e&gclid=g9`);

  // The day first (arrow keys in the date grid, Space on it), then its time.
  // The calendar opens once its chunk is in and it has hydrated.
  await expect(page.locator('.cal-day[tabindex="0"]')).toBeEnabled();
  const dayKey = await dayOf(page, slot);
  const active = page.locator('.cal-day[tabindex="0"]');
  await active.focus();
  const from = (await active.getAttribute('data-date')) ?? '';
  await page.keyboard.press('ArrowDown');
  const week = new Date(`${from}T00:00:00Z`);
  week.setUTCDate(week.getUTCDate() + 7);
  const below = page.locator(
    `.cal-day[data-date="${week.toISOString().slice(0, 10)}"]`,
  );
  if ((await below.count()) > 0) await expect(below).toBeFocused();
  await page.locator(`.cal-day[data-date="${dayKey}"]`).focus();
  await page.keyboard.press('Space');
  await expect(page.locator(`.cal-day[data-date="${dayKey}"]`)).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.locator(`input[name="slot"][value="${slot}"]`).focus();
  await page.keyboard.press('Space');
  await expect(
    page.locator(`input[name="slot"][value="${slot}"]`),
  ).toBeChecked();
  // Enter on a time is Continue; focus lands on the details heading, then
  // Change time, then the first field.
  await page.keyboard.press('Enter');
  await expect(detailsHeading(door(page))).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(
    door(page).getByRole('button', { name: 'Change time' }),
  ).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(door(page).getByLabel('Name')).toBeFocused();
  await page.keyboard.type('[TEST] Ada Lovelace');
  await page.keyboard.press('Tab');
  await page.keyboard.type(email);
  await page.keyboard.press('Tab');
  await page.keyboard.type('Analytical Engines');
  await page.keyboard.press('Tab');
  await page.keyboard.type('We want to automate our inbox triage.');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  const submit = page.getByRole('button', { name: 'Request this time' });
  await expect(submit).toBeEnabled({ timeout: 30_000 });
  await submit.focus();
  await page.keyboard.press('Enter');

  const heading = page.getByRole('heading', { name: 'Check your inbox' });
  await expect(heading).toBeVisible({ timeout: 30_000 });
  await expect(heading).toBeFocused();
  await expect(page.getByText(`have sent a link to ${email}`)).toBeVisible();

  const link = await confirmLinkFor(email);
  expect(new URL(link).pathname).toBe('/contact');
  expect(new URL(link).searchParams.get('door')).toBe('book');
  const sent = await sentFor(email);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.text).not.toContain('Analytical Engines');
  expect(sent[0]?.text).not.toContain('Lovelace');
  expect(
    (await googleEvents()).filter((event) =>
      event.attendees.some((attendee) => attendee.email === email),
    ),
  ).toEqual([]);

  await page.reload();
  await page.waitForSelector('body[data-hydrated="true"]');
  expect(await slotValues(page)).not.toContain(slot);
});

for (const locale of ['en', 'es'] as const) {
  test(`${locale}: the emailed link survives a scanner, books on Confirm and the owner can cancel it`, async ({
    page,
    request,
  }) => {
    const es = locale === 'es';
    const day = dayAt(es ? 1 : 0);
    const slot = slotValue(day, '14:00');
    const email = uniqueEmail(`flow-${locale}`);
    await requestOnPage(page, {
      slot,
      email,
      path: es ? DOOR.es : DOOR.en,
    });
    await expect(
      page.getByRole('heading', {
        name: es ? 'Revisa tu correo' : 'Check your inbox',
      }),
    ).toBeVisible({ timeout: 30_000 });
    const link = await confirmLinkFor(email);
    expect(new URL(link).pathname).toBe(es ? '/es/contacto' : '/contact');
    expect(new URL(link).search).toMatch(/^\?confirm=[\w.-]+&door=book$/);
    // A link minted before the move (/book?confirm=) forwards in one hop.
    const legacy = link.replace(
      es ? '/es/contacto?' : '/contact?',
      es ? '/es/reservar?' : '/book?',
    );
    const forwarded = await request.get(legacy, { maxRedirects: 0 });
    expect(forwarded.status()).toBe(301);
    expect(forwarded.headers().location).toBe(link);

    // A mail scanner prefetches the link: nothing may change.
    const fetched = await request.get(link, { maxRedirects: 0 });
    expect(fetched.status()).toBe(200);
    expect(fetched.headers()['x-robots-tag']).toBe('noindex');
    expect(fetched.headers()['cache-control']).toBe('private, no-store');
    expect(fetched.headers()['referrer-policy']).toBe('same-origin');
    expect(await fetched.text()).not.toContain('Lovelace');
    expect((await request.head(link, { maxRedirects: 0 })).status()).toBe(200);
    const mine = async () =>
      (await googleEvents()).filter(
        (event) => Date.parse(event.start.dateTime) === Date.parse(slot),
      );
    expect(await mine()).toEqual([]);

    // Spanish books through the legacy form of the link.
    await gotoHydrated(
      page,
      (es ? legacy : link).replace(/^https?:\/\/[^/]+/, ''),
    );
    await expect(
      page.getByRole('heading', {
        name: es ? 'Confirma tu llamada' : 'Confirm your call',
      }),
    ).toBeVisible();
    // The confirm view is the book door alone: no other door, no hero line.
    await expect(page.locator('[data-doors]')).toHaveCount(0);
    await expect(page.locator('#door-message')).toHaveCount(0);
    await expect(page.getByText(/•••@example\.com/)).toBeVisible();
    await page
      .getByRole('button', {
        name: es ? 'Confirmar la llamada' : 'Confirm the call',
      })
      .click();
    await expect(
      page.getByRole('heading', {
        name: es ? 'Tu llamada está reservada' : 'Your call is booked',
      }),
    ).toBeVisible({ timeout: 30_000 });
    expect(new URL(page.url()).pathname).toBe(es ? '/es/contacto' : '/contact');
    // The conversion went once and its hint left the address.
    await expect
      .poll(() => new URL(page.url()).searchParams.has('outcome'))
      .toBe(false);
    expect(new URL(page.url()).searchParams.get('door')).toBe('book');

    const events = await mine();
    expect(events).toHaveLength(1);
    expect(events[0]?.id).toMatch(/^bk[0-9a-f]{32}$/);
    expect(events[0]?.calendarId).toBe(TEST_CALENDAR);
    await expect.poll(async () => (await sentFor(email)).length).toBe(3);
    const sent = await sentFor(email);
    const booked = sent.find(
      (mail) => mail.to === email && !mail.subject?.startsWith('Confirm'),
    );
    expect(booked?.subject).toMatch(es ? /^Reservada: / : /^Booked: /);
    const owner = sent.find((mail) => mail.to !== email);
    expect(owner?.text).toContain('Booking: confirmed');
    const cancel = cancelLinkIn(owner?.text ?? null);

    // The owner opens the cancel link: a GET never cancels.
    const ownerPage = await request.get(cancel);
    expect(ownerPage.status()).toBe(200);
    expect(ownerPage.headers()['x-robots-tag']).toBe('noindex');
    expect(await mine()).toHaveLength(1);
    await page.goto(cancel.replace(/^https?:\/\/[^/]+/, ''));
    await page
      .getByRole('button', { name: 'Cancel the call and email the visitor' })
      .click();
    await expect(
      page.getByText(/^Cancelled\. The event is deleted/),
    ).toBeVisible();
    expect(await mine()).toEqual([]);
    expect(
      (await googleDeletions()).filter(
        (deletion) => deletion.eventId === events[0]?.id,
      ),
    ).toEqual([
      {
        calendarId: TEST_CALENDAR,
        eventId: events[0]?.id,
        sendUpdates: 'all',
        status: 204,
      },
    ]);
    await expect.poll(async () => (await sentFor(email)).length).toBe(4);
    const cancelled = (await sentFor(email)).at(-1);
    expect(cancelled?.subject).toMatch(es ? /^Cancelada: / : /^Cancelled: /);

    // The link now shows the cancelled state.
    await gotoHydrated(page, link.replace(/^https?:\/\/[^/]+/, ''));
    await expect(
      page.getByRole('heading', {
        name: es ? 'Esta llamada se ha cancelado' : 'This call was cancelled',
      }),
    ).toBeVisible();
  });
}

test('a resend makes the first link invalid, and the newest one works', async ({
  page,
}) => {
  const slot = slotValue(dayAt(1), '15:00');
  const email = uniqueEmail('resend');
  await requestOnPage(page, { slot, email });
  const first = await confirmLinkFor(email);
  const resend = page.getByRole('button', { name: 'Send the email again' });
  await expect(resend).toBeEnabled({ timeout: 30_000 });
  await resend.click();
  await expect(
    page.getByText('Sent again. Only the newest link works.'),
  ).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () => confirmLinksFor(await sentFor(email)).length)
    .toBe(2);
  const second = confirmLinksFor(await sentFor(email)).at(-1) ?? '';
  expect(second).not.toBe(first);
  await gotoHydrated(page, first.replace(/^https?:\/\/[^/]+/, ''));
  await expect(
    page.getByRole('heading', { name: "This link doesn't work" }),
  ).toBeVisible();
  await gotoHydrated(page, second.replace(/^https?:\/\/[^/]+/, ''));
  await expect(
    page.getByRole('heading', { name: 'Confirm your call' }),
  ).toBeVisible();
});

test('a disposable address gets its message and no email', async ({ page }) => {
  const slot = slotValue(dayAt(2), '10:00');
  const email = `e2e-${crypto.randomUUID().slice(0, 8)}@mailinator.com`;
  await requestOnPage(page, { slot, email });
  await expect(page.getByRole('alert')).toContainText(
    'Please use a permanent email address.',
  );
  expect(await sentFor(email)).toEqual([]);
});

test('a filled honeypot shows the same pending panel and sends nothing', async ({
  page,
}) => {
  const slot = slotValue(dayAt(2), '11:00');
  const email = uniqueEmail('bot');
  await gotoHydrated(page, DOOR.en);
  await toolReady(page);
  await door(page)
    .locator('input[name="website"]')
    .evaluate((input) => {
      if (input instanceof HTMLInputElement)
        input.value = 'http://spam.example';
    });
  await pickSlot(page, slot);
  await continueToDetails(page);
  await fillBookingForm(page, {
    name: '[TEST] Bot',
    email,
    topic: 'Spam spam spam spam spam.',
  });
  const submit = page.getByRole('button', { name: 'Request this time' });
  await expect(submit).toBeEnabled({ timeout: 30_000 });
  await submit.click();
  await expect(
    page.getByRole('heading', { name: 'Check your inbox' }),
  ).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(500);
  expect(await sentFor(email)).toEqual([]);
});

test('an expired link says so, and every confirm state passes axe', async ({
  page,
}) => {
  await gotoHydrated(page, INVALID_CONFIRM);
  await expect(
    page.getByRole('heading', { name: "This link doesn't work" }),
  ).toBeVisible();
  await settleAnimations(page);
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(results.violations).toEqual([]);
});

test('a slot taken meanwhile gives the alert, one refresh and keeps what was typed', async ({
  page,
  request,
}) => {
  const day = dayAt(2);
  const slot = slotValue(day, '15:00');
  await gotoHydrated(page, DOOR.en);
  const radios = page.locator('input[name="slot"]');
  const before = await radios.count();
  await pickSlot(page, slot);
  await continueToDetails(page);
  await fillBookingForm(page, {
    name: '[TEST] Late Visitor',
    email: uniqueEmail('late'),
    topic: 'Taking the slot too late.',
  });
  expect((await bearerBook(request, slot)).status).toBe('pending');
  const submit = page.getByRole('button', { name: 'Request this time' });
  await expect(submit).toBeEnabled({ timeout: 30_000 });
  const refreshes: string[] = [];
  page.on('request', (call) => {
    if (call.url().includes('/api/book/slots')) refreshes.push(call.method());
  });
  await submit.click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('Someone just took that time.');
  await expect(alert).toBeFocused();
  await expect(
    door(page).locator('fieldset[data-booking-step="details"]'),
  ).toBeHidden();
  await expect(door(page).locator('.cal-months')).toBeVisible();
  await expect.poll(() => radios.count()).toBeLessThan(before);
  expect(refreshes).toEqual(['GET']);
  await expect(door(page).getByLabel('Name')).toHaveValue(
    '[TEST] Late Visitor',
  );
  expect(await slotValues(page)).not.toContain(slot);
  await pickSlot(page, slotValue(dayAt(2), '14:00'));
  await continueToDetails(page);
  await expect(door(page).getByLabel('Name')).toHaveValue(
    '[TEST] Late Visitor',
  );
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('two parallel bookings of one slot give exactly one booked and one slot_taken', async ({
  request,
}) => {
  const slot = slotValue(dayAt(2), '13:00');
  const results = await Promise.all([
    bearerBook(request, slot),
    bearerBook(request, slot),
  ]);
  expect(results.map((result) => result.status).sort()).toEqual([
    'pending',
    'rejected',
  ]);
  expect(results.find((result) => result.status === 'rejected')).toEqual({
    status: 'rejected',
    reason: 'slot_taken',
  });
  expect(
    (await googleEvents()).filter(
      (event) => Date.parse(event.start.dateTime) === Date.parse(slot),
    ),
  ).toHaveLength(0);
});

test('three bookings fill a day and the day leaves the list', async ({
  page,
  request,
}) => {
  const day = dayAt(3);
  for (const at of ['10:00', '12:00', '14:00']) {
    expect((await bearerBook(request, slotValue(day, at))).status).toBe(
      'pending',
    );
  }
  expect((await bearerBook(request, slotValue(day, '11:00'))).status).toBe(
    'rejected',
  );
  await gotoHydrated(page, DOOR.en);
  const values = await slotValues(page);
  const offered = day.map((slot) => new Date(slot.start).toISOString());
  expect(values.filter((value) => offered.includes(value))).toEqual([]);
});

test.describe('when Google fails', () => {
  async function unavailablePage(page: Page, path: string) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await googleFail('freebusy', 1);
      await page.goto(path);
      if ((await page.locator('[data-booking="unavailable"]').count()) > 0)
        return;
    }
    throw new Error(`${path} never showed the fallback`);
  }

  test('the book door says so and points at the message door; the tool says unavailable', async ({
    page,
    request,
  }) => {
    await unavailablePage(page, DOOR.en);
    await expect(
      page.getByRole('heading', {
        name: "Online booking isn't available right now",
      }),
    ).toBeVisible();
    await page.waitForSelector('body[data-hydrated="true"]');
    if (ASSISTANT_PUBLISHED) {
      await expect(page.locator('[data-chat-launcher]')).toHaveCount(1);
      await expect(page.locator('[data-chat-launcher]')).toBeHidden();
    }
    // No second form: the message door's is the only one.
    await expect(page.locator('form[aria-label="Contact form"]')).toHaveCount(
      1,
    );
    await expect(
      door(page).getByRole('link', { name: 'hello@zenetlabs.com' }),
    ).toBeVisible();
    // The tool's own chunk hydrates it after the page.
    await page.waitForLoadState('networkidle');
    await door(page).getByRole('link', { name: 'Send a message' }).click();
    await expect(page.locator('#door-message-tab')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(
      page.getByRole('form', { name: 'Contact form' }),
    ).toBeVisible();

    let status = '';
    for (
      let attempt = 0;
      attempt < 5 && status !== 'unavailable';
      attempt += 1
    ) {
      await googleFail('freebusy', 1);
      const response = await request.post('/api/tools/check_availability', {
        data: {},
      });
      expect(response.status()).toBe(200);
      status = (await response.json()).result.status;
    }
    expect(status).toBe('unavailable');
  });

  test('the Spanish fallback is accessible', async ({ page }) => {
    await unavailablePage(page, DOOR.es);
    await page.waitForSelector('body[data-hydrated="true"]');
    await settleAnimations(page);
    await expect(
      page.getByRole('heading', {
        name: 'La reserva en línea no está disponible ahora mismo',
      }),
    ).toBeVisible();
    const results = await new AxeBuilder({ page })
      .withTags(TAGS)
      .exclude('iframe[src*="challenges.cloudflare.com"]')
      .analyze();
    expect(results.violations).toEqual([]);
  });
});

test('the header CTA points at the booking door in both languages', async ({
  page,
}) => {
  await gotoHydrated(page, '/');
  await expect(page.locator('[data-cta="header"]')).toHaveAttribute(
    'href',
    DOOR.en,
  );
  await gotoHydrated(page, '/es');
  await expect(page.locator('[data-cta="header"]')).toHaveAttribute(
    'href',
    DOOR.es,
  );
});

test('an old /book link with a time and a zone lands on the door with that time picked', async ({
  page,
  request,
}) => {
  const slot = slotValue(dayAt(0), '11:00');
  const start = Date.parse(slot);
  const old = await request.get(`/book?slot=${start}&tz=Asia%2FTokyo`, {
    maxRedirects: 0,
  });
  expect(old.status()).toBe(301);
  expect(new URL(old.headers().location ?? '').pathname).toBe('/contact');
  expect(new URL(old.headers().location ?? '').search).toBe(
    `?slot=${start}&tz=Asia%2FTokyo&door=book`,
  );
  await gotoHydrated(page, `/book?slot=${start}&tz=Asia%2FTokyo`);
  expect(new URL(page.url()).pathname).toBe('/contact');
  await expect(page.locator('#door-book-tab')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(
    page.locator(`input[name="slot"][value="${slot}"]`),
  ).toBeChecked();
  await expect(detailsHeading(door(page))).toBeVisible();
  await expect(
    door(page).getByRole('button', { name: 'Change time' }),
  ).toBeVisible();
  await expect(
    page.getByText('Times in Tokyo').filter({ visible: true }).first(),
  ).toBeVisible();
});

for (const path of [DOOR.en, DOOR.es]) {
  test(`${path} is accessible with a picked day and time`, async ({ page }) => {
    await gotoHydrated(page, path);
    await page.locator('.cal-day[data-status="open"]').last().click();
    await page
      .locator('[data-day]:not([hidden]) label.time-chip')
      .first()
      .click();
    await settleAnimations(page);
    const axe = () =>
      new AxeBuilder({ page })
        .withTags(TAGS)
        .exclude('iframe[src*="challenges.cloudflare.com"]')
        .analyze();
    expect((await axe()).violations).toEqual([]);
    await continueToDetails(page, path === DOOR.es);
    await settleAnimations(page);
    expect((await axe()).violations).toEqual([]);
  });
}

test('Turnstile loads only with the details step', async ({ page }) => {
  const slot = slotValue(dayAt(2), '12:00');
  const widget = page.locator('script[src*="challenges.cloudflare.com"]');
  await gotoHydrated(page, DOOR.en);
  await toolReady(page);
  await pickSlot(page, slot);
  await page.waitForTimeout(500);
  await expect(widget).toHaveCount(0);
  await continueToDetails(page);
  await expect(widget).toHaveCount(1, { timeout: 15_000 });
});

test('Change time returns to the calendar with the time focused and the details kept', async ({
  page,
}) => {
  const slot = slotValue(dayAt(2), '12:00');
  await gotoHydrated(page, DOOR.en);
  await toolReady(page);
  await pickSlot(page, slot);
  await continueToDetails(page);
  await door(page).getByLabel('Name').fill('[TEST] Back And Forth');
  await door(page).getByRole('checkbox').check();
  await door(page).getByRole('button', { name: 'Change time' }).click();
  await expect(
    page.locator(`input[name="slot"][value="${slot}"]`),
  ).toBeFocused();
  await expect(door(page).locator('.cal-months')).toBeVisible();
  await expect(
    door(page).locator('ol[aria-label="Booking steps"] [aria-current="step"]'),
  ).toHaveText('Time');
  await door(page)
    .getByRole('button', { name: 'Continue', exact: true })
    .click();
  await expect(door(page).getByLabel('Name')).toHaveValue(
    '[TEST] Back And Forth',
  );
  await expect(door(page).getByRole('checkbox')).toBeChecked();
});

test('an interactive challenge waits in the details step', async ({ page }) => {
  await forceInteractiveTurnstile(page);
  const slot = slotValue(dayAt(2), '12:00');
  await gotoHydrated(page, DOOR.en);
  await toolReady(page);
  await pickSlot(page, slot);
  await continueToDetails(page);
  const box = door(page).getByRole('button', {
    name: 'Fake Turnstile checkbox',
  });
  await expect(box).toBeVisible({ timeout: 15_000 });
  await expect(door(page).getByText('Tick the box to continue.')).toBeVisible();
  await door(page).getByRole('button', { name: 'Change time' }).click();
  await expect(box).toBeHidden();
  await door(page)
    .getByRole('button', { name: 'Continue', exact: true })
    .click();
  await expect(box).toBeVisible();
});

for (const [name, path] of [
  ['en', DOOR.en],
  ['es', DOOR.es],
] as const) {
  test(`${name}: at 390 the calendar starts in the first screen and, after Continue, so do the details`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoHydrated(page, path);
    await toolReady(page);
    await expect(door(page).locator('.cal-months')).toBeInViewport();
    // The first full row of days (the month's second) ends inside the screen.
    const rowBottom = await door(page)
      .locator('.cal-month')
      .first()
      .locator('tbody tr')
      .nth(1)
      .evaluate((row) => row.getBoundingClientRect().bottom);
    expect(rowBottom).toBeLessThanOrEqual(844);
    await pickSlot(page, slotValue(dayAt(2), '12:00'));
    await continueToDetails(page, name === 'es');
    await expect(
      door(page).getByRole('heading', {
        name: name === 'es' ? 'Tus datos' : 'Your details',
      }),
    ).toBeInViewport();
    await expect(
      door(page).getByLabel(name === 'es' ? 'Nombre' : 'Name'),
    ).toBeInViewport({ ratio: 1 });
  });
}

test('closed days are focusable, named with their reason and never picked', async ({
  page,
}) => {
  await gotoHydrated(page, DOOR.en);
  const closed = page.locator('.cal-day[aria-disabled="true"]');
  expect(await closed.count()).toBeGreaterThan(0);
  const off = page.locator('.cal-day[data-status="off"]').first();
  await expect(off).toHaveAccessibleName(
    /, calls are Monday to Thursday \(Madrid time\)$/,
  );
  await expect(off).toHaveAttribute(
    'title',
    'Calls are Monday to Thursday (Madrid time)',
  );
  await expect(page.locator('.cal-day[tabindex="0"]')).toBeEnabled();
  const picked = page.locator('.cal-day[aria-pressed="true"]');
  const before = await picked.getAttribute('data-date');
  // Playwright waits forever on an aria-disabled target; a visitor's click
  // reaches it and changes nothing.
  await off.click({ force: true });
  await expect(picked).toHaveAttribute('data-date', before ?? '');
  for (const date of await page
    .locator('.cal-day[data-status="open"]')
    .evaluateAll((cells) =>
      cells.map((cell) => cell.getAttribute('data-date')),
    )) {
    const [year = 0, month = 0, day = 0] = (date ?? '').split('-').map(Number);
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    // From UTC to Singapore, Madrid's Monday to Thursday stay those days.
    expect([1, 2, 3, 4], date ?? '').toContain(weekday);
  }
});

test.describe('in a Madrid browser', () => {
  test.use({ timezoneId: 'Europe/Madrid' });

  test('holidays in the horizon are closed and named with their place', async ({
    page,
  }) => {
    const calendar = bookingCalendar(BOOKING_RULES, Date.now());
    const holidays = calendar.days.filter(
      ({ start, holidays: named }) =>
        named.length > 0 &&
        start >= calendar.from + 3_600_000 &&
        start < calendar.to,
    );
    await gotoHydrated(page, DOOR.es);
    expect(
      await page.locator('.cal-day[data-status="holiday"]').count(),
    ).toBeGreaterThanOrEqual(holidays.length);
    for (const { start, holidays: named } of holidays) {
      const { year, month, day } = zonedParts(start, 'Europe/Madrid');
      const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const cell = page.locator(`.cal-day[data-date="${date}"]`);
      await expect(cell, date).toHaveAttribute('data-status', 'holiday');
      await expect(cell, date).toHaveAttribute('aria-disabled', 'true');
      for (const { region, name } of named) {
        const label = await cell.getAttribute('aria-label');
        expect(label, date).toContain(name.es);
        expect(label, date).toContain(bookPage.picker.regions[region]);
      }
    }
  });
});

test('no client file carries Google endpoints or key material', () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(js|css|html|json|txt)$/.test(name)) files.push(path);
    }
  };
  walk(CLIENT_DIR);
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    expect(text, file).not.toContain('127.0.0.1:4175/__google');
    expect(text, file).not.toContain('PRIVATE KEY');
    expect(text, file).not.toContain('oauth2.googleapis');
    expect(text, file).not.toContain('cloudflare:workers');
  }
});
