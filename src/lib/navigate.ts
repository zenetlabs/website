import type { ContactDoorId } from '@/content/types';
import type { Locale } from '@/lib/i18n';
import { bookingHref } from '@/lib/nav';
import {
  isPublished,
  PAGE_IDS,
  pagePath,
  pagesIn,
  type SiteFlags,
} from '@/lib/page-registry';

// The case studies have their own page (`cases`), so they are not a home section.
export const NAVIGATE_SECTIONS = ['services', 'faq'] as const;
export type NavigateSection = (typeof NAVIGATE_SECTIONS)[number];

// What an agent may open: every page, plus `book`, the contact page's booking
// door (a door, not a page: the agents keep the word).
export const NAVIGATE_TARGETS = [...PAGE_IDS, 'book'] as const;
export type NavigateTarget = (typeof NAVIGATE_TARGETS)[number];

// The contact page door a target opens in place, when there is one: `book`
// its booking door, the contact page itself its message door (a push to the
// page it is on would drop the open door and what was typed).
export function navigateDoor(target: NavigateTarget): ContactDoorId | null {
  if (target === 'book') return 'book';
  return target === 'contact' ? 'message' : null;
}

export function navigateHref(locale: Locale, target: NavigateTarget): string {
  return target === 'book' ? bookingHref(locale) : pagePath(locale, target);
}

export function resolveNavigation(
  input: { page: NavigateTarget; section?: NavigateSection | undefined },
  locale: Locale,
  site: SiteFlags,
): string | null {
  if (input.page === 'book')
    return site.booking.published ? navigateHref(locale, 'book') : null;
  if (!isPublished(input.page, site)) return null;
  if (!pagesIn(locale, site).includes(input.page)) return null;
  const path = navigateHref(locale, input.page);
  return input.page === 'home' && input.section
    ? `${path}#${input.section}`
    : path;
}
