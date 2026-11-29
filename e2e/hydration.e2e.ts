import { expect } from '@playwright/test';
import { test } from './fixtures';
import {
  BOOKING_URLS,
  CALCULATOR_RESULTS,
  deferredScripts,
  gotoHydrated,
  HOLDED_PAGES,
  PAGES,
  PAIRS,
  SECTOR_PAGE,
  VERIFACTU_PAGE,
  waitForHydration,
} from './helpers';

for (const url of [...PAGES, ...BOOKING_URLS, ...CALCULATOR_RESULTS]) {
  test(`${url} hydrates without errors`, async ({ page }) => {
    const problems: string[] = [];
    page.on('pageerror', (error) =>
      problems.push(`pageerror: ${error.message}`),
    );
    page.on('console', (message) => {
      if (message.type() === 'error')
        problems.push(`console: ${message.text()}`);
    });

    await gotoHydrated(page, url);
    await page.waitForLoadState('networkidle');

    expect(problems).toEqual([]);
  });
}

type Switch = readonly [
  from: string,
  label: 'Español' | 'English',
  to: string,
  lang: string,
];

const SWITCHES: ReadonlyArray<Switch> = [
  ...PAIRS.flatMap((pair): Switch[] => [
    [pair.en, 'Español', pair.es, 'es'],
    [pair.es, 'English', pair.en, 'en'],
  ]),
  ['/privacy?x=1', 'Español', '/es/privacidad?x=1', 'es'],
  ['/contact?door=book', 'Español', '/es/contacto?door=book', 'es'],
  ...HOLDED_PAGES.map(
    (path): Switch => [path, 'English', '/services/integrations', 'en'],
  ),
  [VERIFACTU_PAGE, 'English', '/', 'en'],
  [SECTOR_PAGE, 'English', '/', 'en'],
  ['/es/aviso-legal', 'English', '/', 'en'],
  ['/es/aviso-legal?x=1', 'English', '/', 'en'],
  [
    '/es/servicios/integraciones/holded-hubspot?x=1',
    'English',
    '/services/integrations',
    'en',
  ],
  ['/nope', 'Español', '/es', 'es'],
  ['/es/nope', 'English', '/', 'en'],
];

for (const [from, label, to, lang] of SWITCHES) {
  test(`the language switch goes from ${from} to ${to}`, async ({ page }) => {
    await gotoHydrated(page, from);
    await page
      .getByRole('navigation', { name: 'Language' })
      .or(page.getByRole('navigation', { name: 'Idioma' }))
      .first()
      .getByRole('link', { name: label })
      .click();
    await expect(page).toHaveURL(to);
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await waitForHydration(page);
  });
}

test('the header Services link opens the hub on every page type', async ({
  page,
}) => {
  for (const [path, services] of [
    ['/privacy', '/services'],
    ['/es/privacidad', '/es/servicios'],
    ['/services/ai-agents', '/services'],
    ['/es/servicios/agentes-de-ia', '/es/servicios'],
  ] as const) {
    await gotoHydrated(page, path);
    const hrefs = await page
      .getByRole('navigation', { name: /Main|Principal/ })
      .first()
      .getByRole('link')
      .evaluateAll((links) => links.map((a) => a.getAttribute('href')));
    expect(hrefs).toContain(services);
  }
});

test('hydration JS loads only after the first contentful paint', async ({
  page,
  request,
}) => {
  for (const path of ['/', '/es']) {
    const html = await (await request.get(path)).text();
    expect(html).not.toMatch(/<link[^>]*rel="modulepreload"/);
    expect(html).not.toMatch(/<script[^>]*type="module"[^>]*src=/);
    const deferred = deferredScripts(html);
    expect(deferred?.preloads.length).toBeGreaterThan(0);
    const entry = deferred?.entry ?? '';
    expect(deferred?.preloads).toContain(entry);

    await gotoHydrated(page, path);
    const timing = await page.evaluate((src) => {
      const url = new URL(src, location.href).href;
      return {
        fcp: performance.getEntriesByName('first-contentful-paint')[0]
          ?.startTime,
        entry: performance.getEntriesByName(url)[0]?.startTime,
      };
    }, entry);
    expect(timing.fcp).toBeDefined();
    expect(timing.entry).toBeGreaterThan(timing.fcp ?? Infinity);
  }
});

test('non-HTML responses are untouched', async ({ request }) => {
  const response = await request.get('/robots.txt');
  expect(response.headers()['content-type']).toContain('text/plain');
  expect(await response.text()).not.toContain('first-contentful-paint');
});
