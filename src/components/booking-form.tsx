import { useHydrated } from '@tanstack/react-router';
import { createIsomorphicFn } from '@tanstack/react-start';
import {
  type ComponentProps,
  lazy,
  memo,
  type ReactNode,
  Suspense,
  useState,
} from 'react';
import { BookingAlert } from '@/components/booking-alert';
import {
  BookingSteps,
  DetailsStep,
  TimeHead,
  TimeStep,
} from '@/components/booking-steps';
import { PanelBoundary } from '@/components/chat-launcher';
import { FormAlert } from '@/components/form-parts';
import { SlotPicker as ServerSlotPicker } from '@/components/slot-picker';
import { TEXT_LINK } from '@/components/ui';
import {
  type BookingList,
  useBookingRequest,
} from '@/components/use-booking-request';
import {
  type BookingStep,
  useBookingSteps,
} from '@/components/use-booking-steps';
import type { BookPageContent } from '@/content/types';
import type { BookingCalendar } from '@/lib/booking-calendar';
import type { PageSlot } from '@/lib/booking-client';
import { type Locale, useMessages } from '@/lib/i18n';
import { PUBLIC_EMAIL } from '@/lib/site';
import { formatSlotLabel } from '@/lib/slot-format';
import { zoneLabel } from '@/lib/zone-label';

// The calendar maths and grid load in their own chunk in the browser. The
// server renders the grid in place (no streamed fallback, so it is in the
// HTML as sent), and the browser hydrates it once the chunk is in.
const LazySlotPicker = lazy(() =>
  import('@/components/slot-picker').then(({ SlotPicker }) => ({
    default: SlotPicker,
  })),
);

const slotPicker = createIsomorphicFn()
  .server(() => ServerSlotPicker)
  .client(() => LazySlotPicker);

// Memoised so the island gets no update before it has hydrated (one would
// throw the server HTML away for the empty fallback); a chunk that fails to
// load (offline, or an old page after a deploy) leaves the mail address.
const PickerIsland = memo(function PickerIsland({
  failText,
  ...props
}: ComponentProps<typeof ServerSlotPicker> & { failText: string }) {
  const Picker = slotPicker();
  return (
    <PanelBoundary fallback={<FormAlert alertRef={null}>{failText}</FormAlert>}>
      <Suspense fallback={null}>
        <Picker {...props} />
      </Suspense>
    </PanelBoundary>
  );
});

const PagePending = lazy(() =>
  import('@/components/page-pending').then(({ PagePending }) => ({
    default: PagePending,
  })),
);

export function BookingForm({
  copy,
  locale,
  zone,
  serverZone,
  slots: initialSlots,
  calendar: initialCalendar,
  preselect = null,
  facts,
  zoneSelect,
}: {
  copy: BookPageContent;
  locale: Locale;
  zone: string;
  // The zone the server rendered with, which the calendar keeps until it has
  // hydrated (the browser's own zone arrives right after the page's).
  serverZone: string;
  slots: readonly PageSlot[];
  calendar: BookingCalendar;
  preselect?: number | null;
  // The time step's head: the facts and the zone form. The zone form is a form
  // of its own, so it sits beside the booking form, never inside it.
  facts: ReactNode;
  zoneSelect: ReactNode;
}) {
  const hydrated = useHydrated();
  const { contact } = useMessages();
  const [{ slots, calendar }, setList] = useState<BookingList>({
    slots: initialSlots,
    calendar: initialCalendar,
  });
  // The calendar's root, set once it is in the page (hydrated or drawn).
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const ready = root !== null;
  const steps = useBookingSteps(slots, preselect, () => flow.enterDetails());
  const flow = useBookingRequest({
    locale,
    zone,
    picked: steps.picked,
    onReturn: steps.toTimeOnFailure,
    onList: setList,
  });
  const { form } = copy;
  const [noscriptBefore, noscriptAfter] = form.noscript.split('{email}');

  if (flow.held) {
    return (
      <Suspense fallback={null}>
        <PagePending
          copy={copy}
          locale={locale}
          request={flow.held.request}
          label={flow.held.label}
        />
      </Suspense>
    );
  }

  const when =
    steps.picked === null ? null : formatSlotLabel(locale, steps.picked, zone);
  const zoneText = copy.zone.legend.replace(
    '{zone}',
    zoneLabel(copy.zone, zone),
  );
  const alertFor = (step: BookingStep) => (
    <BookingAlert
      copy={copy}
      failure={flow.alertStep === step ? flow.failure : null}
      alert={flow.alert}
    />
  );
  return (
    <>
      <BookingSteps
        copy={copy}
        step={steps.current}
        indicator={steps.refs.indicator}
      />
      <TimeHead
        copy={copy}
        step={steps.current}
        id={steps.ids.time}
        heading={steps.refs.timeHeading}
        zoneText={zoneText}
        facts={facts}
        zoneSelect={zoneSelect}
      />
      <form
        aria-label={form.label}
        onSubmit={flow.onSubmit}
        className="grid gap-4 md:gap-6"
      >
        <TimeStep
          copy={copy}
          step={steps.current}
          id={steps.ids.time}
          gate={!hydrated || flow.pending || flow.challenge.busy}
          when={when}
          zoneText={zoneText}
          showMissing={steps.missing && steps.picked === null}
          onContinue={steps.toDetails}
          alert={alertFor('time')}
        >
          {/* Only the calendar waits for its chunk; the details work at once. */}
          <fieldset
            ref={steps.refs.strip}
            disabled={!ready}
            className="min-w-0"
          >
            <PickerIsland
              slots={slots}
              calendar={calendar}
              zone={ready ? zone : serverZone}
              locale={locale}
              copy={copy.picker}
              picked={steps.picked}
              onPick={steps.pick}
              rootRef={setRoot}
              failText={copy.unavailable.text}
            />
          </fieldset>
        </TimeStep>
        <DetailsStep
          copy={copy}
          locale={locale}
          step={steps.current}
          id={steps.ids.details}
          heading={steps.refs.detailsHeading}
          gate={!hydrated || flow.pending || flow.challenge.busy}
          pending={flow.pending}
          verifying={contact.form.verifying}
          when={when}
          zoneText={zoneText}
          challenge={flow.challenge}
          onChange={steps.toTime}
          alert={alertFor('details')}
        />
        <noscript>
          <p>
            {noscriptBefore}
            <a href={`mailto:${PUBLIC_EMAIL}`} className={TEXT_LINK}>
              {PUBLIC_EMAIL}
            </a>
            {noscriptAfter}
          </p>
        </noscript>
      </form>
    </>
  );
}
