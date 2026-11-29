import { type MouseEvent, useCallback, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { PageSlot } from '@/lib/booking-client';

export type BookingStep = 'time' | 'details';

// Which of the two steps shows, and the moves between them. `onDetails` runs
// with the state change that opens the details.
export function useBookingSteps(
  slots: readonly PageSlot[],
  preselect: number | null,
  onDetails: () => void,
) {
  const [chosen, setChosen] = useState(preselect);
  const [step, setStep] = useState<BookingStep>(
    preselect !== null && slots.some((slot) => slot.start === preselect)
      ? 'details'
      : 'time',
  );
  const [missing, setMissing] = useState(false);
  const strip = useRef<HTMLFieldSetElement>(null);
  const indicator = useRef<HTMLOListElement>(null);
  const timeHeading = useRef<HTMLHeadingElement>(null);
  const detailsHeading = useRef<HTMLHeadingElement>(null);
  const timeId = useId();
  const detailsId = useId();
  // Only a time still in the (possibly refreshed) list counts as chosen.
  const picked = slots.some((slot) => slot.start === chosen) ? chosen : null;
  // The details never show without a time to book.
  const current: BookingStep = picked === null ? 'time' : step;

  // Stable: the calendar island must not update before it has hydrated.
  const pick = useCallback((start: number) => {
    setChosen(start);
    setMissing(false);
  }, []);

  function toDetails(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    if (picked === null) {
      flushSync(() => setMissing(true));
      strip.current
        ?.querySelector<HTMLInputElement>('[data-day]:not([hidden]) input')
        ?.focus();
      return;
    }
    flushSync(() => {
      setStep('details');
      onDetails();
    });
    indicator.current?.scrollIntoView({
      block: 'nearest',
      behavior: 'instant',
    });
    detailsHeading.current?.focus({ preventScroll: true });
  }

  function toTime() {
    flushSync(() => setStep('time'));
    const checked = strip.current?.querySelector<HTMLInputElement>(
      '[data-day]:not([hidden]) input[name="slot"]:checked:not(:disabled)',
    );
    (checked ?? timeHeading.current)?.focus();
  }

  // A taken time or a full day is put right in the time step.
  function toTimeOnFailure() {
    setStep('time');
    setMissing(false);
  }

  return {
    picked,
    current,
    missing,
    pick,
    toDetails,
    toTime,
    toTimeOnFailure,
    refs: { strip, indicator, timeHeading, detailsHeading },
    ids: { time: timeId, details: detailsId },
  };
}
