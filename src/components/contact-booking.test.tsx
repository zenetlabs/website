import { fireEvent, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContactBooking } from '@/components/contact-booking';
import { BOOKING_RULES } from '@/content/booking-rules';
import { bookPage as en } from '@/content/en/book';
import { bookConfirm as enConfirm } from '@/content/en/book-confirm';
import { slotsCopy } from '@/content/en/slots';
import type { BookAvailability } from '@/lib/booking-calendar';
import type { BookingData } from '@/lib/booking-load';
import { CONFIRM_STATES, type ConfirmView } from '@/lib/confirm-view';
import { contactDoorAsk } from '@/lib/contact-door';
import { bookingCalendar, candidateSlots } from '@/server/booking-slots';

const state = vi.hoisted(() => ({ hydrated: true }));
type NavigateOptions = {
  search: (previous: Record<string, unknown>) => Record<string, unknown>;
  replace: boolean;
  resetScroll: boolean;
};
const navigate = vi.hoisted(() => vi.fn<(options: NavigateOptions) => void>());

// The server's calendar, so the grid renders in place as on the server.
vi.mock('@tanstack/react-start', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-start')>()),
  createIsomorphicFn: () => ({
    server: (server: () => unknown) => ({ client: () => server }),
  }),
}));
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useRouter: () => ({ navigate }),
  useRouteContext: ({
    select,
  }: {
    select: (context: { locale: string }) => unknown;
  }) => select({ locale: 'en' }),
  useHydrated: () => state.hydrated,
}));
vi.mock('@/lib/booking-client', () => ({ submitBooking: vi.fn() }));
vi.mock('@/lib/lead-client', () => ({ attribution: vi.fn() }));
vi.mock('@marsidev/react-turnstile', () => ({ Turnstile: () => null }));

const FROM = Date.UTC(2027, 0, 12, 0);
const SLOTS = candidateSlots(BOOKING_RULES, FROM, FROM + 2 * 86_400_000);
const CALENDAR = bookingCalendar(BOOKING_RULES, Date.UTC(2027, 0, 4, 8));
const PICKED = Date.UTC(2027, 0, 12, 9);
const TOKEN = `0b3c5f4e-1111-4222-8333-444455556666.${'a'.repeat(43)}`;

const OPEN: BookingData = {
  copy: en,
  availability: { status: 'ok', slots: SLOTS, calendar: CALENDAR },
  confirmation: null,
  diagnostic: 'S$4,000',
};

function confirmView(state: ConfirmView['state']): ConfirmView {
  if (state === 'invalid') return { state };
  return {
    state,
    start: PICKED,
    end: PICKED + 1_800_000,
    timeZone: 'Asia/Singapore',
    masked: 'a•••@example.com',
    expiresAt: Date.UTC(2027, 0, 12, 8, 30),
    method: 'booking',
  };
}

function tool(data: BookingData, slot: number | null = null) {
  return (
    <ContactBooking
      locale="en"
      data={data}
      copy={slotsCopy}
      slot={slot}
      tz="Asia/Singapore"
    />
  );
}

function server(data: BookingData, slot: number | null = null) {
  const container = document.createElement('div');
  container.innerHTML = renderToString(tool(data, slot));
  return container;
}

// The page's ink controls: the filled CTA class.
function inkControls(container: HTMLElement) {
  return container.querySelectorAll('.bg-cta');
}

beforeEach(() => {
  state.hydrated = true;
  navigate.mockReset();
});

describe('ContactBooking on the server', () => {
  it('renders the open tool: person, the four facts, the calendar and one ink primary', () => {
    const container = server(OPEN);
    const root = container.querySelector('[data-booking]');
    expect(root?.getAttribute('data-booking')).toBe('open');
    expect(container.querySelector('[data-booking-person]')).not.toBeNull();
    const facts = [...container.querySelectorAll('.facts dt')].map(
      (term) => term.textContent,
    );
    expect(facts).toEqual(en.facts.map((fact) => fact.label));
    expect(container.textContent).toContain('S$4,000');
    expect(container.querySelector('table')).not.toBeNull();
    expect(
      container.querySelectorAll('[data-booking-step][data-current] .bg-cta'),
    ).toHaveLength(1);
    expect(
      container.querySelector('[data-booking-step="time"] .facts'),
    ).not.toBeNull();
    const forms = [...container.querySelectorAll('form')];
    expect(forms.map((form) => form.getAttribute('aria-label'))).toEqual([
      null,
      en.form.label,
    ]);
  });

  it('marks the next step and shortens where for phones, keeping both in the DOM', () => {
    const container = server(OPEN);
    const rows = [...container.querySelectorAll('.facts > div')];
    expect(rows.map((row) => row.getAttribute('data-phone'))).toEqual([
      null,
      null,
      null,
      'hidden',
    ]);
    const where = rows[1]?.querySelector('dd');
    expect(where?.querySelector('.md\\:hidden')?.textContent).toBe(
      'Google Meet',
    );
    expect(where?.textContent).toContain(en.facts[1]?.value);
  });

  it('sends the no-JS zone form to the contact page with the door first', () => {
    const container = server(OPEN);
    const zone = container.querySelector('form[method="get"]');
    expect(zone?.getAttribute('action')).toBe('/contact');
    const names = [...(zone?.querySelectorAll('[name]') ?? [])].map((field) =>
      field.getAttribute('name'),
    );
    expect(names).toEqual(['door', 'tz']);
    expect(zone?.querySelector('input[name="door"]')).toHaveValue('book');
  });

  it('picks the slot the URL asks for', () => {
    const container = server(OPEN, PICKED);
    const picked = container.querySelector<HTMLInputElement>(
      `input[type="radio"][value="${new Date(PICKED).toISOString()}"]`,
    );
    expect(picked?.checked).toBe(true);
    const details = container.querySelector(
      'fieldset[data-booking-step="details"]',
    );
    expect(details).toHaveAttribute('data-current');
    expect(
      container.querySelector('fieldset[data-booking-step="time"]'),
    ).not.toHaveAttribute('data-current');
    expect(
      [...container.querySelectorAll('button')].map(
        (button) => button.textContent,
      ),
    ).not.toContain(en.picker.next);
  });

  const NO_TIMES: [string, BookAvailability, string][] = [
    ['unavailable', { status: 'unavailable' }, en.unavailable.title],
    ['empty', { status: 'ok', slots: [], calendar: CALENDAR }, en.empty.title],
  ];

  it.each(NO_TIMES)(
    'says why there are no times when %s, with no second form',
    (_label, availability, title) => {
      const container = server({ ...OPEN, availability });
      expect(
        container.querySelector('[data-booking]')?.getAttribute('data-booking'),
      ).toBe('unavailable');
      expect(container.querySelector('h2')?.textContent).toBe(title);
      expect(container.querySelector('form')).toBeNull();
      expect(
        container.querySelector('a[href="#door-message"]')?.textContent,
      ).toBe(slotsCopy.message);
      expect(container.querySelector('a[href^="mailto:"]')).not.toBeNull();
    },
  );

  it.each(CONFIRM_STATES)('renders the confirm view for %s', (confirmState) => {
    const container = server({
      ...OPEN,
      availability: { status: 'unavailable' },
      confirmation: {
        token: TOKEN,
        outcome: null,
        view: confirmView(confirmState),
        copy: enConfirm,
      },
    });
    expect(
      container.querySelector('[data-booking]')?.getAttribute('data-booking'),
    ).toBe('confirm');
    expect(container.querySelector('[data-confirm-state]')).not.toBeNull();
    expect(inkControls(container).length).toBeLessThanOrEqual(1);
    expect(container.querySelector('table')).toBeNull();
  });
});

describe('ContactBooking in the browser', () => {
  const NONE: BookingData = {
    ...OPEN,
    availability: { status: 'unavailable' },
  };

  it('opens the message door on a plain click of the unavailable link', () => {
    render(tool(NONE));
    const before = contactDoorAsk().count;
    const link = screen.getByRole('link', { name: slotsCopy.message });
    expect(fireEvent.click(link)).toBe(false);
    expect(contactDoorAsk()).toEqual({ count: before + 1, door: 'message' });
  });

  it('leaves a modified click, and any click before hydration, to the browser', () => {
    render(tool(NONE));
    const before = contactDoorAsk().count;
    const link = screen.getByRole('link', { name: slotsCopy.message });
    expect(fireEvent.click(link, { metaKey: true })).toBe(true);
    state.hydrated = false;
    render(tool(NONE));
    const [, second] = screen.getAllByRole('link', { name: slotsCopy.message });
    if (!second) throw new Error('missing link');
    expect(fireEvent.click(second)).toBe(true);
    expect(contactDoorAsk().count).toBe(before);
  });

  it('changes only the zone in the URL, keeping whatever door it had', () => {
    render(tool(OPEN));
    fireEvent.change(screen.getByLabelText(en.zone.label), {
      target: { value: 'Europe/Madrid' },
    });
    expect(navigate).toHaveBeenCalledTimes(1);
    const [options] = navigate.mock.calls[0] ?? [];
    if (!options) throw new Error('no navigation');
    expect(options).toMatchObject({ replace: true, resetScroll: false });
    expect(options.search({ slot: 1 })).toEqual({
      slot: 1,
      tz: 'Europe/Madrid',
    });
    expect(options.search({ door: 'book', tz: 'UTC' })).toEqual({
      door: 'book',
      tz: 'Europe/Madrid',
    });
  });
});
