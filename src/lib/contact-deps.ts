import type { ContactDoorId } from '@/content/types';
import type { ConfirmDeps } from '@/lib/booking-load';

export type ContactDeps = ConfirmDeps & { door: ContactDoorId };

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

// The contact route's loader deps: the door the URL asks for (the booking tool
// for `?door=book` while booking is published, else the message door) and, on
// the book door, an emailed confirm token. A leaf with no runtime imports: the
// route's options are not code-split, so this ships in every page's entry.
export function contactDeps(
  search: Record<string, unknown>,
  booking: boolean,
): ContactDeps {
  const book = booking && search.door === 'book';
  return {
    door: book ? 'book' : 'message',
    confirm: book ? text(search.confirm) : null,
    outcome: book ? text(search.outcome) : null,
  };
}
