import type { MouseEvent } from 'react';
import { TEXT_LINK } from '@/components/ui';
import type { Locale } from '@/lib/i18n';
import { bookingHref, contactWithMessage, navHref } from '@/lib/nav';
import { PUBLIC_EMAIL } from '@/lib/site';

// The ways to reach us that work when the assistant does not: the booking door
// while it is live, the contact form (carrying what the visitor typed) and the
// address.
export function ContactLinks({
  locale,
  booking,
  labels,
  message = null,
  className = '',
  onBook,
}: {
  locale: Locale;
  booking: boolean;
  labels: { book: string; form: string };
  message?: string | null;
  className?: string;
  // A plain click on the booking link, to open the door in place
  onBook: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  return (
    <ul className={`flex flex-wrap gap-x-4 gap-y-1 text-sm ${className}`}>
      {booking ? (
        <li>
          <a href={bookingHref(locale)} onClick={onBook} className={TEXT_LINK}>
            {labels.book}
          </a>
        </li>
      ) : null}
      <li>
        <a
          href={
            message === null
              ? navHref(locale, { page: 'contact' })
              : contactWithMessage(locale, message)
          }
          className={TEXT_LINK}
        >
          {labels.form}
        </a>
      </li>
      <li>
        <a href={`mailto:${PUBLIC_EMAIL}`} className={TEXT_LINK}>
          {PUBLIC_EMAIL}
        </a>
      </li>
    </ul>
  );
}
