import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChallengeCancelled } from '@/lib/challenge-cancel';
import type { ChatEvent, ChatFailure } from '@/lib/chat-events';
import { getChatSessionId, setChatSessionId } from '@/lib/chat-session';
import {
  addNotice,
  applyEvent,
  begin,
  type ChatState,
  dismissProposal,
  EMPTY,
  ensureLocale,
  fail,
  holdTime,
  resetChat,
  type SendContext,
  send,
  unsentMessage,
} from '@/lib/chat-store';
import { contactDoorAsk } from '@/lib/contact-door';

const postChat = vi.hoisted(() => vi.fn());
const track = vi.hoisted(() => vi.fn());
const postHold = vi.hoisted(() => vi.fn());
vi.mock('@/lib/chat-client', () => ({ postChat, postHold }));
vi.mock('@/lib/track', () => ({ track }));

const ID = '5f0c2a52-6f4e-4a6c-9d4e-0b1d7b3b0a11';

function reduce(events: ChatEvent[], from: ChatState = EMPTY): ChatState {
  return events.reduce(applyEvent, from);
}

describe('applyEvent', () => {
  it('holds the early slots, then settles the text without their plain list, then the chips', () => {
    const start = Date.UTC(2027, 0, 11, 8);
    const held = reduce([
      { t: 'tool', name: 'check_availability' },
      { t: 'slots', zone: 'Europe/Madrid', starts: [start] },
      { t: 'text', v: 'Free times:\n- 09:00\n¿Te va bien?' },
    ]);
    expect(held.items).toEqual([]);
    expect(held.slots).toEqual({ zone: 'Europe/Madrid', starts: [start] });
    const state = applyEvent(held, { t: 'done', remaining: 10 });
    expect(state.items.map((item) => item.kind)).toEqual([
      'assistant',
      'slots',
    ]);
    expect(state.items[0]).toMatchObject({ text: '¿Te va bien?' });
    expect(state.items[1]).toMatchObject({
      zone: 'Europe/Madrid',
      starts: [start],
    });
    expect(state.streaming).toBe('');
    expect(state.status).toBe('idle');
  });

  it('holds the contact draft and settles it as a card after the reply', () => {
    const held = reduce([
      { t: 'tool', name: 'open_contact_form' },
      { t: 'contact_draft', message: 'Sync Xero and Shopify.' },
      { t: 'text', v: 'Here is a draft.' },
    ]);
    expect(held.items).toEqual([]);
    expect(held.draft).toBe('Sync Xero and Shopify.');
    const state = applyEvent(held, { t: 'done', remaining: 10 });
    expect(state.items.map((item) => item.kind)).toEqual([
      'assistant',
      'contactDraft',
    ]);
    expect(state.items[1]).toMatchObject({ message: 'Sync Xero and Shopify.' });
    expect(state.draft).toBeNull();
  });

  it('drops the chips for the details shown back and settles them after the reply', () => {
    const slot = '2027-01-11T08:00:00.000Z';
    const held = reduce([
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
    ]);
    expect(held.slots).toBeNull();
    const state = applyEvent(held, { t: 'done', remaining: 10 });
    expect(state.items.map((item) => item.kind)).toEqual([
      'assistant',
      'readBack',
    ]);
    expect(state.items[1]).toMatchObject({
      readBack: {
        id: '0b9a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d',
        slot,
        name: 'Ada Lovelace',
        email: 'ada@example.com',
        company: null,
      },
    });
    expect(state.readBack).toBeNull();
    expect(state.liveReadBack).toBe('0b9a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d');
  });

  it('forgets an unsettled draft when the next message starts', () => {
    const held = reduce([{ t: 'contact_draft', message: 'x' }]);
    expect(begin(held, 'next', false).draft).toBeNull();
  });

  it('drops the chips when the turn proposes a booking, and ignores an empty slots event', () => {
    const start = Date.UTC(2027, 0, 11, 8);
    const proposed = reduce([
      { t: 'slots', zone: 'UTC', starts: [start] },
      { t: 'text', v: 'Confirm below.' },
      {
        t: 'confirm_booking',
        proposal: { slot: new Date(start).toISOString(), topic: 'x' },
      },
      { t: 'done', remaining: 9 },
    ]);
    expect(proposed.items.map((item) => item.kind)).toEqual(['assistant']);
    const empty = reduce([
      { t: 'text', v: 'Hello' },
      { t: 'slots', zone: 'UTC', starts: [] },
      { t: 'done', remaining: 9 },
    ]);
    expect(empty.items.map((item) => item.kind)).toEqual(['assistant']);
  });

  it('shows the card and the chips when the slots come again after the proposal', () => {
    const start = Date.UTC(2027, 0, 11, 8);
    const proposal = { slot: new Date(start).toISOString(), topic: 'x' };
    const state = reduce([
      { t: 'slots', zone: 'UTC', starts: [start] },
      { t: 'text', v: 'The free times I have are shown below.' },
      { t: 'confirm_booking', proposal },
      { t: 'slots', zone: 'UTC', starts: [start] },
      { t: 'done', remaining: 9 },
    ]);
    expect(state.proposal).toEqual(proposal);
    expect(state.items.map((item) => item.kind)).toEqual([
      'assistant',
      'slots',
    ]);
  });

  it('keeps the session id', () => {
    expect(reduce([{ t: 'session', id: ID }]).sessionId).toBe(ID);
  });

  it('streams text, shows the tool step, and settles the message on done', () => {
    const writing = reduce([{ t: 'tool', name: 'get_pricing' }]);
    expect(writing).toMatchObject({ status: 'tool', tool: 'get_pricing' });
    const streaming = reduce(
      [
        { t: 'text', v: 'Hello ' },
        { t: 'text', v: 'there.' },
      ],
      writing,
    );
    expect(streaming).toMatchObject({
      status: 'writing',
      tool: null,
      streaming: 'Hello there.',
      items: [],
    });
    const done = applyEvent(streaming, { t: 'done', remaining: 17 });
    expect(done).toMatchObject({
      status: 'idle',
      streaming: '',
      remaining: 17,
    });
    expect(done.items).toEqual([
      { id: 1, kind: 'assistant', text: 'Hello there.' },
    ]);
  });

  it('adds a navigate item and a booking proposal', () => {
    const state = reduce([
      { t: 'navigate', page: 'home', section: 'faq', href: '/#faq' },
      { t: 'navigate', page: 'pricing', href: '/pricing' },
      {
        t: 'confirm_booking',
        proposal: {
          slot: '2027-01-05T01:00:00.000Z',
          topic: 'Automate our inbox',
        },
      },
    ]);
    expect(state.items).toEqual([
      { id: 1, kind: 'navigate', page: 'home', section: 'faq', href: '/#faq' },
      {
        id: 2,
        kind: 'navigate',
        page: 'pricing',
        section: null,
        href: '/pricing',
      },
    ]);
    expect(state.proposal?.topic).toBe('Automate our inbox');
  });

  it('keeps the partial text when the reply is cut', () => {
    const state = reduce([
      { t: 'text', v: 'Half' },
      { t: 'error', code: 'unavailable' },
      { t: 'done', remaining: 5 },
    ]);
    expect(state.cut).toBe(true);
    expect(
      state.items.map((item) => item.kind === 'assistant' && item.text),
    ).toEqual(['Half']);
  });

  it('records the user message and a failure', () => {
    const started = begin(EMPTY, 'Hi', true);
    expect(started).toMatchObject({
      status: 'verifying',
      items: [{ kind: 'user', text: 'Hi' }],
    });
    expect(fail(started, 'budget')).toMatchObject({
      status: 'idle',
      failure: 'budget',
    });
  });
});

function context(overrides: Partial<SendContext> = {}): SendContext {
  return {
    locale: 'en',
    page: '/pricing',
    timeZone: 'UTC',
    token: vi.fn(async () => 'tok'),
    resetToken: vi.fn(),
    newSession: 'new conversation',
    ...overrides,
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

// The store is module state: read it through a hook-free snapshot.
import { renderHook } from '@testing-library/react';
import { useChatState } from '@/lib/chat-store';

const state = () => renderHook(() => useChatState()).result.current;

beforeEach(() => {
  postChat.mockReset();
  track.mockReset();
  resetChat('en');
});

describe('send', () => {
  it('mints a token for the first message, then sends the session id', async () => {
    const ctx = context();
    postChat.mockResolvedValueOnce(
      ok(
        { t: 'session', id: ID },
        { t: 'text', v: 'Hi.' },
        { t: 'done', remaining: 19 },
      ),
    );
    await send('Hello', ctx);
    expect(ctx.token).toHaveBeenCalledTimes(1);
    expect(postChat.mock.calls[0]?.[0]).toMatchObject({
      locale: 'en',
      message: 'Hello',
      turnstileToken: 'tok',
    });
    expect(postChat.mock.calls[0]?.[0]).not.toHaveProperty('sessionId');
    expect(getChatSessionId()).toBe(ID);
    expect(state().items.map((item) => item.kind)).toEqual([
      'user',
      'assistant',
    ]);

    postChat.mockResolvedValueOnce(ok({ t: 'done', remaining: 18 }));
    await send('Again', ctx);
    expect(ctx.token).toHaveBeenCalledTimes(1);
    expect(postChat.mock.calls[1]?.[0]).toMatchObject({ sessionId: ID });
    expect(postChat.mock.calls[1]?.[0]).not.toHaveProperty('turnstileToken');
    expect(track).toHaveBeenCalledTimes(2);
    expect(track).toHaveBeenCalledWith('chat_message');
  });

  it('asks the contact page to open its message door when a draft arrives', async () => {
    const before = contactDoorAsk().count;
    postChat.mockResolvedValueOnce(
      ok(
        { t: 'contact_draft', message: 'Sync Xero.' },
        { t: 'done', remaining: 19 },
      ),
    );
    await send('Hello', context());
    expect(contactDoorAsk().count).toBe(before + 1);
  });

  it('ignores an empty message and a send while one is pending', async () => {
    await send('   ', context());
    expect(postChat).not.toHaveBeenCalled();
    let release: (value: unknown) => void = () => {};
    postChat.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const first = send('one', context());
    await vi.waitFor(() => expect(postChat).toHaveBeenCalledTimes(1));
    await send('two', context());
    expect(postChat).toHaveBeenCalledTimes(1);
    release(ok({ t: 'done', remaining: 1 }));
    await first;
  });

  it('starts a new session once when the old one expired, and says so', async () => {
    const ctx = context();
    postChat.mockResolvedValueOnce(
      ok({ t: 'session', id: ID }, { t: 'done', remaining: 19 }),
    );
    await send('one', ctx);
    postChat
      .mockResolvedValueOnce(failure('session'))
      .mockResolvedValueOnce(
        ok(
          { t: 'session', id: 'new-id' },
          { t: 'text', v: 'Ok.' },
          { t: 'done', remaining: 19 },
        ),
      );
    await send('two', ctx);
    expect(ctx.token).toHaveBeenCalledTimes(2);
    expect(postChat).toHaveBeenCalledTimes(3);
    expect(
      state().items.some(
        (item) => item.kind === 'notice' && item.text === 'new conversation',
      ),
    ).toBe(true);
    expect(state().sessionId).toBe('new-id');
  });

  it('retries a failed challenge once with a fresh token, then reports it', async () => {
    const ctx = context();
    postChat
      .mockResolvedValueOnce(failure('captcha'))
      .mockResolvedValueOnce(ok({ t: 'done', remaining: 19 }));
    await send('hello', ctx);
    expect(ctx.resetToken).toHaveBeenCalledTimes(1);
    expect(state().failure).toBeNull();
    resetChat('en');
    postChat.mockResolvedValue(failure('captcha'));
    await expect(send('hello', ctx)).resolves.toBe('hello');
    expect(state().failure).toBe('captcha');
    expect(state().items.some((item) => item.kind === 'user')).toBe(false);
  });

  it('reports a challenge that never produces a token', async () => {
    const unsent = await send(
      'hello',
      context({
        token: vi.fn(async () => {
          throw new Error('timeout');
        }),
      }),
    );
    expect(unsent).toBe('hello');
    expect(postChat).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ failure: 'captcha', status: 'idle' });
    expect(state().items).toEqual([]);
  });

  it('tracks a message only once the server took it', async () => {
    const ctx = context();
    postChat.mockResolvedValueOnce(failure('captcha'));
    postChat.mockResolvedValueOnce(failure('captcha'));
    await send('hello', ctx);
    postChat.mockResolvedValueOnce(failure('rate'));
    await send('hello', ctx);
    expect(track).not.toHaveBeenCalled();
    postChat.mockResolvedValueOnce(ok({ t: 'done', remaining: 19 }));
    await send('hello', ctx);
    expect(track).toHaveBeenCalledOnce();
    expect(track).toHaveBeenCalledWith('chat_message');
  });

  it('treats a cancelled challenge as a cancel: idle, no failure, no bubble, the message kept for the next panel', async () => {
    const unsent = await send(
      'hello',
      context({
        token: vi.fn(async () => {
          throw new ChallengeCancelled();
        }),
      }),
    );
    expect(unsent).toBe('hello');
    expect(postChat).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ failure: null, status: 'idle' });
    expect(state().items).toEqual([]);
    expect(unsentMessage()).toBe('hello');
    postChat.mockResolvedValue(ok({ t: 'done', remaining: 19 }));
    await send('again', context());
    expect(unsentMessage()).toBe('');
  });

  it.each(['rate', 'budget', 'unavailable', 'session-full'] as const)(
    'shows %s without retrying',
    async (error) => {
      postChat.mockResolvedValue(failure(error));
      await send('hello', context());
      expect(postChat).toHaveBeenCalledTimes(1);
      expect(state()).toMatchObject({ failure: error, status: 'idle' });
    },
  );

  it('settles an unfinished reply when the stream ends without done', async () => {
    postChat.mockResolvedValue(ok({ t: 'text', v: 'Half' }));
    await send('hello', context());
    expect(state()).toMatchObject({ status: 'idle', streaming: '' });
    expect(state().items.at(-1)).toMatchObject({
      kind: 'assistant',
      text: 'Half',
    });
  });
});

describe('a reset during a reply', () => {
  it('lets the old stream write nothing into the new conversation', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    async function* slow() {
      yield { t: 'session', id: 'old' } satisfies ChatEvent;
      await gate;
      yield { t: 'text', v: 'Late words. ' } satisfies ChatEvent;
      yield { t: 'done', remaining: 3 } satisfies ChatEvent;
    }
    postChat.mockResolvedValueOnce({ ok: true, events: slow() });
    const sending = send('hello', context());
    await vi.waitFor(() => expect(getChatSessionId()).toBe('old'));
    resetChat('es');
    release();
    await sending;
    expect(state()).toMatchObject({
      locale: 'es',
      items: [],
      streaming: '',
      sessionId: null,
      status: 'idle',
    });
    expect(getChatSessionId()).toBeNull();
  });
});

describe('resetting', () => {
  it('forgets the conversation and the session id when the language changes', async () => {
    postChat.mockResolvedValueOnce(
      ok({ t: 'session', id: ID }, { t: 'done', remaining: 19 }),
    );
    await send('hello', context());
    ensureLocale('en');
    expect(state().items).toHaveLength(1);
    ensureLocale('es');
    expect(state()).toMatchObject({ locale: 'es', items: [], sessionId: null });
    expect(getChatSessionId()).toBeNull();
  });

  it('closes the proposal when it is dismissed or the booking is done', () => {
    resetChat('en');
    setChatSessionId(null);
    addNotice('Booked.');
    expect(state().items).toEqual([{ id: 1, kind: 'notice', text: 'Booked.' }]);
    dismissProposal();
    expect(state().proposal).toBeNull();
  });
});

describe('holdTime', () => {
  const slot = '2027-01-11T08:00:00.000Z';
  async function shown() {
    resetChat('en');
    postChat.mockResolvedValueOnce(
      ok(
        { t: 'session', id: ID },
        { t: 'text', v: 'Press the button if it looks right.' },
        {
          t: 'read_back',
          id: '0b9a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d',
          slot,
          name: 'Ada Lovelace',
          email: 'ada@example.com',
          company: null,
        },
        { t: 'done', remaining: 18 },
      ),
    );
    await send('My name is Ada Lovelace, ada@example.com', context());
  }

  beforeEach(() => {
    postHold.mockReset();
    track.mockReset();
  });

  it('holds once: the held notice, one book_request, and no second press', async () => {
    await shown();
    postHold.mockResolvedValue({ kind: 'held', repeated: false });
    expect(await holdTime('0b9a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d')).toEqual({
      kind: 'held',
      repeated: false,
    });
    expect(postHold).toHaveBeenCalledWith(
      ID,
      '0b9a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d',
    );
    expect(track).toHaveBeenCalledWith('book_request');
    const { result } = renderHook(() => useChatState());
    expect(result.current.items.filter((item) => item.kind === 'held')).toEqual(
      [expect.objectContaining({ slot })],
    );
    expect(await holdTime('0b9a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d')).toBeNull();
    expect(postHold).toHaveBeenCalledTimes(1);
  });

  it('keeps the button after a transient failure, and links the booking page when the conversation expired', async () => {
    await shown();
    postHold.mockResolvedValueOnce({ kind: 'retry' });
    expect(await holdTime('0b9a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d')).toEqual({
      kind: 'retry',
    });
    const { result } = renderHook(() => useChatState());
    expect(result.current.liveReadBack).toBe(
      '0b9a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d',
    );
    expect(result.current.hold).toBe('idle');
    postHold.mockResolvedValueOnce({ kind: 'expired' });
    expect(await holdTime('0b9a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d')).toEqual({
      kind: 'expired',
    });
    const { result: after } = renderHook(() => useChatState());
    expect(after.current.liveReadBack).toBeNull();
    expect(after.current.items.at(-1)).toMatchObject({ kind: 'expired' });
  });

  it('retires the button after a refusal, keeps it after a network error, and ignores an old id', async () => {
    await shown();
    expect(await holdTime('11111111-2222-4333-8444-555555555555')).toBeNull();
    postHold.mockResolvedValueOnce({ kind: 'error' });
    expect(await holdTime('0b9a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d')).toEqual({
      kind: 'error',
    });
    postHold.mockResolvedValueOnce({ kind: 'disposable' });
    expect(await holdTime('0b9a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d')).toEqual({
      kind: 'disposable',
    });
    expect(await holdTime('0b9a1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d')).toBeNull();
    expect(track).not.toHaveBeenCalledWith('book_request');
  });
});
