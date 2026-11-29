import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatPanel } from '@/components/chat/chat-panel';
import { chatCopy as en } from '@/content/en/chat';
import { chatCopy as es } from '@/content/es/chat';
import type { ChatEvent, ChatFailure } from '@/lib/chat-events';
import { resetChat } from '@/lib/chat-store';
import { contactDoorAsk } from '@/lib/contact-door';

const postChat = vi.hoisted(() => vi.fn());
const postHold = vi.hoisted(() => vi.fn());
const track = vi.hoisted(() => vi.fn());
const push = vi.hoisted(() => vi.fn());
// 'interactive' answers execute() with Turnstile's checkbox instead of a token;
// the test then drives the widget's callbacks through `handlers`.
const widget = vi.hoisted(() => {
  const state: {
    ready: boolean;
    fail: boolean;
    interactive: boolean;
    // Executes that answer with an error before one succeeds: Turnstile's own
    // retries. A reset stops the pending retry.
    errors: number;
    generation: number;
    handlers: {
      onError: (code: string) => void;
      onSuccess: (token: string) => void;
      onTimeout: () => void;
      onBeforeInteractive: () => void;
      onAfterInteractive: () => void;
    } | null;
  } = {
    ready: true,
    fail: false,
    interactive: false,
    errors: 0,
    generation: 0,
    handlers: null,
  };
  return state;
});
const voice = vi.hoisted(() => ({ available: false, openVoice: vi.fn() }));

vi.mock('@/lib/chat-client', () => ({ postChat, postHold }));
vi.mock('@/lib/track', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/track')>()),
  track,
}));
vi.mock('@/lib/voice-entry', () => ({
  openVoice: voice.openVoice,
  voiceAvailable: () => voice.available,
}));
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useRouter: () => ({ history: { push } }),
  useRouteContext: ({
    select,
  }: {
    select: (context: { locale: string }) => unknown;
  }) => select({ locale: 'en' }),
}));
vi.mock('@marsidev/react-turnstile', async () => {
  const { useEffect, useImperativeHandle } = await import('react');
  return {
    Turnstile: ({
      ref,
      onWidgetLoad,
      onError,
      ...handlers
    }: {
      ref: React.Ref<{ reset: () => void; execute: () => void }>;
      onWidgetLoad?: () => void;
      onError: (code: string) => void;
      onSuccess: (token: string) => void;
      onTimeout: () => void;
      onBeforeInteractive: () => void;
      onAfterInteractive: () => void;
    }) => {
      widget.handlers = { ...handlers, onError };
      useImperativeHandle(ref, () => ({
        reset: () => {
          widget.generation += 1;
        },
        execute: () => {
          const generation = widget.generation;
          const attempt = () => {
            if (generation !== widget.generation) return;
            if (widget.errors > 0) {
              widget.errors -= 1;
              onError('300030');
              setTimeout(attempt, 5);
              return;
            }
            if (widget.interactive) handlers.onBeforeInteractive();
            else handlers.onSuccess('tok');
          };
          queueMicrotask(attempt);
        },
      }));
      useEffect(() => {
        if (widget.fail) queueMicrotask(() => onError('300030'));
        else if (widget.ready) queueMicrotask(() => onWidgetLoad?.());
      }, []);
      return null;
    },
  };
});

function stubDialog() {
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
}

async function* events(...list: ChatEvent[]) {
  for (const event of list) yield event;
}
const ok = (...list: ChatEvent[]) => ({ ok: true, events: events(...list) });
const failure = (error: ChatFailure['error']): ChatFailure => ({
  ok: false,
  error,
});

function open(
  options: {
    locale?: 'en' | 'es';
    booking?: boolean;
    onClose?: () => void;
  } = {},
) {
  const { locale = 'en', booking = true, onClose = vi.fn() } = options;
  const view = render(
    <ChatPanel
      locale={locale}
      copy={locale === 'en' ? en : es}
      booking={booking}
      onClose={onClose}
    />,
  );
  return { ...view, onClose };
}

async function ask(text: string) {
  const user = userEvent.setup();
  const box = await screen.findByLabelText(en.inputLabel);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: en.send })).toBeDisabled(),
  );
  await user.type(box, text);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: en.send })).toBeEnabled(),
  );
  return { user, box };
}

beforeEach(() => {
  stubDialog();
  postChat.mockReset();
  track.mockReset();
  push.mockReset();
  widget.ready = true;
  widget.fail = false;
  widget.interactive = false;
  widget.errors = 0;
  widget.generation = 0;
  voice.available = false;
  voice.openVoice.mockReset();
  resetChat('en');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ChatPanel semantics', () => {
  it('is a modal dialog named by its title and described by the AI notice', () => {
    open();
    const dialog = document.querySelector('dialog');
    expect(dialog).toHaveAttribute('open');
    expect(dialog).toHaveAttribute('data-chat-panel');
    const title = within(dialog as HTMLElement).getByRole('heading', {
      name: en.title,
    });
    expect(dialog?.getAttribute('aria-labelledby')).toBe(title.id);
    const notice = document.getElementById(
      dialog?.getAttribute('aria-describedby') ?? '',
    );
    expect(notice).toHaveTextContent(
      "You're chatting with an AI assistant, not a person",
    );
    expect(notice).toHaveTextContent('30 days');
    expect(
      screen.getByRole('link', {
        name: en.privacyLink,
      }),
    ).toHaveAttribute('href', '/privacy');
    expect(screen.getByText(en.badge)).toBeInTheDocument();
  });

  it('keeps the disclosure to one line once the conversation starts, with the full text a tap away', async () => {
    postChat.mockResolvedValue(
      ok({ t: 'text', v: 'Hello.' }, { t: 'done', remaining: 18 }),
    );
    open();
    const line = screen.getByText(en.noticeShort);
    expect(line).toBeVisible();
    const toggle = screen.getByRole('button', { name: en.noticeToggle });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const full = document.getElementById(
      toggle.getAttribute('aria-controls') ?? '',
    );
    expect(full).not.toHaveAttribute('hidden');
    const { user, box } = await ask('hi');
    await user.type(box, '{Enter}');
    await screen.findByText('Hello.');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(full).toHaveAttribute('hidden');
    expect(screen.getByText(en.noticeShort)).toBeVisible();
    await user.click(toggle);
    expect(full).not.toHaveAttribute('hidden');
  });

  it('shows the same notice in Spanish with the Spanish privacy page', () => {
    open({ locale: 'es' });
    expect(
      screen.getByText(/asistente de IA, no con una persona/),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: es.privacyLink })).toHaveAttribute(
      'href',
      '/es/privacidad',
    );
  });

  it('keeps the conversation in a polite log with a labelled welcome message', () => {
    open();
    const log = screen.getByRole('log', { name: en.logLabel });
    expect(
      within(log).getByText(/Ask me about our services/),
    ).toBeInTheDocument();
    expect(within(log).getByText(`${en.assistant}:`)).toHaveClass('sr-only');
  });

  it('closes from the labelled button', async () => {
    const { onClose } = open();
    fireEvent.click(screen.getByRole('button', { name: en.close }));
    expect(onClose).toHaveBeenCalled();
  });

  it('carries a hidden grabber, and the header row is the drag handle', () => {
    open();
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('.sheet-grabber')).toHaveAttribute(
      'aria-hidden',
      'true',
    );
    expect(
      screen.getByRole('heading', { name: en.title }).closest('header'),
    ).toHaveAttribute('data-sheet-handle');
  });

  it('never starts a drag on the talk or close button', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('width <'),
    }));
    vi.spyOn(Element.prototype, 'setPointerCapture').mockImplementation(
      () => undefined,
    );
    voice.available = true;
    const { onClose } = open();
    const dialog = screen.getByRole('dialog');
    const pointer = { isPrimary: true, button: 0, pointerId: 1 };
    for (const name of [en.talk, en.close]) {
      fireEvent.pointerDown(screen.getByRole('button', { name }), {
        ...pointer,
        clientY: 20,
      });
      fireEvent.pointerMove(dialog, { ...pointer, clientY: 400 });
      expect(dialog.style.transform).toBe('');
    }
    expect(onClose).not.toHaveBeenCalled();
  });

  it('offers the call suggestion and links only while booking is published', () => {
    const { unmount } = open({ booking: true });
    expect(
      screen.getByRole('button', { name: en.suggestionBooking }),
    ).toBeInTheDocument();
    expect(screen.getByText(/also find you a time/)).toBeInTheDocument();
    unmount();
    open({ booking: false });
    expect(
      screen.queryByRole('button', { name: en.suggestionBooking }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/also find you a time/)).not.toBeInTheDocument();
  });
});

describe('sending', () => {
  it('sends on Enter, not on Shift+Enter, and tracks each message', async () => {
    postChat.mockResolvedValue(
      ok({ t: 'session', id: 'a' }, { t: 'done', remaining: 19 }),
    );
    open();
    const { user, box } = await ask('First line');
    await user.keyboard('{Shift>}{Enter}{/Shift}second line');
    expect(postChat).not.toHaveBeenCalled();
    expect(box).toHaveValue('First line\nsecond line');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(postChat).toHaveBeenCalledTimes(1));
    expect(postChat.mock.calls[0]?.[0]).toMatchObject({
      message: 'First line\nsecond line',
      locale: 'en',
    });
    expect(track).toHaveBeenCalledWith('chat_message');
    expect(box).toHaveValue('');
  });

  it('hides the suggestions after the first message, and a suggestion sends it', async () => {
    postChat.mockResolvedValue(ok({ t: 'done', remaining: 18 }));
    open();
    await ask('x');
    fireEvent.click(screen.getByRole('button', { name: en.suggestions[0] }));
    await waitFor(() => expect(postChat).toHaveBeenCalled());
    expect(
      screen.queryByRole('button', { name: en.suggestions[0] }),
    ).not.toBeInTheDocument();
  });

  it('leaves the composer alone when a suggestion is sent', async () => {
    postChat.mockResolvedValue(ok({ t: 'done', remaining: 18 }));
    open();
    const { box } = await ask('half-typed');
    expect(box).toHaveValue('half-typed');
    fireEvent.click(screen.getByRole('button', { name: en.suggestions[0] }));
    await waitFor(() => expect(postChat).toHaveBeenCalledTimes(1));
    expect(postChat.mock.calls[0]?.[0]).toMatchObject({
      message: en.suggestions[0],
    });
    expect(box).toHaveValue('half-typed');
  });

  it('sends a message typed before the bot check has loaded and says it is checking', async () => {
    widget.ready = false;
    open();
    const user = userEvent.setup();
    const box = await screen.findByLabelText(en.inputLabel);
    await user.type(box, 'hello');
    expect(screen.getByRole('button', { name: en.send })).toBeEnabled();
    await user.type(box, '{Enter}');
    expect(postChat).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(en.verifying);
    expect(screen.getByRole('button', { name: en.send })).toBeDisabled();
  });

  it('a challenge that never loads stops checking after 20 s and offers the contact link with the draft', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      widget.ready = false;
      open();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const box = await screen.findByLabelText(en.inputLabel);
      await user.type(box, 'hello there');
      await user.type(box, '{Enter}');
      expect(screen.getByRole('status')).toHaveTextContent(en.verifying);
      act(() => {
        vi.advanceTimersByTime(20_000);
      });
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(en.errorCaptcha);
      expect(
        within(alert).getByRole('link', { name: en.fallback.form }),
      ).toHaveAttribute('href', '/contact?message=hello+there');
      expect(box).not.toHaveAttribute('readonly');
      expect(box).toHaveValue('hello there');
      expect(screen.getByRole('button', { name: en.send })).toBeEnabled();
      expect(postChat).not.toHaveBeenCalled();
      await user.click(within(alert).getByRole('button', { name: en.retry }));
      expect(screen.getByRole('status')).toHaveTextContent(en.verifying);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits past every timer while the visitor ticks the box, then sends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      widget.interactive = true;
      postChat.mockResolvedValue(ok({ t: 'done', remaining: 19 }));
      open();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const box = await screen.findByLabelText(en.inputLabel);
      await waitFor(() =>
        expect(screen.getByRole('button', { name: en.send })).toBeDisabled(),
      );
      await user.type(box, 'hello');
      await user.type(box, '{Enter}');
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(en.verifyTick),
      );
      // Past the 30 s limit the token wait keeps while the widget works alone.
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(postChat).not.toHaveBeenCalled();
      act(() => {
        widget.handlers?.onAfterInteractive();
        widget.handlers?.onSuccess('tok');
      });
      await waitFor(() => expect(postChat).toHaveBeenCalledTimes(1));
      expect(postChat.mock.calls[0]?.[0]).toMatchObject({
        message: 'hello',
        turnstileToken: 'tok',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps waiting through an interactive timeout: the fresh checkbox still sends once', async () => {
    widget.interactive = true;
    postChat.mockResolvedValue(ok({ t: 'done', remaining: 19 }));
    open();
    const { user } = await ask('hello');
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(en.verifyTick),
    );
    act(() => widget.handlers?.onTimeout());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    act(() => {
      widget.handlers?.onBeforeInteractive();
      widget.handlers?.onAfterInteractive();
      widget.handlers?.onSuccess('tok');
    });
    await waitFor(() => expect(postChat).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('closing the panel mid-check drops the bubble and gives the message back on reopening', async () => {
    widget.interactive = true;
    const { unmount } = open();
    const { user } = await ask('hello');
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(en.verifyTick),
    );
    fireEvent.click(screen.getByRole('button', { name: en.close }));
    unmount();
    await act(async () => {
      await Promise.resolve();
    });
    widget.interactive = false;
    open();
    const box = await screen.findByLabelText(en.inputLabel);
    expect(box).toHaveValue('hello');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(en.errorCaptcha)).not.toBeInTheDocument();
    expect(screen.getByRole('status')).not.toHaveTextContent(en.verifyTick);
    const log = screen.getByRole('log');
    expect(within(log).queryByText('hello')).toBeNull();
    expect(postChat).not.toHaveBeenCalled();
    // The composer is free again: the message goes out.
    postChat.mockResolvedValue(ok({ t: 'done', remaining: 19 }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: en.send })).toBeEnabled(),
    );
    await user.type(box, '{Enter}');
    await waitFor(() => expect(postChat).toHaveBeenCalledTimes(1));
  });

  it('a failed check never locks the chat', async () => {
    widget.errors = Number.POSITIVE_INFINITY;
    open();
    const { user } = await ask('hello');
    await user.keyboard('{Enter}');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(en.errorCaptcha);
    const retry = within(alert).getByRole('button', { name: en.retry });
    expect(screen.getByLabelText(en.inputLabel)).toHaveValue('hello');
    expect(screen.getByRole('button', { name: en.send })).toBeEnabled();
    expect(
      screen.getByRole('button', { name: en.suggestions[0] }),
    ).toBeEnabled();
    expect(postChat).not.toHaveBeenCalled();
    postChat.mockResolvedValue(ok({ t: 'done', remaining: 19 }));
    widget.errors = 0;
    await user.click(retry);
    await waitFor(() => expect(postChat).toHaveBeenCalledTimes(1));
    expect(postChat.mock.calls[0]?.[0]).toMatchObject({
      message: 'hello',
      turnstileToken: 'tok',
    });
  });

  it('an error before any send shows nothing and locks nothing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      widget.ready = false;
      widget.fail = true;
      open();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const box = await screen.findByLabelText(en.inputLabel);
      act(() => {
        vi.advanceTimersByTime(10);
      });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      await user.type(box, 'hello');
      expect(screen.getByRole('button', { name: en.send })).toBeEnabled();
      await user.type(box, '{Enter}');
      act(() => {
        vi.advanceTimersByTime(20_000);
      });
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(en.errorCaptcha);
      expect(
        within(alert).getByRole('button', { name: en.retry }),
      ).toBeEnabled();
      expect(box).toHaveValue('hello');
      expect(screen.getByRole('button', { name: en.send })).toBeEnabled();
      expect(
        within(alert).getByRole('link', { name: en.fallback.form }),
      ).toHaveAttribute('href', '/contact?message=hello');
      expect(postChat).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a first error is not final: the retried token sends the message, with no alert', async () => {
    widget.errors = 1;
    postChat.mockResolvedValue(ok({ t: 'done', remaining: 19 }));
    open();
    const { user } = await ask('hello');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(postChat).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(postChat.mock.calls[0]?.[0]).toMatchObject({
      message: 'hello',
      turnstileToken: 'tok',
    });
  });

  it('shows the checkbox inside the conversation: the bubble asks for the tick, with no dots and no widget hint', async () => {
    widget.interactive = true;
    open();
    const { user } = await ask('hello');
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(en.verifyTick),
    );
    const bubble = document.querySelector('[data-chat-typing]');
    expect(bubble).toHaveTextContent(en.verifyTick);
    expect(bubble?.querySelector('.chat-dots')).toBeNull();
    expect(screen.queryByText('Tick the box to continue.')).toBeNull();
    const check = document.querySelector('[data-chat-check]');
    const log = screen.getByRole('log');
    expect(log.contains(check)).toBe(false);
    expect(
      log.compareDocumentPosition(check ?? log) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('shows the dots alone while the reply is written, and the dots with the words while checking', async () => {
    let release: (value: unknown) => void = () => {};
    postChat.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    widget.ready = false;
    open();
    const user = userEvent.setup();
    const box = await screen.findByLabelText(en.inputLabel);
    await user.type(box, 'hello{Enter}');
    let bubble = document.querySelector('[data-chat-typing]');
    expect(bubble).toHaveTextContent(en.verifying);
    expect(bubble?.querySelector('.chat-dots')).not.toBeNull();
    widget.ready = true;
    cleanup();
    resetChat('en');
    widget.ready = true;
    open();
    const next = await ask('again');
    await next.user.keyboard('{Enter}');
    await waitFor(() =>
      expect(document.querySelector('[data-chat-typing]')).not.toBeNull(),
    );
    bubble = document.querySelector('[data-chat-typing]');
    expect(bubble?.textContent).toBe('');
    expect(bubble?.querySelector('.chat-dots')).not.toBeNull();
    release(ok({ t: 'done', remaining: 19 }));
  });

  it('a suggestion after a failed check leaves the restored message in the composer', async () => {
    widget.errors = Number.POSITIVE_INFINITY;
    open();
    const { user, box } = await ask('hello');
    await user.keyboard('{Enter}');
    await screen.findByRole('alert');
    expect(box).toHaveValue('hello');
    widget.errors = 0;
    postChat.mockResolvedValue(ok({ t: 'done', remaining: 19 }));
    await user.click(screen.getByRole('button', { name: en.suggestions[0] }));
    await waitFor(() => expect(postChat).toHaveBeenCalledTimes(1));
    expect(postChat.mock.calls[0]?.[0]).toMatchObject({
      message: en.suggestions[0],
    });
    expect(box).toHaveValue('hello');
  });

  it('keeps both texts when the visitor typed while the check ran', async () => {
    widget.interactive = true;
    open();
    const { user, box } = await ask('hello');
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(en.verifyTick),
    );
    await user.type(box, 'and more');
    act(() => widget.handlers?.onError('110200'));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(en.errorCaptcha);
    await waitFor(() => expect(box).toHaveValue('hello\n\nand more'));
    expect(postChat).not.toHaveBeenCalled();
  });

  it('draws the times check_availability returned as chips, without the plain list', async () => {
    const zone = 'Europe/Madrid';
    const monday9 = Date.UTC(2027, 0, 11, 8);
    const monday930 = monday9 + 1_800_000;
    postChat.mockResolvedValue(
      ok(
        { t: 'tool', name: 'check_availability' },
        { t: 'slots', zone, starts: [monday9, monday930] },
        {
          t: 'text',
          v: 'These are the free times:\nMonday 11 January:\n- 9:00 am\n- 9:30 am\nWhich one suits you?',
        },
        { t: 'done', remaining: 18 },
      ),
    );
    open();
    const { user, box } = await ask('what times are free?');
    await user.type(box, '{Enter}');
    const chips = await screen.findAllByRole('link', {
      name: /Monday 11 January, 9:(00|30) am/,
    });
    expect(chips.map((chip) => chip.getAttribute('href'))).toEqual([
      `/contact?door=book&slot=${monday9}`,
      `/contact?door=book&slot=${monday930}`,
    ]);
    expect(chips.map((chip) => chip.textContent)).toEqual([
      '9:00 am',
      '9:30 am',
    ]);
    const reply = document.querySelector('[data-ai-generated="true"]');
    // A model that lists them anyway: the list and its lead-in go.
    expect(reply).not.toHaveTextContent('These are the free times');
    expect(reply).toHaveTextContent('Which one suits you?');
    expect(reply).not.toHaveTextContent('9:00');
    expect(screen.getByText(/Times in Madrid/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: en.slots.seeAll })).toHaveAttribute(
      'href',
      '/contact?door=book',
    );
    const second = chips[1];
    if (!second) throw new Error('no second chip');
    await user.click(second);
    // The pick goes into the conversation, in the browser's zone.
    await waitFor(() => expect(postChat).toHaveBeenCalledTimes(2));
    expect(postChat.mock.lastCall?.[0]).toMatchObject({
      message: expect.stringMatching(
        /^Let's do Monday 11 January, \d{1,2}:30 [ap]m\.$/,
      ),
    });
    expect(
      screen.queryByRole('heading', { name: en.booking.title }),
    ).not.toBeInTheDocument();
  });

  it('shows the details back with the consent line and the button, which holds the time once', async () => {
    const slot = '2027-01-11T08:00:00.000Z';
    postChat.mockResolvedValueOnce(
      ok(
        { t: 'session', id: '5f0c2a52-6f4e-4a6c-9d4e-0b1d7b3b0a11' },
        { t: 'slots', zone: 'UTC', starts: [Date.parse(slot)] },
        { t: 'text', v: 'Is everything right?' },
        {
          t: 'read_back',
          id: '0b9a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d',
          slot,
          name: 'Ada Lovelace',
          email: 'ada@example.com',
          company: null,
        },
        { t: 'done', remaining: 17 },
      ),
    );
    open();
    const { user, box } = await ask('My name is Ada Lovelace, ada@example.com');
    await user.type(box, '{Enter}');
    const block = await screen.findByRole('region', {
      name: en.readBack.title,
    });
    expect(block).toHaveTextContent('Ada Lovelace');
    expect(block).toHaveTextContent('ada@example.com');
    expect(block).not.toHaveTextContent(en.readBack.company);
    expect(
      within(block).getByRole('link', { name: en.readBack.privacyLink }),
    ).toHaveAttribute('href', '/privacy');
    // The chips go once the details are shown back.
    expect(document.querySelector('[data-chat-slots]')).toBeNull();
    expect(block).toHaveTextContent(/If this is right, press the button\./);
    postHold.mockResolvedValue({ kind: 'held', repeated: false });
    const button = within(block).getByRole('button', {
      name: en.readBack.confirm,
    });
    await user.click(button);
    expect(postHold).toHaveBeenCalledWith(
      expect.any(String),
      '0b9a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d',
    );
    const held = await screen.findAllByText(/^Held for /);
    expect(held).toHaveLength(1);
    expect(
      within(block).queryByRole('button', { name: en.readBack.confirm }),
    ).toBeNull();
    expect(track).toHaveBeenCalledWith('book_request');
  });

  it('says when the browser is offline and holds the message', async () => {
    open();
    const box = await screen.findByLabelText(en.inputLabel);
    const user = userEvent.setup();
    await user.type(box, 'hello');
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      dispatchEvent(new Event('offline'));
    });
    expect(screen.getByRole('status')).toHaveTextContent(en.offline);
    expect(screen.getByRole('button', { name: en.send })).toBeDisabled();
    onLine.mockReturnValue(true);
    act(() => {
      dispatchEvent(new Event('online'));
    });
    expect(screen.getByRole('button', { name: en.send })).toBeEnabled();
    onLine.mockRestore();
  });

  it('hides the reply being written from screen readers and announces the finished message once', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    postChat.mockResolvedValue({
      ok: true,
      events: (async function* () {
        yield { t: 'session', id: 'a' } satisfies ChatEvent;
        yield { t: 'text', v: 'Partial answer. ' } satisfies ChatEvent;
        await gate;
        yield { t: 'done', remaining: 19 } satisfies ChatEvent;
      })(),
    });
    open();
    const { user } = await ask('hello');
    await user.keyboard('{Enter}');
    const streaming = await waitFor(() => {
      const node = document.querySelector('[data-streaming]');
      if (!node) throw new Error('not streaming');
      return node;
    });
    expect(streaming).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByRole('status')).toHaveTextContent(en.writing);
    expect(document.querySelector('dialog')).toHaveAttribute(
      'data-chat-state',
      'writing',
    );
    await act(async () => {
      release();
    });
    await waitFor(() =>
      expect(document.querySelector('[data-streaming]')).toBeNull(),
    );
    const finished = document.querySelector('[data-ai-generated="true"]');
    expect(finished).toHaveTextContent('Partial answer.');
    expect(finished).not.toHaveAttribute('aria-hidden');
    expect(document.querySelectorAll('[data-ai-generated]')).toHaveLength(1);
  });

  it.each([
    ['get_pricing', en.tools.get_pricing],
    ['check_availability', en.tools.check_availability],
  ])('names the %s step in the status line', async (tool, label) => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    postChat.mockResolvedValue({
      ok: true,
      events: (async function* () {
        yield { t: 'tool', name: tool } satisfies ChatEvent;
        await gate;
        yield { t: 'done', remaining: 19 } satisfies ChatEvent;
      })(),
    });
    open();
    const { user } = await ask('hello');
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(label),
    );
    await act(async () => {
      release();
    });
  });
});

describe('when the assistant cannot answer', () => {
  it.each(['budget', 'unavailable', 'session-full'] as const)(
    'shows the fallback with the three ways to reach us for %s',
    async (error) => {
      postChat.mockResolvedValue(failure(error));
      open();
      const { user } = await ask('hello');
      await user.keyboard('{Enter}');
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(en.fallback.title);
      expect(
        within(alert).getByRole('link', { name: en.fallback.book }),
      ).toHaveAttribute('href', '/contact?door=book');
      // The contact link carries what the visitor asked, so it is not lost.
      expect(
        within(alert).getByRole('link', { name: en.fallback.form }),
      ).toHaveAttribute('href', '/contact?message=hello');
      expect(
        within(alert).getByRole('link', { name: 'hello@zenetlabs.com' }),
      ).toHaveAttribute('href', 'mailto:hello@zenetlabs.com');
      if (error === 'session-full')
        expect(alert).toHaveTextContent(en.fallback.full);
    },
  );

  it('leaves out the booking link while booking is dark', async () => {
    postChat.mockResolvedValue(failure('budget'));
    open({ booking: false });
    const { user } = await ask('hello');
    await user.keyboard('{Enter}');
    const alert = await screen.findByRole('alert');
    expect(
      within(alert).queryByRole('link', { name: en.fallback.book }),
    ).not.toBeInTheDocument();
  });

  it('says the visitor is sending too fast on a rate limit, with no fallback block', async () => {
    postChat.mockResolvedValue(failure('rate'));
    open();
    const { user } = await ask('hello');
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(en.errorRate);
    expect(screen.queryByText(en.fallback.title)).not.toBeInTheDocument();
  });

  it('keeps a cut reply and offers the direct contacts', async () => {
    postChat.mockResolvedValue(
      ok(
        { t: 'text', v: 'Half. ' },
        { t: 'error', code: 'unavailable' },
        { t: 'done', remaining: 5 },
      ),
    );
    open();
    const { user } = await ask('hello');
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(en.errorReply);
    expect(screen.getByText('Half.')).toBeInTheDocument();
  });
});

describe('page chips', () => {
  it('is a link that closes the dialog and navigates in the app on a plain click, keeping the conversation', async () => {
    postChat.mockResolvedValue(
      ok(
        { t: 'navigate', page: 'pricing', href: '/pricing' },
        { t: 'done', remaining: 19 },
      ),
    );
    const { onClose } = open();
    const { user } = await ask('pricing page');
    await user.keyboard('{Enter}');
    const chip = await screen.findByRole('link', { name: 'Open: Pricing' });
    expect(chip).toHaveAttribute('href', '/pricing');
    fireEvent.click(chip);
    expect(push).toHaveBeenCalledWith('/pricing');
    expect(onClose).toHaveBeenCalled();
  });

  it('leaves a modified click to the browser', async () => {
    postChat.mockResolvedValue(
      ok(
        { t: 'navigate', page: 'home', section: 'faq', href: '/#faq' },
        { t: 'done', remaining: 19 },
      ),
    );
    open();
    const { user } = await ask('faq');
    await user.keyboard('{Enter}');
    const chip = await screen.findByRole('link', { name: 'Open: FAQ' });
    fireEvent.click(chip, { ctrlKey: true });
    expect(push).not.toHaveBeenCalled();
  });
});

describe('the booking door', () => {
  afterEach(() => {
    window.history.pushState({}, '', '/');
  });

  async function offered() {
    postChat.mockResolvedValue(
      ok(
        { t: 'navigate', page: 'book', href: '/contact?door=book' },
        { t: 'done', remaining: 19 },
      ),
    );
    const view = open();
    const { user } = await ask('book a call');
    await user.keyboard('{Enter}');
    const chip = await screen.findByRole('link', {
      name: `Open: ${en.pages.book}`,
    });
    return { ...view, chip };
  }

  it('navigates to the door from another page', async () => {
    window.history.pushState({}, '', '/pricing');
    const { chip, onClose } = await offered();
    expect(chip).toHaveAttribute('href', '/contact?door=book');
    const before = contactDoorAsk().count;
    fireEvent.click(chip);
    expect(push).toHaveBeenCalledWith('/contact?door=book');
    expect(onClose).toHaveBeenCalled();
    expect(contactDoorAsk().count).toBe(before);
  });

  it('opens the door in place on the contact page, with no navigation', async () => {
    window.history.pushState({}, '', '/contact');
    const { chip, onClose } = await offered();
    const before = contactDoorAsk().count;
    fireEvent.click(chip);
    expect(contactDoorAsk()).toEqual({ count: before + 1, door: 'book' });
    expect(push).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('leaves a modified click to the browser on the contact page', async () => {
    window.history.pushState({}, '', '/contact');
    const { chip } = await offered();
    const before = contactDoorAsk().count;
    expect(fireEvent.click(chip, { metaKey: true })).toBe(true);
    expect(contactDoorAsk().count).toBe(before);
  });

  it('opens the door in place from "See all times" on the contact page', async () => {
    window.history.pushState({}, '', '/contact');
    postChat.mockResolvedValue(
      ok(
        {
          t: 'slots',
          zone: 'Europe/Madrid',
          starts: [Date.UTC(2027, 0, 11, 8)],
        },
        { t: 'done', remaining: 19 },
      ),
    );
    const { onClose } = open();
    const { user } = await ask('times?');
    await user.keyboard('{Enter}');
    const all = await screen.findByRole('link', { name: en.slots.seeAll });
    const before = contactDoorAsk().count;
    fireEvent.click(all);
    expect(contactDoorAsk()).toEqual({ count: before + 1, door: 'book' });
    expect(push).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});

describe('the contact draft card', () => {
  const DRAFT = 'We run Xero and Shopify and want orders synced.';

  async function drafted(locale: 'en' | 'es' = 'en') {
    postChat.mockResolvedValue(
      ok(
        { t: 'text', v: 'I wrote a draft for you.' },
        { t: 'contact_draft', message: DRAFT },
        { t: 'done', remaining: 19 },
      ),
    );
    const view = open({ locale });
    const copy = locale === 'en' ? en : es;
    const user = userEvent.setup();
    const box = await screen.findByLabelText(copy.inputLabel);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: copy.send })).toBeDisabled(),
    );
    await user.type(box, 'write to them');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: copy.send })).toBeEnabled(),
    );
    await user.keyboard('{Enter}');
    return view;
  }

  afterEach(() => {
    window.history.pushState({}, '', '/');
  });

  it('shows the message as a quote under the reply, with a link to the form that fills it in', async () => {
    const { onClose } = await drafted();
    const card = await waitFor(() => {
      const found = document.querySelector('[data-chat-draft]');
      if (!(found instanceof HTMLElement)) throw new Error('no card yet');
      return found;
    });
    expect(within(card).getByText(en.contactDraft.title)).toBeInTheDocument();
    expect(card.querySelector('blockquote')).toHaveTextContent(DRAFT);
    const link = within(card).getByRole('link', {
      name: en.contactDraft.open,
    });
    expect(link).toHaveAttribute(
      'href',
      `/contact?message=${encodeURIComponent(DRAFT).replace(/%20/g, '+')}`,
    );
    const reply = screen.getByText('I wrote a draft for you.');
    expect(
      reply.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(link);
    expect(push).toHaveBeenCalledWith(link.getAttribute('href'));
    expect(onClose).toHaveBeenCalled();
  });

  it('links the Spanish form from a Spanish panel', async () => {
    await drafted('es');
    const link = await screen.findByRole('link', {
      name: es.contactDraft.open,
    });
    expect(link.getAttribute('href')).toMatch(/^\/es\/contacto\?message=/);
  });

  it('on the contact page asks to paste it, with no link', async () => {
    window.history.pushState({}, '', '/contact');
    await drafted();
    expect(await screen.findByText(en.contactDraft.onPage)).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: en.contactDraft.open }),
    ).not.toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  it('sends nothing: only the chat request was made', async () => {
    await drafted();
    await screen.findByText(en.contactDraft.title);
    expect(postChat).toHaveBeenCalledTimes(1);
  });
});

describe('Talk instead', () => {
  it('is not offered when the locale has no voice agent', () => {
    open();
    expect(
      screen.queryByRole('button', { name: en.talk }),
    ).not.toBeInTheDocument();
  });

  it('closes the chat and opens the voice panel in the chat locale', async () => {
    voice.available = true;
    const { onClose } = open({ locale: 'es' });
    await userEvent.click(screen.getByRole('button', { name: es.talk }));
    expect(onClose).toHaveBeenCalled();
    expect(voice.openVoice).toHaveBeenCalledWith('es', expect.any(Function));
  });
});

describe('opened from the home desk', () => {
  type Played = { frames: unknown; options: unknown };

  function stubMotion(reduce: boolean): Played[] {
    const played: Played[] = [];
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: query.includes('reduce') ? reduce : true,
      })),
    );
    vi.spyOn(HTMLElement.prototype, 'animate').mockImplementation(
      (frames, options) => {
        played.push({ frames, options });
        return new Animation();
      },
    );
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 900, y: 200, width: 416, height: 640 }),
    );
    return played;
  }

  function desk(): Element {
    const element = document.createElement('section');
    document.body.appendChild(element);
    Object.defineProperty(element, 'getBoundingClientRect', {
      value: () =>
        DOMRect.fromRect({ x: 600, y: 160, width: 760, height: 560 }),
    });
    return element;
  }

  function openFromDesk(initialMessage: string | null) {
    return render(
      <ChatPanel
        locale="en"
        copy={en}
        booking
        initialMessage={initialMessage}
        from={desk()}
        onClose={vi.fn()}
      />,
    );
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends the desk message once the challenge is ready, like a typed one', async () => {
    stubMotion(true);
    postChat.mockResolvedValue(
      ok({ t: 'session', id: 'a' }, { t: 'done', remaining: 19 }),
    );
    openFromDesk('How much does an AI agent cost?');
    await waitFor(() => expect(postChat).toHaveBeenCalledTimes(1));
    expect(postChat.mock.calls[0]?.[0]).toMatchObject({
      message: 'How much does an AI agent cost?',
      turnstileToken: 'tok',
    });
    expect(track).toHaveBeenCalledWith('chat_message');
  });

  it('sends the desk message at once and gives it back when the challenge never loads', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      stubMotion(true);
      widget.ready = false;
      openFromDesk('Can you read our PDFs?');
      const box = await screen.findByLabelText(en.inputLabel);
      expect(screen.getByRole('status')).toHaveTextContent(en.verifying);
      expect(box).toHaveValue('');
      act(() => {
        vi.advanceTimersByTime(20_000);
      });
      expect(await screen.findByRole('alert')).toHaveTextContent(
        en.errorCaptcha,
      );
      expect(box).toHaveValue('Can you read our PDFs?');
      expect(postChat).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the text and offers the contact form with it when the challenge fails', async () => {
    stubMotion(true);
    widget.errors = Number.POSITIVE_INFINITY;
    openFromDesk('Can you read our PDFs?');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(en.errorCaptcha);
    expect(
      within(alert).getByRole('link', { name: en.fallback.form }),
    ).toHaveAttribute(
      'href',
      `/contact?${new URLSearchParams({ message: 'Can you read our PDFs?' })}`,
    );
    expect(screen.getByLabelText(en.inputLabel)).toHaveValue(
      'Can you read our PDFs?',
    );
  });

  it('sends the desk message once under StrictMode, with the check carrying it', async () => {
    stubMotion(true);
    postChat.mockResolvedValue(ok({ t: 'done', remaining: 19 }));
    render(
      <StrictMode>
        <ChatPanel
          locale="en"
          copy={en}
          booking
          initialMessage="How much does an AI agent cost?"
          from={desk()}
          onClose={vi.fn()}
        />
      </StrictMode>,
    );
    await waitFor(() => expect(postChat).toHaveBeenCalledTimes(1));
    expect(postChat.mock.calls[0]?.[0]).toMatchObject({
      message: 'How much does an AI agent cost?',
      turnstileToken: 'tok',
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('opens empty when the desk had no message', async () => {
    stubMotion(true);
    openFromDesk(null);
    await screen.findByLabelText(en.inputLabel);
    await act(async () => {
      await Promise.resolve();
    });
    expect(postChat).not.toHaveBeenCalled();
  });

  it('grows from the desk box with a transform', () => {
    const played = stubMotion(false);
    openFromDesk(null);
    const { frames, options } = played[0] ?? {};
    expect(frames).toEqual([
      expect.objectContaining({
        transform: 'translate(-300px, -40px) scale(1.8269230769230769, 0.875)',
      }),
      expect.objectContaining({ transform: 'none' }),
    ]);
    expect(options).toMatchObject({
      duration: 260,
      easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
    });
  });

  it('swaps instantly under reduced motion', () => {
    const played = stubMotion(true);
    openFromDesk(null);
    expect(played).toEqual([]);
  });
});
