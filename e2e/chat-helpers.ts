import { expect, type Page } from '@playwright/test';
import { chatCopy as en } from '../src/content/en/chat';
import { chatCopy as es } from '../src/content/es/chat';
import { gotoHydrated } from './helpers';

const COPY = { en, es } as const;

export const LAUNCHER = {
  en: 'Open the AI assistant',
  es: 'Abrir el asistente de IA',
} as const;

export async function openChat(page: Page, locale: 'en' | 'es', path?: string) {
  await gotoHydrated(page, path ?? (locale === 'en' ? '/' : '/es'));
  // Below lg the launcher gives way while the home hero's desk is in view
  if (await page.locator('#problems').count()) {
    await page.locator('#problems').scrollIntoViewIfNeeded();
  }
  await page.getByRole('button', { name: LAUNCHER[locale] }).click();
  const dialog = page.getByRole('dialog', { name: COPY[locale].title });
  await expect(dialog).toBeVisible();
  return dialog;
}
