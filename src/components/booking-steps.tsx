import { type MouseEvent, type ReactNode, type Ref, useRef } from 'react';
import {
  BookingDetailsFields,
  ConsentCheckbox,
  Honeypot,
  LazyTurnstile,
} from '@/components/form-parts';
import { H3, PRIMARY_BUTTON, SECONDARY_BUTTON_SM } from '@/components/ui';
import type { BookingStep } from '@/components/use-booking-steps';
import type { useChallenge } from '@/components/use-challenge';
import type { BookPageContent } from '@/content/types';
import { SURFACE_ACTION } from '@/lib/booking-surfaces';
import type { Locale } from '@/lib/i18n';

const current = (shown: boolean) => (shown ? '' : undefined);

export function BookingSteps({
  copy,
  step,
  indicator,
}: {
  copy: BookPageContent;
  step: BookingStep;
  indicator: Ref<HTMLOListElement>;
}) {
  return (
    <ol
      ref={indicator}
      aria-label={copy.steps.label}
      data-needs-js=""
      className="booking-steps"
    >
      <li aria-current={step === 'time' ? 'step' : undefined}>
        {copy.steps.time}
      </li>
      <li aria-current={step === 'details' ? 'step' : undefined}>
        {copy.steps.details}
      </li>
    </ol>
  );
}

function TimeSummary({
  copy,
  when,
  zoneText,
  live,
  children,
}: {
  copy: BookPageContent;
  when: string | null;
  zoneText: string;
  live: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      className="booking-when flex-wrap"
      data-needs-js={live ? undefined : ''}
    >
      <span aria-hidden="true" className="icon icon-calendar" />
      <p aria-live={live ? 'polite' : undefined} className="min-w-0 flex-1">
        <span className="block text-ui-s text-fg-soft">
          {copy.picker.chosen}
        </span>
        <span className="block font-semibold">{when ?? copy.picker.none}</span>
        {when === null ? null : (
          <span className="block text-ui-s text-fg-soft">{zoneText}</span>
        )}
      </p>
      {children}
    </div>
  );
}

// The time step's head sits beside the booking form, not in it: the zone form
// is a form of its own.
export function TimeHead({
  copy,
  step,
  id,
  heading,
  zoneText,
  facts,
  zoneSelect,
}: {
  copy: BookPageContent;
  step: BookingStep;
  id: string;
  heading: Ref<HTMLHeadingElement>;
  zoneText: string;
  facts: ReactNode;
  zoneSelect: ReactNode;
}) {
  return (
    <div
      data-booking-step="time"
      data-current={current(step === 'time')}
      className="grid gap-4 md:gap-6"
    >
      {facts}
      <div className="book-head">
        <div>
          <h2
            id={id}
            ref={heading}
            tabIndex={-1}
            className={`${H3} outline-hidden`}
          >
            {copy.picker.legend}
          </h2>
          <p className="mt-1 text-ui-s text-muted-fg max-md:sr-only">
            {zoneText}
          </p>
        </div>
        {zoneSelect}
      </div>
    </div>
  );
}

export function TimeStep({
  copy,
  step,
  id,
  gate,
  when,
  zoneText,
  showMissing,
  onContinue,
  alert,
  children,
}: {
  copy: BookPageContent;
  step: BookingStep;
  id: string;
  gate: boolean;
  when: string | null;
  zoneText: string;
  showMissing: boolean;
  onContinue: (event: MouseEvent<HTMLButtonElement>) => void;
  alert: ReactNode;
  children: ReactNode;
}) {
  return (
    <fieldset
      data-booking-step="time"
      data-current={current(step === 'time')}
      aria-labelledby={id}
      disabled={gate}
      className="grid min-w-0 gap-4 md:gap-6"
    >
      {alert}
      {children}
      <TimeSummary copy={copy} when={when} zoneText={zoneText} live />
      {/* "Pick a time first" goes once a time is picked. */}
      {showMissing ? (
        <p role="alert" className="chat-alert mt-0">
          {copy.picker.required}
        </p>
      ) : null}
      {step === 'time' ? (
        <button
          type="submit"
          data-needs-js=""
          onClick={onContinue}
          className={`${PRIMARY_BUTTON} w-full sm:w-fit`}
        >
          {copy.picker.next}
        </button>
      ) : null}
    </fieldset>
  );
}

export function DetailsStep({
  copy,
  locale,
  step,
  id,
  heading,
  gate,
  pending,
  verifying,
  when,
  zoneText,
  challenge,
  onChange,
  alert,
}: {
  copy: BookPageContent;
  locale: Locale;
  step: BookingStep;
  id: string;
  heading: Ref<HTMLHeadingElement>;
  gate: boolean;
  pending: boolean;
  verifying: string;
  when: string | null;
  zoneText: string;
  challenge: ReturnType<typeof useChallenge>;
  onChange: () => void;
  alert: ReactNode;
}) {
  const { form } = copy;
  const change = useRef<HTMLButtonElement>(null);
  return (
    <fieldset
      data-booking-step="details"
      data-current={current(step === 'details')}
      aria-labelledby={id}
      disabled={gate}
      // Leaving the time step by Change time is not starting the check.
      onFocus={(event) => {
        const target = event.target;
        if (!(target instanceof Node && change.current?.contains(target)))
          challenge.engage();
      }}
      className="grid min-w-0 gap-4 md:gap-6"
    >
      <h2
        id={id}
        ref={heading}
        tabIndex={-1}
        className={`${H3} outline-hidden`}
      >
        {form.details}
      </h2>
      {step === 'time' ? null : (
        <TimeSummary copy={copy} when={when} zoneText={zoneText} live={false}>
          <button
            ref={change}
            type="button"
            onClick={onChange}
            className={`${SECONDARY_BUTTON_SM} max-sm:w-full`}
          >
            {copy.picker.change}
          </button>
        </TimeSummary>
      )}
      <BookingDetailsFields
        labels={{
          name: form.name,
          email: form.email,
          company: form.company,
          topic: form.topic,
        }}
        topicRows={4}
      />
      <Honeypot label={form.honeypot} />
      <ConsentCheckbox
        locale={locale}
        template={form.consent}
        linkText={form.consentLink}
      />
      <LazyTurnstile
        action={SURFACE_ACTION.page}
        locale={locale}
        {...challenge.widgetProps}
      />
      <button
        type="submit"
        aria-busy={pending || challenge.busy}
        className={`${PRIMARY_BUTTON} w-full sm:w-fit`}
      >
        {challenge.submitLabel(pending, {
          idle: form.submit,
          pending: form.sending,
          verifying,
        })}
      </button>
      <p role="status" className="sr-only">
        {challenge.busy ? verifying : ''}
      </p>
      {alert}
    </fieldset>
  );
}
