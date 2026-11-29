import { useId } from 'react';
import { CONTROL } from '@/components/form-parts';
import { BOOKING_TIME_ZONES } from '@/content/booking-rules';
import type { BookPageContent } from '@/content/types';
import { curatedZone, zoneLabel } from '@/lib/zone-label';

export function ZoneSelect({
  zone,
  action,
  hidden,
  copy,
  onChange,
}: {
  zone: string;
  action: string;
  hidden: Readonly<Record<string, string>>;
  copy: BookPageContent['zone'];
  onChange: (zone: string) => void;
}) {
  const id = useId();
  const options: string[] =
    curatedZone(zone) === undefined
      ? [zone, ...BOOKING_TIME_ZONES]
      : [...BOOKING_TIME_ZONES];
  return (
    <form
      method="get"
      action={action}
      className="flex flex-wrap items-end gap-3"
    >
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <div className="flex items-center gap-3 md:grid md:gap-1.5">
        <label htmlFor={id} className="shrink-0 text-ui-m font-medium text-fg">
          {copy.label}
        </label>
        <select
          id={id}
          name="tz"
          value={zone}
          onChange={(event) => onChange(event.currentTarget.value)}
          className={`${CONTROL} min-w-0 flex-1 sm:w-72 md:flex-none`}
        >
          {options.map((option) => (
            <option key={option} value={option}>
              {zoneLabel(copy, option)}
            </option>
          ))}
        </select>
      </div>
      <noscript>
        <button
          type="submit"
          className="min-h-12 rounded-input border border-fg px-4 text-ui-m font-medium text-fg"
        >
          {copy.show}
        </button>
      </noscript>
    </form>
  );
}
