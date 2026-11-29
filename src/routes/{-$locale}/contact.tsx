import { createFileRoute } from '@tanstack/react-router';
import { AgentDesk } from '@/components/agent-desk';
import { BandSection } from '@/components/band-section';
import { BookingIsland, BookingWaiting } from '@/components/booking-island';
import { type ContactDoorItem, ContactDoors } from '@/components/contact-doors';
import { ContactForm } from '@/components/contact-form';
import { CONTACT_FRAME, ContactIntro } from '@/components/contact-intro';
import { PageHero } from '@/components/page-hero';
import { Process } from '@/components/process';
import { VoiceCallout } from '@/components/voice-button';
import { loadContactContent, loadDeskClose } from '@/content/load';
import { preloadBookingTool } from '@/lib/book-availability';
import type { BookingData } from '@/lib/booking-load';
import { requestedSlot, textParam } from '@/lib/booking-search';
import { contactDeps } from '@/lib/contact-deps';
import { messageParam } from '@/lib/contact-message';
import { CTA_TARGET } from '@/lib/nav';
import { contactStructuredData } from '@/lib/page-structured-data';
import { contentHead } from '@/lib/pages';

// The site's booking CTA: this page's book door while booking is published
const BOOKING = CTA_TARGET.door === 'book';

export const Route = createFileRoute('/{-$locale}/contact')({
  staticData: { page: 'contact' },
  validateSearch: (raw: Record<string, unknown>) => raw,
  // The booking door's data loads only when the URL asks for that door; the
  // plain page never calls the calendar.
  loaderDeps: ({ search }) => contactDeps(search, BOOKING),
  loader: async ({ context, deps }) => {
    const booking: Promise<BookingData | null> =
      deps.door === 'book'
        ? import('@/lib/booking-load').then(({ loadBooking }) =>
            loadBooking(context.locale, deps),
          )
        : Promise.resolve(null);
    if (deps.door === 'book') preloadBookingTool();
    const [page, close, book] = await Promise.all([
      loadContactContent(context.locale),
      loadDeskClose(context.locale),
      booking,
    ]);
    return { page, desk: close.desk, booking: book };
  },
  head: ({ match, loaderData }) =>
    loaderData
      ? contentHead(match.context.locale, 'contact', loaderData.page.meta)
      : {},
  scripts: ({ match, loaderData }) =>
    loaderData
      ? contactStructuredData(match.context.locale, loaderData.page)
      : [],
  component: Contact,
});

// Three doors on the band, one open: the message form by default, the booking
// tool (while booking is published; open for `?door=book`) and the AI desk
// (while the assistant is). A prefilled arrival fills the message form. An
// emailed confirm link shows the booking door alone.
function Contact() {
  const { locale } = Route.useRouteContext();
  const { page, desk, booking } = Route.useLoaderData();
  const search = Route.useSearch();
  const { door } = Route.useLoaderDeps();
  const message = messageParam(search);
  const { voice, ...form } = page.form;
  const confirming = booking !== null && booking.confirmation !== null;
  const tz = textParam(search.tz);
  const slot = requestedSlot(search);

  const items: ContactDoorItem[] = [];
  if (BOOKING) {
    items.push({
      id: 'book',
      copy: page.doors.book,
      icon: <span aria-hidden="true" className="icon icon-calendar" />,
      before: <BookingWaiting locale={locale} copy={page.slots} />,
      panel: (
        <BookingIsland
          locale={locale}
          data={booking}
          copy={page.slots}
          slot={slot}
          tz={tz}
        />
      ),
    });
  }
  if (!confirming) {
    items.push({
      id: 'message',
      copy: page.doors.message,
      icon: <span aria-hidden="true" className="icon icon-send" />,
      panel: (
        <div className={CONTACT_FRAME}>
          <ContactIntro copy={form} id="contact-title" />
          <div className="lg:col-span-7">
            <ContactForm
              prefill={
                message === null ? undefined : { message, method: 'form' }
              }
            />
            {voice ? (
              <VoiceCallout text={voice.text} button={voice.button} />
            ) : null}
          </div>
        </div>
      ),
    });
  }
  if (__ASSISTANT__ && !confirming) {
    items.push({
      id: 'ai',
      copy: page.doors.ai,
      icon: <span aria-hidden="true" className="desk-mark" />,
      panel: (
        <div className="contact-ai scope-page">
          <AgentDesk copy={desk} locale={locale} footer={null} contact />
        </div>
      ),
    });
  }

  return (
    <>
      <PageHero
        compact
        title={page.title}
        lead={confirming ? undefined : page.lead}
      />
      <BandSection id="contact" compact>
        <ContactDoors items={items} initial={door} labelledBy="page-title" />
      </BandSection>
      <Process
        id="next"
        copy={page.next}
        stub={page.next.steps.findIndex((step) => step.id === 'diagnostic')}
      />
    </>
  );
}
