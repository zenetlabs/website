import { expect } from '@playwright/test';
import { home as enHome } from '../src/content/en/home';
import { home as esHome } from '../src/content/es/home';
import {
  verifactuDates,
  verifactuDeadlineNote,
} from '../src/content/es/verifactu';
import { formatPrice, formatPriceSummary, priceParts } from '../src/lib/money';
import { faqPairs, jsonLdBlocks } from '../test/json-ld';
import { SERVICES } from '../test/page-content';
import { detailsHeading, door } from './booking-helpers';
import {
  agentHeaders,
  confirmLinkFor,
  googleEvents,
  releaseBooking,
  startVoiceSession,
  uniqueEmail,
} from './fakes';
import { test } from './fixtures';
import {
  BOOK_PAIR,
  BOOKING_PUBLISHED,
  CASE_PAIR,
  CASES_HUB,
  CONTACT_PAIR,
  HOLDED_PAGES,
  LOCALES,
  lateSlot,
  normalise,
  PAIRS,
  SERVICE_PAIRS,
  SERVICES_HUB,
  VERIFACTU_PAGE,
} from './helpers';

test.use({ javaScriptEnabled: false });

const QUESTION = {
  en: 'Can you read our supplier PDFs?',
  es: '¿Podéis leer los PDF de proveedores?',
} as const;
const CASE_CLOSES = LOCALES.flatMap((locale) => [
  { locale, path: CASES_HUB[locale] },
  { locale, path: CASE_PAIR[locale] },
]);
const HOMES = LOCALES.map((locale) => ({ locale, path: PAIRS[0][locale] }));
const PRICING = LOCALES.map((locale) => ({ locale, path: PAIRS[1][locale] }));

const HOME_COPY = { en: enHome, es: esHome } as const;

const TAX_NOTE = { en: 'exclude GST', es: 'no incluyen el IVA' } as const;

const SERVICE_PAGES = LOCALES.map((locale) => ({
  locale,
  path: SERVICE_PAIRS.automation[locale],
  service: SERVICE_PAIRS.automation.service,
}));

for (const { path } of [...HOMES, ...PRICING, ...SERVICE_PAGES]) {
  test(`${path} renders without JavaScript`, async ({ page }) => {
    await page.goto(path);
    await expect(page.locator('body[data-hydrated]')).toHaveCount(0);
    await expect(page.locator('h1')).toHaveCount(1);
  });
}

for (const { path } of HOMES) {
  test(`${path} shows the switchboard's final frame without JavaScript`, async ({
    page,
  }) => {
    await page.goto(path);
    const style = await page.evaluate(() => {
      const read = (selector: string) => {
        const element = document.querySelector(selector);
        if (!element) return null;
        const css = getComputedStyle(element);
        return {
          opacity: css.opacity,
          visibility: css.visibility,
          display: css.display,
        };
      };
      return {
        // Keyframes only: a link's colour can still be in transition at first paint.
        animations: document
          .getAnimations()
          .filter((animation) => animation instanceof CSSAnimation).length,
        desk: read('[data-desk]'),
        node: read('.sb-node[data-tile="gmail"]'),
        caption: read('.sb-job'),
        button: read('.sb-button'),
      };
    });
    expect(style.animations).toBe(0);
    expect(style.desk).toMatchObject({ opacity: '1', visibility: 'visible' });
    expect(Number(style.node?.opacity)).toBeGreaterThan(0);
    expect(style.caption?.opacity).toBe('0');
    expect(style.button?.display).toBe('none');
  });
}

for (const { path, locale } of HOMES) {
  test(`${path} shows prices, FAQ and contact in the server HTML`, async ({
    page,
    request,
  }) => {
    const html = await (await request.get(path)).text();
    const pairs = faqPairs(jsonLdBlocks(html));
    expect(pairs.length).toBeGreaterThan(10);

    await page.goto(path);
    const services = normalise(await page.locator('#services').innerText());
    for (const service of Object.values(SERVICES[locale])) {
      if (service.id === 'growth') continue;
      for (const price of service.prices) {
        expect(services).toContain(normalise(priceParts(locale, price).amount));
      }
    }

    const summaries = (await page.locator('#faq summary').allInnerTexts()).map(
      (text) => normalise(text).replace(/ \+$/, ''),
    );
    expect(summaries).toEqual(pairs.map(([question]) => normalise(question)));

    const items = page.locator('#faq details');
    await expect(items).toHaveCount(pairs.length);
    for (const [index, [question, answer]] of pairs.entries()) {
      const item = items.nth(index);
      await item.locator('summary').click();
      await expect(item).toHaveAttribute('open', '');
      const text = normalise(await item.innerText());
      expect(text).toContain(normalise(question));
      expect(text).toContain(normalise(answer));
    }

    const contact = page.locator('#contact');
    await expect(
      contact.locator('a[href="mailto:hello@zenetlabs.com"]'),
    ).toBeVisible();
    await expect(
      contact.locator(
        `a[href="${CONTACT_PAIR[locale]}"][data-cta="close_contact"]`,
      ),
    ).toBeVisible();
  });

  test(`${path} desk sends the question to the contact form without JavaScript`, async ({
    page,
  }) => {
    const { desk } = HOME_COPY[locale];
    const question = QUESTION[locale];
    await page.goto(path);
    for (const hidden of await page.locator('[data-needs-js]').all()) {
      await expect(hidden).toBeHidden();
    }
    const deskBox = page.locator('[data-desk]');
    await deskBox.getByLabel(desk.label).fill(question);
    await deskBox.getByRole('button', { name: desk.intro.send }).click();
    await expect(page).toHaveURL(
      `${CONTACT_PAIR[locale]}?${new URLSearchParams({ message: question })}`,
    );
    await expect(page.locator('textarea[name="message"]')).toHaveValue(
      question,
    );
  });

  test(`${path} desk chips open the contact form with the question`, async ({
    page,
  }) => {
    const { desk } = HOME_COPY[locale];
    await page.goto(path);
    const deskBox = page.locator('[data-desk]');
    await deskBox
      .getByRole('link', { name: desk.intro.suggestions[0] })
      .click();
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('textarea[name="message"]')).toHaveValue(
      desk.intro.suggestions[0],
    );
  });

  test(`${path} close composer sends the question to the contact form without JavaScript`, async ({
    page,
  }) => {
    const { desk } = HOME_COPY[locale];
    await page.goto(path);
    const question = QUESTION[locale];
    const close = page.locator('#contact [data-close-desk]');
    await close.getByLabel(desk.label).fill(question);
    await close.getByRole('button', { name: desk.intro.send }).click();
    await expect(page).toHaveURL(
      `${CONTACT_PAIR[locale]}?${new URLSearchParams({ message: question })}`,
    );
    await expect(page.locator('textarea[name="message"]')).toHaveValue(
      question,
    );
  });

  test(`${path} close chips open the contact form with the question`, async ({
    page,
  }) => {
    const { desk } = HOME_COPY[locale];
    await page.goto(path);
    const close = page.locator('#contact [data-close-desk]');
    await close.getByRole('link', { name: desk.intro.suggestions[0] }).click();
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('textarea[name="message"]')).toHaveValue(
      desk.intro.suggestions[0],
    );
  });
}

const BOARD_PAGES = [SERVICE_PAIRS.agents.en, HOLDED_PAGES[1]] as const;

for (const path of BOARD_PAGES) {
  const locale = path.startsWith('/es') ? 'es' : 'en';
  test(`${path} shows the board's final frame without JavaScript`, async ({
    page,
  }) => {
    await page.goto(path);
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    const frame = await page.evaluate(() => ({
      packets: [...document.querySelectorAll('.fb-pk')].map(
        (el) => getComputedStyle(el).opacity,
      ),
      after: [...document.querySelectorAll('.fb-after')].map(
        (el) => getComputedStyle(el).opacity,
      ),
    }));
    expect(frame.packets.length).toBeGreaterThan(0);
    expect(new Set(frame.packets)).toEqual(new Set(['0']));
    for (const opacity of frame.after) expect(opacity).toBe('1');
  });

  test(`${path} close chip and composer reach the contact form without JavaScript`, async ({
    page,
  }) => {
    const { desk } = HOME_COPY[locale];
    await page.goto(path);
    const close = page.locator('#contact [data-close-desk]');
    for (const hidden of await page.locator('[data-needs-js]').all()) {
      await expect(hidden).toBeHidden();
    }
    const question = QUESTION[locale];
    await close.getByLabel(desk.label).fill(question);
    await close.getByRole('button', { name: desk.intro.send }).click();
    await expect(page).toHaveURL(
      `${CONTACT_PAIR[locale]}?${new URLSearchParams({ message: question })}`,
    );
    await page.goto(path);
    const chip = page.locator('#contact .desk-chip').first();
    const href = await chip.getAttribute('href');
    await chip.click();
    await expect(page).toHaveURL(href ?? '');
    await expect(page.locator('textarea[name="message"]')).not.toHaveValue('');
  });
}

for (const { path, locale, service } of SERVICE_PAGES) {
  test(`${path} shows its price, opens a question and lists the email without JavaScript`, async ({
    page,
  }) => {
    await page.goto(path);
    const prices = SERVICES[locale][service].prices;
    const facts = normalise(
      (await page.locator('.price-ticket').first().textContent()) ?? '',
    );
    expect(facts).toContain(normalise(formatPriceSummary(locale, prices)));

    const item = page.locator('#faq details').first();
    await item.locator('summary').click();
    await expect(item).toHaveAttribute('open', '');
    await expect(item.locator('p')).toBeVisible();

    await expect(
      page.locator('main a[href="mailto:hello@zenetlabs.com"]'),
    ).toBeVisible();
  });
}

for (const { locale, path } of LOCALES.map((locale) => ({
  locale,
  path: SERVICES_HUB[locale],
}))) {
  test(`${path} shows the price of every service without JavaScript`, async ({
    page,
  }) => {
    await page.goto(path);
    const text = normalise(await page.locator('main').innerText());
    for (const service of Object.values(SERVICES[locale])) {
      for (const price of service.prices) {
        expect(text).toContain(normalise(formatPrice(locale, price)));
      }
    }
  });
}

for (const { path, locale } of PRICING) {
  test(`${path} shows every price row and the tax note in the server HTML`, async ({
    page,
  }) => {
    await page.goto(path);
    for (const service of Object.values(SERVICES[locale])) {
      const card = page.locator(`main [data-service="${service.id}"]`);
      await expect(card).toBeVisible();
      const text = normalise(await card.innerText());
      for (const price of service.prices) {
        expect(text).toContain(normalise(formatPrice(locale, price)));
      }
    }
    await expect(page.getByText(TAX_NOTE[locale]).first()).toBeVisible();
  });
}

for (const { path, locale } of [...PRICING, ...CASE_CLOSES]) {
  test(`${path} close chip and composer reach the prefilled contact form without JavaScript`, async ({
    page,
  }) => {
    const { desk } = HOME_COPY[locale];
    await page.goto(path);
    const close = page.locator('#contact [data-close-desk]');
    const chip = close.locator('.desk-chip').first();
    const href = await chip.getAttribute('href');
    await chip.click();
    await expect(page).toHaveURL(href ?? '');
    await expect(page.locator('textarea[name="message"]')).not.toHaveValue('');
    await page.goto(path);
    const question = QUESTION[locale];
    await close.getByLabel(desk.label).fill(question);
    await close.getByRole('button', { name: desk.intro.send }).click();
    await expect(page.locator('textarea[name="message"]')).toHaveValue(
      question,
    );
  });
}

for (const locale of LOCALES) {
  const path = CONTACT_PAIR[locale];
  test(`${path} shows its doors as links to three stacked panels without JavaScript`, async ({
    page,
  }) => {
    await page.goto(path);
    const links = page.locator('#contact nav[data-doors] a');
    const hrefs = await links.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('href')),
    );
    expect(hrefs.length).toBeGreaterThanOrEqual(2);
    for (const href of hrefs) {
      await expect(page.locator(href ?? '#none')).toBeVisible();
    }
    await expect(page.locator('#contact [role="tab"]')).toHaveCount(0);
    const last = hrefs.at(-1) ?? '#none';
    await links.last().click();
    await expect(page).toHaveURL(new RegExp(`${last}$`));
    if (BOOKING_PUBLISHED) {
      await expect(
        page.locator(
          '#door-book [data-booking="waiting"] a[data-cta="contact_book"]',
        ),
      ).toHaveAttribute('href', BOOK_PAIR[locale]);
    }
  });

  test(`${BOOK_PAIR[locale]} shows the times without JavaScript`, async ({
    page,
  }) => {
    test.skip(!BOOKING_PUBLISHED, 'booking is not published in this build');
    await page.goto(BOOK_PAIR[locale]);
    await expect(
      page.locator('#door-book [data-booking="open"]'),
    ).toBeVisible();
    await expect(
      page.locator('#door-book .cal-day[data-status="open"]').first(),
    ).toBeVisible();
    await expect(page.locator('#door-book noscript p')).toBeVisible();
    await expect(detailsHeading(door(page), locale === 'es')).toBeVisible();
  });

  test(`${path} desk chip and composer reach the prefilled form without JavaScript`, async ({
    page,
  }) => {
    const { desk } = HOME_COPY[locale];
    await page.goto(path);
    await expect(page.locator('[data-contact-desk]')).toHaveCount(1);
    for (const hidden of await page.locator('[data-needs-js]').all()) {
      await expect(hidden).toBeHidden();
    }
    const box = page.locator('[data-contact-desk]');
    const chip = box.getByRole('link', { name: desk.intro.suggestions[0] });
    await chip.click();
    await expect(page.locator('textarea[name="message"]')).toHaveValue(
      desk.intro.suggestions[0],
    );
    await page.goto(path);
    const question = QUESTION[locale];
    await page
      .locator('[data-contact-desk]')
      .getByLabel(desk.label)
      .fill(question);
    await page
      .locator('[data-contact-desk]')
      .getByRole('button', { name: desk.intro.send })
      .click();
    await expect(page).toHaveURL(
      `${CONTACT_PAIR[locale]}?${new URLSearchParams({ message: question })}`,
    );
    await expect(page.locator('textarea[name="message"]')).toHaveValue(
      question,
    );
  });
}

test('the Verifactu page shows the deadline note, the check date and the price without JavaScript', async ({
  page,
}) => {
  await page.goto(VERIFACTU_PAGE);
  const text = normalise(await page.locator('main').innerText());
  for (const expected of [
    verifactuDeadlineNote,
    `Información revisada el ${verifactuDates.checkedOn}.`,
    normalise(formatPriceSummary('es', SERVICES.es.integration.prices)),
  ]) {
    expect(text).toContain(expected);
  }
});

test('a Holded pair opens a question natively and lists the email without JavaScript', async ({
  page,
}) => {
  const [path = ''] = HOLDED_PAGES;
  await page.goto(path);
  const item = page.locator('#faq details').first();
  await item.locator('summary').click();
  await expect(item).toHaveAttribute('open', '');
  await expect(item.locator('p')).toBeVisible();
  await expect(
    page.locator('main a[href="mailto:hello@zenetlabs.com"]'),
  ).toBeVisible();
  await expect(page.locator('#sync tbody tr')).toHaveCount(6);
});

for (const locale of LOCALES) {
  test(`the ${locale} case page shows the lead and the date without JavaScript`, async ({
    page,
  }) => {
    await page.goto(CASE_PAIR[locale]);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(
      page.locator('section[aria-labelledby="page-title"] time').first(),
    ).toBeVisible();
    await expect(page.locator('main')).toContainText('Viatsy');
  });
}

test.describe('the emailed confirm link', () => {
  test.skip(!BOOKING_PUBLISHED, 'booking is not published in this build');

  test('confirms with a plain form post, no script needed', async ({
    page,
    request,
  }) => {
    const slot = await lateSlot(async (name, input) =>
      (await request.post(`/api/tools/${name}`, { data: input })).json(),
    );
    const email = uniqueEmail('nojs');
    const held = await request.post('/api/tools/book_meeting', {
      headers: agentHeaders(await startVoiceSession(request)),
      data: {
        confirmed: true,
        slot,
        name: '[TEST] No Script',
        email,
        topic: 'Automate our inbox triage please.',
      },
    });
    expect((await held.json()).result.status).toBe('pending');
    const link = await confirmLinkFor(email);
    await page.goto(link.replace(/^https?:\/\/[^/]+/, ''));
    await expect(page.locator('body[data-hydrated]')).toHaveCount(0);
    await expect(
      page.getByRole('heading', { name: 'Confirm your call' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Confirm the call' }).click();
    await expect(
      page.getByRole('heading', { name: 'Your call is booked' }),
    ).toBeVisible({ timeout: 30_000 });
    expect(
      (await googleEvents()).filter(
        (event) => Date.parse(event.start.dateTime) === Date.parse(slot),
      ),
    ).toHaveLength(1);
    await releaseBooking(request, email);
  });
});
