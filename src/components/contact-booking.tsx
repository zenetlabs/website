import { useRouter } from '@tanstack/react-router';
import { useSyncExternalStore } from 'react';
import { BOOKING_CARD } from '@/components/booking-card';
import { BookingConfirm } from '@/components/booking-confirm';
import { BookingForm } from '@/components/booking-form';
import { BookingPerson } from '@/components/booking-person';
import { MessageDoorLink } from '@/components/message-door-link';
import { FactList } from '@/components/plain-hero';
import { H3, LEAD, TEXT_LINK } from '@/components/ui';
import { ZoneSelect } from '@/components/zone-select';
import { DEFAULT_ZONE } from '@/content/booking-rules';
import type { DeskCopy } from '@/content/types';
import type { BookingData } from '@/lib/booking-load';
import { detectedZone } from '@/lib/browser-zone';
import type { Locale } from '@/lib/i18n';
import { pagePath } from '@/lib/page-registry';
import { PUBLIC_EMAIL } from '@/lib/site';
import { canonicalZone } from '@/lib/slots';
import { zoneLabel } from '@/lib/zone-label';

// Below md the card shows duration, where and cost in one line.
function phoneFact(fact: { id: string; value: string }) {
  if (fact.id === 'next') return { hidden: true };
  if (fact.id === 'where') return { short: fact.value.split('.')[0] };
  return undefined;
}

function noSubscription() {
  return () => {};
}

// The contact page's booking door: the emailed link's confirm view, the
// calendar and the details form, or why there are no times (with the message
// door one click away). Lazy in the browser; the server renders it in place
// for `?door=book`.
export function ContactBooking({
  locale,
  data,
  copy: slots,
  slot,
  tz,
}: {
  locale: Locale;
  data: BookingData;
  copy: DeskCopy['slots'];
  slot: number | null;
  tz: string | null;
}) {
  const { copy, availability, confirmation, diagnostic } = data;
  const router = useRouter();
  const detected = useSyncExternalStore(
    noSubscription,
    detectedZone,
    () => null,
  );
  const requested = tz === null ? null : canonicalZone(tz);
  const serverZone = requested ?? DEFAULT_ZONE[locale];
  const zone = requested ?? detected ?? serverZone;

  if (confirmation) {
    return (
      <div data-booking="confirm" className={BOOKING_CARD}>
        <BookingConfirm
          confirm={confirmation.copy}
          zones={copy.zone}
          locale={locale}
          token={confirmation.token}
          outcome={confirmation.outcome}
          view={confirmation.view}
        />
      </div>
    );
  }

  if (availability.status !== 'ok' || availability.slots.length === 0) {
    const fallback =
      availability.status === 'ok' ? copy.empty : copy.unavailable;
    return (
      <div data-booking="unavailable" className={`${BOOKING_CARD} grid gap-4`}>
        <h2 className={H3}>{fallback.title}</h2>
        <p className={LEAD}>{fallback.text}</p>
        <p>
          <MessageDoorLink className={TEXT_LINK}>
            {slots.message}
          </MessageDoorLink>
        </p>
        <p>
          {copy.contactMail}{' '}
          <a href={`mailto:${PUBLIC_EMAIL}`} className={TEXT_LINK}>
            {PUBLIC_EMAIL}
          </a>
        </p>
      </div>
    );
  }

  return (
    <div data-booking="open" className={`${BOOKING_CARD} grid gap-6`}>
      <BookingPerson locale={locale} />
      <FactList
        facts={copy.facts.map((fact) => ({
          ...fact,
          value: fact.value.replace('{diagnostic}', diagnostic),
          phone: phoneFact(fact),
        }))}
      />
      <div className="book-head">
        <div>
          <h2 className={H3}>{copy.picker.legend}</h2>
          <p className="mt-1 text-ui-s text-muted-fg">
            {copy.zone.legend.replace('{zone}', zoneLabel(copy.zone, zone))}
          </p>
        </div>
        <ZoneSelect
          zone={zone}
          action={pagePath(locale, 'contact')}
          hidden={{ door: 'book' }}
          copy={copy.zone}
          // Only the zone: a door opened in the page already holds its times,
          // and `door` in the URL would load them again. Without JavaScript the
          // form sends `door=book`.
          onChange={(next) =>
            router.navigate({
              from: '/{-$locale}/contact',
              to: '.',
              search: (previous) => ({ ...previous, tz: next }),
              replace: true,
              resetScroll: false,
            })
          }
        />
      </div>
      <BookingForm
        copy={copy}
        locale={locale}
        zone={zone}
        serverZone={serverZone}
        slots={availability.slots}
        calendar={availability.calendar}
        preselect={slot}
      />
    </div>
  );
}
