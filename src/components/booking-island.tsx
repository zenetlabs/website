import { createIsomorphicFn } from '@tanstack/react-start';
import { lazy, memo, Suspense, use, useState } from 'react';
import { BOOKING_CARD } from '@/components/booking-card';
import { PanelBoundary } from '@/components/chat-launcher';
import { ContactBooking as ServerContactBooking } from '@/components/contact-booking';
import { CtaLink } from '@/components/cta-link';
import { MessageDoorLink } from '@/components/message-door-link';
import { PRIMARY_BUTTON } from '@/components/ui';
import type { DeskCopy } from '@/content/types';
import type { BookingData } from '@/lib/booking-load';
import { openDoorOnClick } from '@/lib/contact-door';
import type { Locale } from '@/lib/i18n';
import { bookingHref } from '@/lib/nav';

type SlotCopy = DeskCopy['slots'];

// The booking door before its tool: what the server renders without
// `?door=book` (and without JavaScript), and the tool's fallback while its
// chunk and times load. Its one ink control opens the door with the tool: in
// place on a plain click, or as a page load (`reload`, once the tool's chunk
// has failed, so the server renders it).
export function BookingWaiting({
  locale,
  copy,
  reload = false,
}: {
  locale: Locale;
  copy: SlotCopy;
  reload?: boolean;
}) {
  return (
    <div
      data-booking="waiting"
      className={`${BOOKING_CARD} grid grid-cols-[minmax(0,1fr)] gap-3`}
    >
      <div className="desk-rail-head">
        <h2 className="text-ui-l font-semibold">{copy.title}</h2>
        <p className="desk-rail-meta">{copy.meta}</p>
      </div>
      <div className="grid gap-2">
        <CtaLink
          cta="contact_book"
          href={bookingHref(locale)}
          onClick={
            reload
              ? undefined
              : (event) => openDoorOnClick(locale, 'book', event)
          }
          className={PRIMARY_BUTTON}
        >
          {copy.seeAvailable}
        </CtaLink>
        <p className="slot-alt">
          <MessageDoorLink className="font-semibold text-link underline">
            {copy.message}
          </MessageDoorLink>
        </p>
      </div>
    </div>
  );
}

const LazyContactBooking = lazy(() =>
  import('@/components/contact-booking').then(({ ContactBooking }) => ({
    default: ContactBooking,
  })),
);

// The server renders the tool in place (no streamed fallback); the browser
// keeps that HTML until the tool's chunk is in, then hydrates it.
const bookingTool = createIsomorphicFn()
  .server(() => ServerContactBooking)
  .client(() => LazyContactBooking);

const Tool = bookingTool();

type IslandProps = {
  locale: Locale;
  // The loader's booking data when the URL asked for the door, else null
  data: BookingData | null;
  copy: SlotCopy;
  slot: number | null;
  tz: string | null;
};

// Opened in the page: the times load with the tool's chunk.
function LoadedBooking({
  pending,
  ...props
}: Omit<IslandProps, 'data'> & { pending: Promise<BookingData> }) {
  return <Tool data={use(pending)} {...props} />;
}

async function loadInPage(locale: Locale): Promise<BookingData> {
  const [data] = await Promise.all([
    import('@/lib/booking-load').then(({ loadBooking }) => loadBooking(locale)),
    import('@/components/contact-booking'),
  ]);
  return data;
}

// Only the browser opens the door in the page; the server, with no data, shows
// the waiting card.
const startInPage = createIsomorphicFn()
  .server((_locale: Locale): Promise<BookingData> | null => null)
  .client((locale: Locale) => loadInPage(locale));

// Memoised with stable props only: an update before the tool has hydrated
// would throw its server HTML away. It keeps the first data it got, so a later
// push to the plain page (no `?door=book`, no loader data) leaves the tool in
// place; opened in the page, it keeps its own times (a later `?door=book` in
// the URL does not remount the form). A chunk that fails to load (offline, or
// an old page after a deploy) leaves the waiting card and its links.
export const BookingIsland = memo(function BookingIsland({
  data,
  ...props
}: IslandProps) {
  // What it started with: the loader's data, or its own load in the page
  const [start] = useState<BookingData | Promise<BookingData> | null>(
    () => data ?? startInPage(props.locale),
  );
  const shown = start instanceof Promise ? null : (data ?? start);
  const waiting = <BookingWaiting locale={props.locale} copy={props.copy} />;
  return (
    <PanelBoundary
      fallback={
        <BookingWaiting locale={props.locale} copy={props.copy} reload />
      }
    >
      <Suspense fallback={waiting}>
        {start instanceof Promise ? (
          <LoadedBooking pending={start} {...props} />
        ) : shown !== null ? (
          <Tool data={shown} {...props} />
        ) : (
          waiting
        )}
      </Suspense>
    </PanelBoundary>
  );
});
