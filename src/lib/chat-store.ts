import { useSyncExternalStore } from 'react';
import { ChallengeCancelled } from '@/lib/challenge-cancel';
import { postChat, postHold } from '@/lib/chat-client';
import type {
  ChatError,
  ChatEvent,
  HoldOutcome,
  Proposal,
  ReadBack,
} from '@/lib/chat-events';
import { setChatSessionId } from '@/lib/chat-session';
import { offeredTimes, withoutListedTimes } from '@/lib/chat-slot-text';
import { showContactForm } from '@/lib/contact-door';
import type { Locale } from '@/lib/i18n';
import type { NavigateSection, NavigateTarget } from '@/lib/navigate';
import { track } from '@/lib/track';

type ItemBody =
  | { kind: 'user' | 'assistant' | 'notice'; text: string }
  | { kind: 'slots'; zone: string; starts: readonly number[] }
  | { kind: 'contactDraft'; message: string }
  // The details the assistant shows back, with the consent line.
  | { kind: 'readBack'; readBack: ReadBack }
  // A time held from the conversation: the panel words the notice.
  | { kind: 'held'; slot: string }
  // The conversation expired before the hold: a link to the booking door.
  | { kind: 'expired' }
  | {
      kind: 'navigate';
      page: NavigateTarget;
      section: NavigateSection | null;
      href: string;
    };

export type ChatItem = ItemBody & { id: number };

type ChatStatus = 'idle' | 'verifying' | 'writing' | 'tool';

export type ChatState = {
  locale: Locale | null;
  sessionId: string | null;
  items: readonly ChatItem[];
  streaming: string;
  status: ChatStatus;
  tool: string | null;
  remaining: number | null;
  proposal: Proposal | null;
  failure: ChatError | null;
  cut: boolean;
  // The times check_availability returned this turn: chips under the reply
  // once it settles; dropped if the turn proposes a booking.
  slots: TurnSlots | null;
  // The message the assistant drafted for the contact form: a card under the
  // reply once it settles.
  draft: string | null;
  // The booking details shown back this turn: under the reply once it settles.
  readBack: ReadBack | null;
  // The read-back whose button still works (the latest one shown), and its
  // press: a newer read-back or a refused hold retires it.
  liveReadBack: string | null;
  hold: 'idle' | 'holding' | 'held';
  nextId: number;
};

export type TurnSlots = { zone: string; starts: readonly number[] };

export const EMPTY: ChatState = {
  locale: null,
  sessionId: null,
  items: [],
  streaming: '',
  status: 'idle',
  tool: null,
  remaining: null,
  proposal: null,
  failure: null,
  cut: false,
  slots: null,
  draft: null,
  readBack: null,
  liveReadBack: null,
  hold: 'idle',
  nextId: 1,
};

function push(
  state: ChatState,
  item: ItemBody,
): Pick<ChatState, 'items' | 'nextId'> {
  return {
    items: [...state.items, { ...item, id: state.nextId }],
    nextId: state.nextId + 1,
  };
}

// The reply as shown: without the bare list of times the chips carry (the
// prompt asks for none; this is the safety net).
export function shownText(text: string, slots: TurnSlots | null): string {
  return slots === null
    ? text.trim()
    : withoutListedTimes(text, offeredTimes(slots.starts, slots.zone));
}

// The text streamed so far becomes a finished message (the visible swap that
// screen readers announce once), then the turn's chips.
function settle(state: ChatState): ChatState {
  const text = shownText(state.streaming, state.slots);
  const withText =
    text === ''
      ? state
      : { ...state, ...push(state, { kind: 'assistant', text }) };
  const withDraft =
    state.draft === null
      ? withText
      : {
          ...withText,
          ...push(withText, { kind: 'contactDraft', message: state.draft }),
        };
  const withChips =
    state.slots === null
      ? withDraft
      : { ...withDraft, ...push(withDraft, { kind: 'slots', ...state.slots }) };
  const withReadBack =
    state.readBack === null
      ? withChips
      : {
          ...withChips,
          ...push(withChips, { kind: 'readBack', readBack: state.readBack }),
        };
  return {
    ...withReadBack,
    ...(state.readBack === null
      ? {}
      : { liveReadBack: state.readBack.id, hold: 'idle' as const }),
    streaming: '',
    slots: null,
    draft: null,
    readBack: null,
    tool: null,
    status: 'idle',
  };
}

export function applyEvent(state: ChatState, event: ChatEvent): ChatState {
  switch (event.t) {
    case 'session':
      return { ...state, sessionId: event.id };
    case 'tool':
      return { ...state, status: 'tool', tool: event.name };
    case 'text':
      return {
        ...state,
        status: 'writing',
        tool: null,
        streaming: state.streaming + event.v,
      };
    case 'navigate':
      return {
        ...state,
        ...push(state, {
          kind: 'navigate',
          page: event.page,
          section: event.section ?? null,
          href: event.href,
        }),
      };
    case 'contact_draft':
      return { ...state, draft: event.message };
    case 'slots':
      return {
        ...state,
        slots:
          event.starts.length === 0
            ? null
            : { zone: event.zone, starts: event.starts },
      };
    case 'confirm_booking':
      return { ...state, proposal: event.proposal, slots: null };
    case 'read_back':
      return {
        ...state,
        slots: null,
        readBack: {
          id: event.id,
          slot: event.slot,
          name: event.name,
          email: event.email,
          company: event.company,
        },
      };
    case 'error':
      return { ...state, cut: true };
    case 'done':
      return { ...settle(state), remaining: event.remaining };
  }
}

export function begin(
  state: ChatState,
  text: string,
  verifying: boolean,
): ChatState {
  return {
    ...state,
    ...push(state, { kind: 'user', text }),
    status: verifying ? 'verifying' : 'writing',
    failure: null,
    cut: false,
    slots: null,
    draft: null,
    readBack: null,
  };
}

export function fail(state: ChatState, error: ChatError): ChatState {
  return { ...settle(state), failure: error };
}

// The check failed, so nothing was sent: the visitor's bubble leaves the log
// (the panel gives the text back) and the failure shows.
function unverified(current: ChatState, id: number): ChatState {
  return fail(
    { ...current, items: current.items.filter((item) => item.id !== id) },
    'captcha',
  );
}

let state: ChatState = EMPTY;
// A message that never reached the server because the panel closed during the
// check: the next panel starts with it in the composer.
let unsentText = '';
let controller: AbortController | null = null;
const listeners = new Set<() => void>();

function set(next: ChatState): void {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function snapshot(): ChatState {
  return state;
}

export function chatIdle(): boolean {
  return state.status === 'idle';
}

export function useChatState(): ChatState {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function unsentMessage(): string {
  return unsentText;
}

export function resetChat(locale: Locale): void {
  controller?.abort();
  controller = null;
  unsentText = '';
  setChatSessionId(null);
  set({ ...EMPTY, locale });
}

// A conversation belongs to one language: opening the panel on the other site starts fresh.
export function ensureLocale(locale: Locale): void {
  if (state.locale !== locale) resetChat(locale);
}

export function dismissProposal(): void {
  set({ ...state, proposal: null });
}

// The press of "Yes, hold this time" under the live read-back. The server holds
// the time; a held one becomes the "Held for …" notice, even when a newer
// read-back arrived meanwhile (a conversation holds once, so no button stays).
// A definitive refusal retires the button; a transient one keeps it.
export async function holdTime(
  readBackId: string,
): Promise<HoldOutcome | null> {
  const sessionId = state.sessionId;
  if (
    sessionId === null ||
    state.liveReadBack !== readBackId ||
    state.hold !== 'idle'
  ) {
    return null;
  }
  const item = state.items.find(
    (entry) => entry.kind === 'readBack' && entry.readBack.id === readBackId,
  );
  const slot = item?.kind === 'readBack' ? item.readBack.slot : null;
  set({ ...state, hold: 'holding' });
  const outcome = await postHold(sessionId, readBackId);
  const live = state.liveReadBack === readBackId;
  if (outcome.kind === 'held') {
    if (!outcome.repeated) track('book_request');
    set({
      ...state,
      hold: 'held',
      liveReadBack: null,
      ...(slot === null || outcome.repeated
        ? {}
        : push(state, { kind: 'held', slot })),
    });
  } else if (outcome.kind === 'expired') {
    set({
      ...state,
      hold: 'idle',
      liveReadBack: null,
      ...push(state, { kind: 'expired' }),
    });
  } else if (!live) {
    // A newer read-back owns the button now.
  } else if (
    outcome.kind === 'retry' ||
    outcome.kind === 'rate' ||
    outcome.kind === 'error' ||
    outcome.kind === 'busy'
  ) {
    set({ ...state, hold: 'idle' });
  } else {
    set({ ...state, hold: 'idle', liveReadBack: null });
  }
  return outcome;
}

export function addNotice(text: string): void {
  set({ ...state, proposal: null, ...push(state, { kind: 'notice', text }) });
}

export type SendContext = {
  locale: Locale;
  page: string;
  timeZone: string;
  token: () => Promise<string>;
  resetToken: () => void;
  newSession: string;
};

type Source = { sessionId: string } | { turnstileToken: string };

async function source(
  viaSession: boolean,
  context: SendContext,
): Promise<Source | 'cancelled' | null> {
  if (viaSession && state.sessionId !== null) {
    return { sessionId: state.sessionId };
  }
  try {
    return { turnstileToken: await context.token() };
  } catch (error) {
    return error instanceof ChallengeCancelled ? 'cancelled' : null;
  }
}

// Stops reading the moment the conversation was reset: events of an old stream
// must never land in a fresh chat.
async function consume(
  events: AsyncIterable<ChatEvent>,
  signal: AbortSignal,
): Promise<void> {
  for await (const event of events) {
    if (signal.aborted) return;
    set(applyEvent(state, event));
    if (event.t === 'session') setChatSessionId(event.id);
    if (event.t === 'contact_draft') showContactForm();
  }
  if (!signal.aborted && state.status !== 'idle') set(settle(state));
}

// Resolves to the message when the bot check failed (or the panel closed
// during it) and nothing was sent.
export async function send(
  text: string,
  context: SendContext,
): Promise<string | null> {
  const message = text.trim();
  if (message === '' || state.status !== 'idle') return null;
  const abort = new AbortController();
  controller = abort;
  let viaSession = state.sessionId !== null;
  const userId = state.nextId;
  unsentText = '';
  set(begin(state, message, !viaSession));
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const origin = await source(viaSession, context);
    // A reset conversation is somebody else's now.
    if (abort.signal.aborted) return null;
    if (origin === 'cancelled') {
      // The visitor closed the panel mid-check: the bubble goes, the message
      // is kept for the next panel, and nothing reports a failed check.
      set(
        settle({
          ...state,
          items: state.items.filter((item) => item.id !== userId),
        }),
      );
      unsentText = message;
      return message;
    }
    if (origin === null) {
      set(unverified(state, userId));
      return message;
    }
    set({ ...state, status: 'writing' });
    const response = await postChat(
      {
        locale: context.locale,
        message,
        page: context.page,
        timeZone: context.timeZone,
        ...origin,
      },
      abort.signal,
    );
    if (abort.signal.aborted) return null;
    if (response.ok) {
      track('chat_message');
      await consume(response.events, abort.signal);
      return null;
    }
    if (response.error === 'session' && viaSession) {
      setChatSessionId(null);
      set({
        ...state,
        sessionId: null,
        ...push(state, { kind: 'notice', text: context.newSession }),
        status: 'verifying',
      });
      viaSession = false;
      continue;
    }
    if (response.error === 'captcha' && !viaSession) {
      context.resetToken();
      continue;
    }
    set(fail(state, response.error));
    return null;
  }
  set(unverified(state, userId));
  return message;
}
