import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { BookingStep } from '@/components/use-booking-steps';
import { useChallenge } from '@/components/use-challenge';
import { bookAvailability } from '@/lib/book-availability';
import type { BookingCalendar } from '@/lib/booking-calendar';
import {
  type BookingRequest,
  type PageSlot,
  submitBooking,
} from '@/lib/booking-client';
import { type PageFailure, pageFailureOf } from '@/lib/booking-failure';
import { text } from '@/lib/form-data';
import type { Locale } from '@/lib/i18n';
import { attribution } from '@/lib/lead-client';
import { formatSlotLabel } from '@/lib/slot-format';
import { track } from '@/lib/track';

type Status = 'idle' | 'pending' | PageFailure;
type Held = { request: BookingRequest; label: string };
export type BookingList = {
  slots: readonly PageSlot[];
  calendar: BookingCalendar;
};

function returnsToTime(failure: PageFailure | null) {
  return failure === 'taken' || failure === 'dayFull';
}

// The request: the challenge, the submit, and where each failure shows.
// `onReturn` runs with the state change of a failure the time step fixes.
export function useBookingRequest({
  locale,
  zone,
  picked,
  onReturn,
  onList,
}: {
  locale: Locale;
  zone: string;
  picked: number | null;
  onReturn: () => void;
  onList: (list: BookingList) => void;
}) {
  const [status, setStatus] = useState<Status>('idle');
  const [held, setHeld] = useState<Held | null>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const challenge = useChallenge((waited) => {
    if (waited) fail('captcha');
    else setStatus('captcha');
  });
  const failure = status === 'idle' || status === 'pending' ? null : status;
  const alertStep: BookingStep = returnsToTime(failure) ? 'time' : 'details';

  function fail(next: PageFailure) {
    flushSync(() => {
      setStatus(next);
      if (returnsToTime(next)) onReturn();
    });
    alert.current?.focus();
  }

  // Continue clears what the time step put right, and never a failed check.
  function enterDetails() {
    if (returnsToTime(failure)) setStatus('idle');
    else if (failure === 'captcha' && challenge.token === '') challenge.retry();
  }

  const onSubmit = challenge.onSubmit(
    (data, token) => {
      if (picked !== null) void request(picked, data, token);
    },
    () => {
      if (picked === null) return false;
      setStatus('idle');
      return true;
    },
  );

  async function request(slot: number, data: FormData, token: string) {
    setStatus('pending');
    const body: BookingRequest = {
      slot: new Date(slot).toISOString(),
      name: text(data, 'name'),
      email: text(data, 'email'),
      company: text(data, 'company') || undefined,
      topic: text(data, 'topic'),
      timeZone: zone,
      locale,
      consent: true,
      turnstileToken: token,
      website: text(data, 'website'),
      attribution: await attribution(),
      surface: 'page',
    };
    const outcome = await submitBooking(body);
    challenge.retry();
    if (outcome.kind === 'pending') {
      setHeld({
        request: body,
        label: formatSlotLabel(locale, outcome.start, zone),
      });
      setStatus('idle');
      track('book_request');
      return;
    }
    const next = pageFailureOf(outcome);
    fail(next);
    if (returnsToTime(next)) {
      // Keep the typed details and the old list if the refresh itself fails.
      const fresh = await bookAvailability();
      if (fresh.status === 'ok') onList(fresh);
    }
  }

  return {
    held,
    challenge,
    onSubmit,
    enterDetails,
    alert,
    failure,
    alertStep,
    pending: status === 'pending',
  };
}
