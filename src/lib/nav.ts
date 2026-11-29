import type { Locale, messages } from '@/lib/i18n';
import { type PageId, pagePath, type SiteFlags } from '@/lib/page-registry';
import { SITE } from '@/lib/site';

// `door` opens that door of the page (the booking tool is the contact page's
// book door, `?door=book`).
type NavTarget = { page: PageId; door?: 'book' };
type NavLabel = keyof (typeof messages)['en']['nav'];

export const NAV = [
  { id: 'services', target: { page: 'services' } },
  { id: 'pricing', target: { page: 'pricing' } },
  { id: 'cases', target: { page: 'cases' } },
  { id: 'about', target: { page: 'about' } },
] as const satisfies readonly { id: NavLabel; target: NavTarget }[];

export const BOOK_DOOR = {
  page: 'contact',
  door: 'book',
} as const satisfies NavTarget;

export function ctaTarget(site: SiteFlags): NavTarget {
  return site.booking.published ? BOOK_DOOR : { page: 'contact' };
}

export const CTA_TARGET: NavTarget = ctaTarget(SITE);

export function navHref(locale: Locale, target: NavTarget): string {
  const path = pagePath(locale, target.page);
  return target.door ? `${path}?door=${target.door}` : path;
}

// The booking door, with a time already picked when `slot` is given.
export function bookingHref(locale: Locale, slot?: number): string {
  const door = navHref(locale, BOOK_DOOR);
  return slot === undefined ? door : `${door}&slot=${slot}`;
}

export function isCurrent(
  target: NavTarget,
  page: PageId | undefined,
): boolean {
  return !target.door && target.page === page;
}

// The contact page with a question already in its message field: the home
// desk without JavaScript or while the assistant is dark, and every fallback
// that must not lose what the visitor typed. The same encoding a GET form
// uses, so the router reads it back unchanged.
export function contactWithMessage(locale: Locale, message: string): string {
  const query = new URLSearchParams({ message }).toString();
  return `${navHref(locale, { page: 'contact' })}?${query}`;
}
