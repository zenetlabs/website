import { loadBookConfirmCopy, loadBookContent } from '@/content/load';
import type { BookingConfirmCopy, BookPageContent } from '@/content/types';
import { bookAvailability, bookConfirmation } from '@/lib/book-availability';
import type { BookAvailability } from '@/lib/booking-calendar';
import type { ConfirmView } from '@/lib/confirm-view';
import type { Locale } from '@/lib/i18n';

export type ConfirmDeps = { confirm: string | null; outcome: string | null };

export const NO_CONFIRM: ConfirmDeps = { confirm: null, outcome: null };

export type Confirmation = {
  token: string;
  outcome: string | null;
  view: ConfirmView;
  copy: BookingConfirmCopy;
};

export type BookingData = {
  copy: BookPageContent;
  availability: BookAvailability;
  confirmation: Confirmation | null;
  diagnostic: string;
};

const UNAVAILABLE: BookAvailability = { status: 'unavailable' };

// The booking door's data. An emailed link (?confirm=) shows its confirm view
// instead of the form, and the calendar is not asked for slots at all.
export async function loadBooking(
  locale: Locale,
  { confirm, outcome }: ConfirmDeps = NO_CONFIRM,
): Promise<BookingData> {
  // The diagnostic's price is formatted here, through a lazy module, so
  // `money` stays out of the page's first JavaScript (the server render
  // carries the result).
  const price = import('@/lib/diagnostic-price');
  const confirmation =
    confirm === null
      ? Promise.resolve(null)
      : Promise.all([
          bookConfirmation(confirm, outcome),
          loadBookConfirmCopy(locale),
        ]).then(([view, copy]) => ({ token: confirm, outcome, view, copy }));
  const [content, availability, confirmed] = await Promise.all([
    loadBookContent(locale),
    confirm === null ? bookAvailability() : UNAVAILABLE,
    confirmation,
  ]);
  return {
    copy: content.copy,
    availability,
    confirmation: confirmed,
    diagnostic: (await price).diagnosticPrice(locale, content.services),
  };
}
