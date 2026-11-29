import { describe, expect, it } from 'vitest';
import { contactDeps } from '@/lib/contact-deps';
import { messageParam } from '@/lib/contact-message';
import { bookingHref } from '@/lib/nav';
import { parseSearch, stringifySearch } from '@/lib/search-codec';
import { confirmUrl } from '@/server/booking-emails';

const TOKEN = `00000000-0000-4000-8000-000000000000.${'A'.repeat(43)}`;

// Every URL the site emits for the booking door, as the router reads it back:
// SSR rebuilds the location and answers 307 when the query is not already in
// this form.
const CANONICAL = [
  '?door=book',
  '?door=book&slot=1794211200000',
  '?door=book&tz=Europe%2FMadrid',
  '?door=book&tz=America%2FArgentina%2FBuenos_Aires',
  '?door=book&tz=Etc%2FGMT%2B3',
  `?confirm=${TOKEN}&door=book`,
  `?confirm=${TOKEN}&door=book&outcome=booked`,
  '?door=book&message=Hola+Holded',
  '?door=book&message=1.50',
  '?utm_source=news&utm_medium=email&gclid=abc&door=book',
  '?slot=1794211200000&tz=Asia%2FTokyo&utm_source=x&gclid=y&door=book',
];

describe('the booking door query', () => {
  it.each(CANONICAL)('round-trips %s unchanged', (query) => {
    expect(stringifySearch(parseSearch(query))).toBe(query);
  });

  it('reads the door, a slot as a number and the token as text', () => {
    const parsed = parseSearch(
      `?confirm=${TOKEN}&door=book&slot=1794211200000`,
    );
    expect(parsed).toEqual({
      confirm: TOKEN,
      door: 'book',
      slot: 1794211200000,
    });
    expect(contactDeps(parsed, true).door).toBe('book');
  });

  it('keeps the message behind the open book door', () => {
    const parsed = parseSearch('?door=book&message=Hola+Holded');
    expect(contactDeps(parsed, true).door).toBe('book');
    expect(messageParam(parsed)).toBe('Hola Holded');
  });

  it('emits links already in that form', () => {
    for (const href of [
      bookingHref('en'),
      bookingHref('es', 1794211200000),
      confirmUrl('', 'es', TOKEN),
    ]) {
      const query = href.slice(href.indexOf('?'));
      expect(stringifySearch(parseSearch(query))).toBe(query);
    }
  });
});
