import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BookingIsland, BookingWaiting } from '@/components/booking-island';
import { bookPage as en } from '@/content/en/book';
import { slotsCopy } from '@/content/en/slots';
import type { BookingData } from '@/lib/booking-load';
import { contactDoorAsk } from '@/lib/contact-door';

const loadBooking = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({ hydrated: true, server: false }));

// The tool itself is covered by contact-booking.test; here it is a marker.
vi.mock('@/components/contact-booking', () => ({
  ContactBooking: ({ data }: { data: BookingData }) => (
    <p data-booking="open">Tool {data.diagnostic}</p>
  ),
}));
vi.mock('@tanstack/react-start', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-start')>()),
  createIsomorphicFn: () => ({
    server: (server: (...args: unknown[]) => unknown) => ({
      client:
        (client: (...args: unknown[]) => unknown) =>
        (...args: unknown[]) =>
          (state.server ? server : client)(...args),
    }),
  }),
}));
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useHydrated: () => state.hydrated,
}));
vi.mock('@/lib/booking-load', () => ({ loadBooking }));

const DATA: BookingData = {
  copy: en,
  availability: { status: 'unavailable' },
  confirmation: null,
  diagnostic: 'S$4,000',
};

function island(data: BookingData | null) {
  return (
    <BookingIsland
      locale="en"
      data={data}
      copy={slotsCopy}
      slot={null}
      tz={null}
    />
  );
}

beforeEach(() => {
  loadBooking.mockReset();
  state.server = false;
});

describe('BookingIsland', () => {
  it('renders the tool with the URL door data, loading nothing', async () => {
    render(island(DATA));
    expect(await screen.findByText('Tool S$4,000')).toBeInTheDocument();
    expect(screen.queryByText(slotsCopy.seeAvailable)).toBeNull();
    expect(loadBooking).not.toHaveBeenCalled();
  });

  it('shows the waiting card, then the tool, when the door opens in the page', async () => {
    let resolve: (data: BookingData) => void = () => {};
    loadBooking.mockReturnValue(
      new Promise<BookingData>((done) => {
        resolve = done;
      }),
    );
    const { rerender } = render(island(null));
    expect(screen.getByText(slotsCopy.seeAvailable)).toBeInTheDocument();
    rerender(island(null));
    await act(async () => resolve({ ...DATA, diagnostic: 'S$5,000' }));
    expect(await screen.findByText('Tool S$5,000')).toBeInTheDocument();
    expect(loadBooking).toHaveBeenCalledTimes(1);
    expect(loadBooking).toHaveBeenCalledWith('en');
  });

  it('keeps its own times when the URL later carries the door', async () => {
    loadBooking.mockResolvedValue({ ...DATA, diagnostic: 'S$5,000' });
    const view = await act(async () => render(island(null)));
    expect(screen.getByText('Tool S$5,000')).toBeInTheDocument();
    view.rerender(island(DATA));
    expect(screen.getByText('Tool S$5,000')).toBeInTheDocument();
    expect(loadBooking).toHaveBeenCalledTimes(1);
  });

  it('keeps the tool when a push to the plain page drops the loader data', async () => {
    const view = render(island(DATA));
    expect(await screen.findByText('Tool S$4,000')).toBeInTheDocument();
    view.rerender(island(null));
    expect(screen.getByText('Tool S$4,000')).toBeInTheDocument();
    expect(loadBooking).not.toHaveBeenCalled();
  });

  it('takes fresh loader data over what it kept', async () => {
    const view = render(island(DATA));
    expect(await screen.findByText('Tool S$4,000')).toBeInTheDocument();
    view.rerender(island({ ...DATA, diagnostic: 'S$6,000' }));
    expect(await screen.findByText('Tool S$6,000')).toBeInTheDocument();
  });

  it('starts nothing on the server and renders the waiting card', () => {
    state.server = true;
    render(island(null));
    expect(screen.getByText(slotsCopy.seeAvailable)).toBeInTheDocument();
    expect(loadBooking).not.toHaveBeenCalled();
  });

  it('falls back to the waiting card when the times fail to load', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    loadBooking.mockRejectedValue(new Error('offline'));
    await act(async () => render(island(null)));
    expect(screen.getByText(slotsCopy.seeAvailable)).toBeInTheDocument();
  });
});

describe('BookingWaiting', () => {
  it('is the door before its tool: one ink link to the door URL and the message door', () => {
    const { container } = render(
      <BookingWaiting locale="es" copy={slotsCopy} />,
    );
    const root = container.querySelector('[data-booking]');
    expect(root?.getAttribute('data-booking')).toBe('waiting');
    const cta = screen.getByRole('link', { name: slotsCopy.seeAvailable });
    expect(cta).toHaveAttribute('href', '/es/contacto?door=book');
    expect(cta).toHaveAttribute('data-cta', 'contact_book');
    expect(container.querySelectorAll('.bg-cta')).toHaveLength(1);
    expect(
      screen.getByRole('link', { name: slotsCopy.message }),
    ).toHaveAttribute('href', '#door-message');
  });

  it('opens the book door in place on a plain click on the contact page', () => {
    window.history.pushState({}, '', '/contact');
    render(<BookingWaiting locale="en" copy={slotsCopy} />);
    const before = contactDoorAsk().count;
    const link = screen.getByRole('link', { name: slotsCopy.seeAvailable });
    expect(fireEvent.click(link, { ctrlKey: true })).toBe(true);
    expect(fireEvent.click(link)).toBe(false);
    expect(contactDoorAsk()).toEqual({ count: before + 1, door: 'book' });
  });

  it('loads the page once the tool has failed', () => {
    window.history.pushState({}, '', '/contact');
    render(<BookingWaiting locale="en" copy={slotsCopy} reload />);
    const before = contactDoorAsk().count;
    const link = screen.getByRole('link', { name: slotsCopy.seeAvailable });
    link.addEventListener('click', (event) => event.preventDefault());
    fireEvent.click(link);
    expect(contactDoorAsk().count).toBe(before);
  });
});
