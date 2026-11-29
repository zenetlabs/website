import { useId } from 'react';
import { BookingWhen } from '@/components/booking-when';
import { PRIMARY_BUTTON, TEXT_LINK } from '@/components/ui';
import type { ChatCopy } from '@/content/types';
import type { ReadBack } from '@/lib/chat-events';
import type { Locale } from '@/lib/i18n';
import { pagePath } from '@/lib/page-registry';
import { formatSlotLabel } from '@/lib/slot-format';

// The details the assistant was given, shown back by the website (never the
// model's words) with the consent line and one button: pressing it is the
// consent, and only it holds the time. `button` is null once this read-back is
// replaced, refused or held.
export function ReadBackBlock({
  details,
  copy,
  format,
  locale,
  zone,
  button,
  onHold,
}: {
  details: ReadBack;
  copy: ChatCopy['readBack'];
  format: string;
  locale: Locale;
  zone: string;
  button: 'idle' | 'holding' | null;
  onHold: () => void;
}) {
  const titleId = useId();
  const [before, after = ''] = copy.consent.split('{privacyLink}');
  const rows = [
    { label: copy.name, value: details.name },
    { label: copy.email, value: details.email },
    ...(details.company === null
      ? []
      : [{ label: copy.company, value: details.company }]),
  ];
  return (
    <section
      aria-labelledby={titleId}
      className="chat-draft"
      data-chat-read-back
    >
      <h3 id={titleId} className="text-ui-s font-semibold">
        {copy.title}
      </h3>
      <BookingWhen
        label={copy.when}
        primary={formatSlotLabel(locale, Date.parse(details.slot), zone)}
        secondary={format}
      />
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-ui-s">
        {rows.map((row) => (
          <div key={row.label} className="contents">
            <dt className="text-fg-soft">{row.label}</dt>
            <dd className="font-semibold [overflow-wrap:anywhere]">
              {row.value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-ui-s text-fg-soft">
        {before}
        <a href={pagePath(locale, 'privacy')} className={TEXT_LINK}>
          {copy.privacyLink}
        </a>
        {after}
      </p>
      {button === null ? null : (
        <button
          type="button"
          onClick={onHold}
          disabled={button === 'holding'}
          className={`${PRIMARY_BUTTON} justify-self-start`}
        >
          {button === 'holding' ? copy.holding : copy.confirm}
        </button>
      )}
    </section>
  );
}
