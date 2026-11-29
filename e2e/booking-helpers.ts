import { expect, type Locator, type Page } from '@playwright/test';

// The booking tool is the contact page's book door; the message door's form
// is in the page too, so lookups stay inside the book panel.
export function door(page: Page) {
  return page.locator('#door-book');
}

// The tool hydrates once its own chunk is in, a moment after the page: the
// calendar's first open day is enabled from then on.
export async function toolReady(page: Page) {
  await expect(
    door(page).locator('.cal-day[data-status="open"]').first(),
  ).toBeEnabled({ timeout: 15_000 });
}

// The calendar shows one day's times at a time: open the slot's day, then
// press its time (the radios are visually hidden inside their labels).
export async function dayOf(page: Page, slot: string) {
  return page
    .locator(`input[name="slot"][value="${slot}"]`)
    .evaluate((input) => input.closest('[data-day]')?.getAttribute('data-day'));
}

export async function pickSlot(page: Page, slot: string) {
  await page
    .locator(`.cal-day[data-date="${await dayOf(page, slot)}"]`)
    .click();
  await page.locator(`label.time-chip:has(input[value="${slot}"])`).click();
  await expect(
    page.locator(`input[name="slot"][value="${slot}"]`),
  ).toBeChecked();
}

export function detailsHeading(scope: Page | Locator, es = false) {
  return scope.getByRole('heading', {
    name: es ? 'Tus datos' : 'Your details',
  });
}

export async function pressContinue(page: Page, es = false) {
  await door(page)
    .getByRole('button', { name: es ? 'Continuar' : 'Continue', exact: true })
    .click();
}

// Step one ends with Continue; the details heading takes focus.
export async function continueToDetails(page: Page, es = false) {
  await pressContinue(page, es);
  await expect(detailsHeading(door(page), es)).toBeFocused();
}
