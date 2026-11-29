import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BookingForm } from '@/components/booking-form';
import { BOOKING_RULES } from '@/content/booking-rules';
import { bookPage as en } from '@/content/en/book';
import { bookPage as es } from '@/content/es/book';
import { bookingCalendar, candidateSlots } from '@/server/booking-slots';

const state = vi.hoisted(() => ({ hydrated: true }));
const submitBooking = vi.hoisted(() => vi.fn());
const track = vi.hoisted(() => vi.fn());
const attribution = vi.hoisted(() => vi.fn());
const fetchBookAvailability = vi.hoisted(() => vi.fn());
const ATTRIBUTION = {
  landing: '/contact?door=book&utm_source=news',
  referrer: '',
  page: '/contact',
};

const widget = vi.hoisted(() => ({ solve: () => {}, fail: () => {} }));
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useRouteContext: ({
    select,
  }: {
    select: (context: { locale: string }) => unknown;
  }) => select({ locale: 'en' }),
  useHydrated: () => state.hydrated,
}));
vi.mock('@/lib/booking-client', () => ({ submitBooking }));
vi.mock('@/lib/book-availability', () => ({
  bookAvailability: fetchBookAvailability,
}));
vi.mock('@/lib/lead-client', () => ({ attribution }));
vi.mock('@/lib/track', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/track')>()),
  track,
}));
// The real widget is an iframe a disabled fieldset cannot reach: `widget`
// answers from outside the DOM while the form is locked.
vi.mock('@marsidev/react-turnstile', () => ({
  Turnstile: ({
    onSuccess,
    onError,
  }: {
    onSuccess: (token: string) => void;
    onError: () => void;
  }) => {
    widget.solve = () => onSuccess('tok_1');
    widget.fail = onError;
    return (
      <>
        <button type="button" onClick={() => onSuccess('tok_1')}>
          solve challenge
        </button>
        <button type="button" onClick={onError}>
          break challenge
        </button>
      </>
    );
  },
}));

const FROM = Date.UTC(2027, 0, 12, 0);
const SLOTS = candidateSlots(BOOKING_RULES, FROM, FROM + 2 * 86_400_000);
const CALENDAR = bookingCalendar(BOOKING_RULES, Date.UTC(2027, 0, 4, 8));
const SLOT = SLOTS.find((slot) => slot.start === Date.UTC(2027, 0, 12, 9));
const ISO = '2027-01-12T09:00:00.000Z';

function renderForm(
  locale: 'en' | 'es' = 'en',
  preselect: number | null = null,
) {
  return render(
    <BookingForm
      copy={locale === 'en' ? en : es}
      locale={locale}
      zone="Asia/Singapore"
      serverZone="Asia/Singapore"
      slots={SLOTS}
      calendar={CALENDAR}
      preselect={preselect}
      facts={<p>facts</p>}
      zoneSelect={<p>zone select</p>}
    />,
  );
}

function step(name: 'time' | 'details') {
  const found = document.querySelector(`fieldset[data-booking-step="${name}"]`);
  if (!found) throw new Error(`no ${name} step`);
  return found;
}

async function toDetails(
  user: ReturnType<typeof userEvent.setup>,
  locale: 'en' | 'es' = 'en',
) {
  await user.click(
    screen.getByRole('button', {
      name: locale === 'en' ? en.picker.next : es.picker.next,
    }),
  );
}

async function pick(user: ReturnType<typeof userEvent.setup>, time: string) {
  const [first] = await screen.findAllByRole('radio', { name: time });
  if (!first) throw new Error(`no slot at ${time}`);
  await user.click(first);
}

async function fillIn(user: ReturnType<typeof userEvent.setup>) {
  await pick(user, '5:00 pm');
  await toDetails(user);
  await user.type(screen.getByLabelText('Name'), 'Ada Lovelace');
  await user.type(
    screen.getByLabelText('Email (the confirmation link goes here)'),
    'ada@example.com',
  );
  await user.type(
    screen.getByLabelText('What would you like to talk about?'),
    'Automate our inbox triage.',
  );
  await user.click(screen.getByRole('checkbox'));
  await user.click(await screen.findByText('solve challenge'));
}

const scrollIntoView = vi.spyOn(window.HTMLElement.prototype, 'scrollIntoView');

afterAll(() => scrollIntoView.mockRestore());

beforeEach(() => {
  scrollIntoView.mockReset();
  state.hydrated = true;
  submitBooking.mockReset();
  track.mockReset();
  attribution.mockReset();
  fetchBookAvailability.mockReset();
  fetchBookAvailability.mockResolvedValue({ status: 'unavailable' });
  attribution.mockResolvedValue(ATTRIBUTION);
});

describe('BookingForm', () => {
  it('has a slot picker, a summary of the chosen time and labelled fields', async () => {
    const user = userEvent.setup();
    renderForm();
    expect(SLOT).toBeDefined();
    expect(screen.getByText(en.picker.none)).toBeInTheDocument();
    await pick(user, '5:00 pm');
    expect(screen.getByText('Tuesday 12 January, 5:00 pm')).toBeInTheDocument();
    expect(screen.getAllByText('Times in Singapore')).toHaveLength(2);
    expect(screen.getByLabelText('Name')).toBeRequired();
    expect(
      screen.getByLabelText('Email (the confirmation link goes here)'),
    ).toHaveAttribute('type', 'email');
    expect(
      screen.getByLabelText('What would you like to talk about?'),
    ).toHaveAttribute('minlength', '10');
    expect(
      screen.getByRole('link', { name: 'privacy policy' }),
    ).toHaveAttribute('href', '/privacy');
    expect(screen.getByRole('checkbox').closest('label')).toHaveTextContent(
      'including a Google Calendar event with my email address',
    );
  });

  it('disables everything until hydrated; then a submit waits for Turnstile, saying so', async () => {
    state.hydrated = false;
    const { unmount } = renderForm();
    expect(screen.getByLabelText('Name')).toBeDisabled();
    unmount();
    state.hydrated = true;
    submitBooking.mockResolvedValue({ kind: 'rejected', reason: 'limit' });
    const user = userEvent.setup();
    renderForm();
    const submit = screen.getByRole('button', { name: 'Request this time' });
    expect(submit).toBeEnabled();
    expect(screen.queryByText('solve challenge')).not.toBeInTheDocument();
    await pick(user, '5:00 pm');
    await toDetails(user);
    await user.type(screen.getByLabelText('Name'), 'Ada Lovelace');
    await user.type(
      screen.getByLabelText('Email (the confirmation link goes here)'),
      'ada@example.com',
    );
    await user.type(
      screen.getByLabelText('What would you like to talk about?'),
      'Automate our inbox triage.',
    );
    await user.click(screen.getByRole('checkbox'));
    await user.click(submit);
    expect(
      screen.getByRole('button', { name: "Checking you're not a bot…" }),
    ).toHaveAttribute('aria-busy', 'true');
    expect(submitBooking).not.toHaveBeenCalled();
    act(() => widget.solve());
    await waitFor(() =>
      expect(submitBooking).toHaveBeenCalledWith(
        expect.objectContaining({ slot: ISO, turnstileToken: 'tok_1' }),
      ),
    );
  });

  it('asks for a time first when Continue is pressed with none picked', async () => {
    const user = userEvent.setup();
    renderForm();
    await screen.findAllByRole('radio', { hidden: true });
    await toDetails(user);
    expect(screen.getByRole('alert')).toHaveTextContent(en.picker.required);
    expect(document.activeElement).toHaveAttribute('name', 'slot');
    expect(document.activeElement?.closest('[data-day]')).not.toHaveAttribute(
      'hidden',
    );
    expect(step('time')).toHaveAttribute('data-current');
    expect(step('details')).not.toHaveAttribute('data-current');
    expect(submitBooking).not.toHaveBeenCalled();
  });

  it('locks the form while a press waits for Turnstile; a failed check then focuses the alert', async () => {
    const user = userEvent.setup();
    renderForm();
    await pick(user, '5:00 pm');
    await toDetails(user);
    await user.type(screen.getByLabelText('Name'), 'Ada Lovelace');
    await user.type(
      screen.getByLabelText('Email (the confirmation link goes here)'),
      'ada@example.com',
    );
    await user.type(
      screen.getByLabelText('What would you like to talk about?'),
      'Automate our inbox triage.',
    );
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Request this time' }));
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(screen.getByLabelText('Name')).toBeDisabled();
    expect(
      screen.getByText("Checking you're not a bot…", {
        selector: '[role="status"]',
      }),
    ).toBeInTheDocument();
    act(() => widget.fail());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The security check failed.');
    expect(alert).toHaveFocus();
    expect(submitBooking).not.toHaveBeenCalled();
  });

  it('posts the full payload with consent, zone, locale and attribution', async () => {
    submitBooking.mockResolvedValue({ kind: 'rejected', reason: 'limit' });
    const user = userEvent.setup();
    renderForm();
    await fillIn(user);
    await user.click(screen.getByRole('button', { name: 'Request this time' }));
    await waitFor(() => expect(submitBooking).toHaveBeenCalledTimes(1));
    expect(submitBooking).toHaveBeenCalledWith({
      slot: ISO,
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      company: undefined,
      topic: 'Automate our inbox triage.',
      timeZone: 'Asia/Singapore',
      locale: 'en',
      consent: true,
      turnstileToken: 'tok_1',
      website: '',
      attribution: ATTRIBUTION,
      surface: 'page',
    });
  });

  it('shows the pending panel, focuses its heading and tracks only the request', async () => {
    submitBooking.mockResolvedValue({
      kind: 'pending',
      start: Date.parse(ISO),
      end: Date.parse(ISO) + 1_800_000,
      expiresAt: Date.parse(ISO) - 86_400_000,
      resent: false,
    });
    const user = userEvent.setup();
    renderForm();
    await fillIn(user);
    await user.click(screen.getByRole('button', { name: 'Request this time' }));
    const heading = await screen.findByRole('heading', {
      name: 'Check your inbox',
    });
    expect(heading).toHaveFocus();
    expect(
      screen.getByText(
        "We're keeping Tuesday 12 January, 5:00 pm for you for 30 minutes and have sent a link to ada@example.com. Open it and press Confirm to book the call.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/check your spam folder/)).toBeInTheDocument();
    expect(screen.getByText(/Wrong address\?/)).toBeInTheDocument();
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith('book_request');
  });

  it('resends with a fresh token, then reports the cooldown, and never extends anything itself', async () => {
    const pending = {
      kind: 'pending',
      start: Date.parse(ISO),
      end: Date.parse(ISO) + 1_800_000,
      expiresAt: Date.parse(ISO) - 86_400_000,
    };
    submitBooking
      .mockResolvedValueOnce({ ...pending, resent: false })
      .mockResolvedValueOnce({ ...pending, resent: true })
      .mockResolvedValueOnce({ ...pending, resent: false });
    const user = userEvent.setup();
    renderForm();
    await fillIn(user);
    await user.click(screen.getByRole('button', { name: 'Request this time' }));
    const resend = await screen.findByRole('button', {
      name: 'Send the email again',
    });
    expect(resend).toBeDisabled();
    await user.click(await screen.findByText('solve challenge'));
    await user.click(resend);
    expect(
      await screen.findByText('Sent again. Only the newest link works.'),
    ).toBeInTheDocument();
    expect(submitBooking).toHaveBeenLastCalledWith(
      expect.objectContaining({
        email: 'ada@example.com',
        slot: ISO,
        surface: 'page',
        turnstileToken: 'tok_1',
      }),
    );
    await user.click(await screen.findByText('solve challenge'));
    await user.click(
      screen.getByRole('button', { name: 'Send the email again' }),
    );
    expect(
      await screen.findByText(
        'We sent it less than a minute ago. Check your spam folder.',
      ),
    ).toBeInTheDocument();
    expect(submitBooking).toHaveBeenCalledTimes(3);
  });

  it('writes the pending panel in Spanish', async () => {
    submitBooking.mockResolvedValue({
      kind: 'pending',
      start: Date.parse(ISO),
      end: Date.parse(ISO) + 1_800_000,
      expiresAt: Date.parse(ISO),
      resent: false,
    });
    const user = userEvent.setup();
    renderForm('es');
    await pick(user, '17:00');
    await toDetails(user, 'es');
    await user.type(screen.getByLabelText('Nombre'), 'Ada');
    await user.type(
      screen.getByLabelText(
        'Correo electrónico (aquí llega el enlace para confirmar)',
      ),
      'ada@example.com',
    );
    await user.type(
      screen.getByLabelText('¿De qué te gustaría hablar?'),
      'Automatizar nuestro correo.',
    );
    await user.click(screen.getByRole('checkbox'));
    await user.click(await screen.findByText('solve challenge'));
    await user.click(screen.getByRole('button', { name: 'Pedir esta hora' }));
    expect(
      await screen.findByRole('heading', { name: 'Revisa tu correo' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Te guardamos martes 12 de enero, 17:00/),
    ).toBeInTheDocument();
  });

  it('sends what a bot typed into the honeypot, so the server can answer it', async () => {
    submitBooking.mockResolvedValue({ kind: 'rejected', reason: 'limit' });
    const user = userEvent.setup();
    const { container } = renderForm();
    await fillIn(user);
    const trap = container.querySelector('input[name="website"]');
    if (!(trap instanceof HTMLInputElement)) throw new Error('no honeypot');
    trap.value = 'http://spam.example';
    await user.click(screen.getByRole('button', { name: 'Request this time' }));
    await waitFor(() =>
      expect(submitBooking).toHaveBeenCalledWith(
        expect.objectContaining({ website: 'http://spam.example' }),
      ),
    );
  });

  it('refreshes the list after slot_taken in one request and keeps what was typed', async () => {
    submitBooking.mockResolvedValue({ kind: 'rejected', reason: 'slot_taken' });
    fetchBookAvailability.mockResolvedValue({
      status: 'ok',
      slots: SLOTS.slice(1),
      calendar: CALENDAR,
    });
    const user = userEvent.setup();
    renderForm();
    const before = (await screen.findAllByRole('radio', { hidden: true }))
      .length;
    await fillIn(user);
    await user.click(screen.getByRole('button', { name: 'Request this time' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Someone just took that time.');
    expect(alert).not.toHaveTextContent('hello@zenetlabs.com');
    expect(alert).toHaveFocus();
    await waitFor(() =>
      expect(screen.getAllByRole('radio', { hidden: true })).toHaveLength(
        before - 1,
      ),
    );
    expect(fetchBookAvailability).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Name')).toHaveValue('Ada Lovelace');
    expect(track).not.toHaveBeenCalled();
  });

  it('keeps the form, the list and the typed details when the refresh fails', async () => {
    submitBooking.mockResolvedValue({ kind: 'rejected', reason: 'slot_taken' });
    fetchBookAvailability.mockResolvedValue({ status: 'unavailable' });
    const user = userEvent.setup();
    renderForm();
    const before = (await screen.findAllByRole('radio', { hidden: true }))
      .length;
    await fillIn(user);
    await user.click(screen.getByRole('button', { name: 'Request this time' }));
    await screen.findByRole('alert');
    await waitFor(() => expect(fetchBookAvailability).toHaveBeenCalled());
    expect(screen.getAllByRole('radio', { hidden: true })).toHaveLength(before);
    expect(screen.getByLabelText('Name')).toHaveValue('Ada Lovelace');
    expect(
      screen.getByLabelText('What would you like to talk about?'),
    ).toHaveValue('Automate our inbox triage.');
  });

  it('says the day is full, and refreshes, when the day filled up', async () => {
    submitBooking.mockResolvedValue({ kind: 'rejected', reason: 'day_full' });
    fetchBookAvailability.mockResolvedValue({
      status: 'ok',
      slots: SLOTS,
      calendar: CALENDAR,
    });
    const user = userEvent.setup();
    renderForm();
    await fillIn(user);
    await user.click(screen.getByRole('button', { name: 'Request this time' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That day is now fully booked.',
    );
    await waitFor(() => expect(fetchBookAvailability).toHaveBeenCalledTimes(1));
  });

  it.each([
    [
      { kind: 'rejected', reason: 'invalid_slot' },
      'Someone just took that time.',
      false,
    ],
    [
      { kind: 'rejected', reason: 'limit' },
      "We can't hold another time for this address right now.",
      true,
    ],
    [
      { kind: 'rejected', reason: 'email_not_accepted' },
      'Please use a permanent email address.',
      false,
    ],
    [{ kind: 'failed', error: 'captcha' }, 'The security check failed.', true],
    [
      { kind: 'failed', error: 'rate' },
      'Too many attempts from your connection.',
      true,
    ],
    [
      { kind: 'failed', error: 'unavailable' },
      'We could not send the request.',
      true,
    ],
    [
      { kind: 'failed', error: 'invalid' },
      'We could not send the request.',
      true,
    ],
  ])(
    'maps %j to its alert (mailto fallback: %s)',
    async (outcome, text, mailto) => {
      submitBooking.mockResolvedValue(outcome);
      const user = userEvent.setup();
      renderForm();
      await fillIn(user);
      await user.click(
        screen.getByRole('button', { name: 'Request this time' }),
      );
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(text);
      expect(
        screen.queryAllByRole('link', { name: 'hello@zenetlabs.com' }),
      ).toHaveLength(mailto ? 1 : 0);
      expect(
        screen.getByRole('button', { name: 'Request this time' }),
      ).toBeEnabled();
    },
  );

  it('turns a Turnstile error into the captcha alert', async () => {
    const user = userEvent.setup();
    renderForm();
    await pick(user, '5:00 pm');
    await toDetails(user);
    await user.click(await screen.findByText('break challenge'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The security check failed.',
    );
  });

  it('shows the time step first, with Continue its one ink button and the steps marked', async () => {
    renderForm();
    expect(step('time')).toHaveAttribute('data-current');
    expect(step('details')).not.toHaveAttribute('data-current');
    const inks = step('time').querySelectorAll('.bg-cta');
    expect(inks).toHaveLength(1);
    expect(inks[0]).toHaveTextContent(en.picker.next);
    const list = screen.getByRole('list', { name: en.steps.label });
    const current = list.querySelectorAll('[aria-current="step"]');
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveTextContent(en.steps.time);
    expect(screen.getByRole('group', { name: en.picker.legend })).toBe(
      step('time'),
    );
  });

  it('moves to the details on Continue: heading focused, steps scrolled into view', async () => {
    const user = userEvent.setup();
    renderForm();
    await pick(user, '5:00 pm');
    await toDetails(user);
    expect(step('details')).toHaveAttribute('data-current');
    expect(step('time')).not.toHaveAttribute('data-current');
    expect(
      screen.getByRole('heading', { name: en.form.details }),
    ).toHaveFocus();
    expect(scrollIntoView).toHaveBeenCalledWith({
      block: 'nearest',
      behavior: 'instant',
    });
    const list = screen.getByRole('list', { name: en.steps.label });
    expect(scrollIntoView.mock.contexts[0]).toBe(list);
    expect(list.querySelector('[aria-current="step"]')).toHaveTextContent(
      en.steps.details,
    );
    expect(screen.queryByRole('button', { name: en.picker.next })).toBeNull();
  });

  it('loads Turnstile with the details step, not with the calendar', async () => {
    const user = userEvent.setup();
    renderForm();
    await pick(user, '5:00 pm');
    expect(screen.queryByText('solve challenge')).not.toBeInTheDocument();
    await toDetails(user);
    expect(await screen.findByText('solve challenge')).toBeInTheDocument();
  });

  it('goes back with Change time to the checked time and keeps the typed details', async () => {
    const user = userEvent.setup();
    renderForm();
    await fillIn(user);
    await user.click(screen.getByRole('button', { name: en.picker.change }));
    expect(step('time')).toHaveAttribute('data-current');
    expect(step('details')).not.toHaveAttribute('data-current');
    const checked = document.querySelector('input[name="slot"]:checked');
    expect(checked).toHaveFocus();
    expect(screen.getByLabelText('Name')).toHaveValue('Ada Lovelace');
    expect(
      screen.getByLabelText('What would you like to talk about?'),
    ).toHaveValue('Automate our inbox triage.');
    expect(screen.getByRole('checkbox')).toBeChecked();
    await toDetails(user);
    expect(step('details')).toHaveAttribute('data-current');
    expect(screen.getByLabelText('Name')).toHaveValue('Ada Lovelace');
  });

  it.each([
    ['slot_taken', 'Someone just took that time.'],
    ['day_full', 'That day is now fully booked.'],
  ])(
    'returns to the time step on %s with the alert focused, one refresh and the details kept',
    async (reason, text) => {
      submitBooking.mockResolvedValue({ kind: 'rejected', reason });
      fetchBookAvailability.mockResolvedValue({
        status: 'ok',
        slots: SLOTS,
        calendar: CALENDAR,
      });
      const user = userEvent.setup();
      renderForm();
      await fillIn(user);
      await user.click(
        screen.getByRole('button', { name: 'Request this time' }),
      );
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(text);
      expect(alert).toHaveFocus();
      expect(step('time')).toContainElement(alert);
      expect(step('time')).toHaveAttribute('data-current');
      expect(step('details')).not.toHaveAttribute('data-current');
      await waitFor(() =>
        expect(fetchBookAvailability).toHaveBeenCalledTimes(1),
      );
      expect(screen.getByLabelText('Name')).toHaveValue('Ada Lovelace');
      await toDetails(user);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(step('details')).toHaveAttribute('data-current');
    },
  );

  it.each([
    [{ kind: 'rejected', reason: 'limit' }],
    [{ kind: 'rejected', reason: 'email_not_accepted' }],
    [{ kind: 'failed', error: 'captcha' }],
  ])('stays on the details step for %j', async (outcome) => {
    submitBooking.mockResolvedValue(outcome);
    const user = userEvent.setup();
    renderForm();
    await fillIn(user);
    await user.click(screen.getByRole('button', { name: 'Request this time' }));
    const alert = await screen.findByRole('alert');
    expect(step('details')).toContainElement(alert);
    expect(step('details')).toHaveAttribute('data-current');
    expect(step('time')).not.toHaveAttribute('data-current');
  });

  it('opens on the details with Change time when a time is preselected, and sends it', async () => {
    submitBooking.mockResolvedValue({ kind: 'rejected', reason: 'limit' });
    const user = userEvent.setup();
    renderForm('en', Date.parse(ISO));
    expect(step('details')).toHaveAttribute('data-current');
    expect(step('time')).not.toHaveAttribute('data-current');
    expect(
      screen.getByRole('button', { name: en.picker.change }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: en.picker.next })).toBeNull();
    await user.type(screen.getByLabelText('Name'), 'Ada Lovelace');
    await user.type(
      screen.getByLabelText('Email (the confirmation link goes here)'),
      'ada@example.com',
    );
    await user.type(
      screen.getByLabelText('What would you like to talk about?'),
      'Automate our inbox triage.',
    );
    await user.click(screen.getByRole('checkbox'));
    await user.click(await screen.findByText('solve challenge'));
    await user.click(screen.getByRole('button', { name: 'Request this time' }));
    await waitFor(() =>
      expect(submitBooking).toHaveBeenCalledWith(
        expect.objectContaining({ slot: ISO }),
      ),
    );
  });

  it('opens on the time step when the preselected time is not in the list, and a pick stays there', async () => {
    const user = userEvent.setup();
    renderForm('en', Date.UTC(2020, 0, 1));
    expect(step('time')).toHaveAttribute('data-current');
    expect(step('details')).not.toHaveAttribute('data-current');
    await pick(user, '5:00 pm');
    expect(step('time')).toHaveAttribute('data-current');
    expect(step('details')).not.toHaveAttribute('data-current');
  });

  it('does not start the check from Change time', async () => {
    const user = userEvent.setup();
    renderForm('en', Date.parse(ISO));
    expect(screen.queryByText('solve challenge')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: en.picker.change }));
    expect(step('time')).toHaveAttribute('data-current');
    expect(screen.queryByText('solve challenge')).not.toBeInTheDocument();
  });

  it('keeps a failed check on Continue, and clears the taken alert', async () => {
    const user = userEvent.setup();
    renderForm();
    await pick(user, '5:00 pm');
    await toDetails(user);
    await user.click(await screen.findByText('break challenge'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The security check failed.',
    );
    await user.click(screen.getByRole('button', { name: en.picker.change }));
    await toDetails(user);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The security check failed.',
    );
  });

  it('never stacks "pick a time first" on the taken alert', async () => {
    submitBooking.mockResolvedValue({ kind: 'rejected', reason: 'slot_taken' });
    fetchBookAvailability.mockResolvedValue({
      status: 'ok',
      slots: SLOTS,
      calendar: CALENDAR,
    });
    const user = userEvent.setup();
    renderForm();
    await toDetails(user);
    expect(screen.getByRole('alert')).toHaveTextContent(en.picker.required);
    await pick(user, '5:00 pm');
    expect(screen.queryByRole('alert')).toBeNull();
    await toDetails(user);
    await user.type(screen.getByLabelText('Name'), 'Ada Lovelace');
    await user.type(
      screen.getByLabelText('Email (the confirmation link goes here)'),
      'ada@example.com',
    );
    await user.type(
      screen.getByLabelText('What would you like to talk about?'),
      'Automate our inbox triage.',
    );
    await user.click(screen.getByRole('checkbox'));
    await user.click(await screen.findByText('solve challenge'));
    await user.click(screen.getByRole('button', { name: 'Request this time' }));
    expect(await screen.findAllByRole('alert')).toHaveLength(1);
  });
});
