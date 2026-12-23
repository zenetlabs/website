import {
  isStepCount,
  type LanguageModel,
  type ModelMessage,
  streamText,
} from 'ai';
import { DEFAULT_ZONE } from '@/content/booking-rules';
import { loadHomeContent, loadPricingContent } from '@/content/load';
import { CHAT_LIMITS } from '@/lib/assistant-limits';
import type { ChatError, ChatEvent, Proposal } from '@/lib/chat-events';
import { GUARD_STATUS } from '@/lib/guard-error';
import type { Locale } from '@/lib/i18n';
import { isRecord } from '@/lib/is-record';
import { type NavigateTarget, navigateHref } from '@/lib/navigate';
import { isLiveHost } from '@/lib/redirects';
import { canonicalZone } from '@/lib/slots';
import { noop, utcDay } from '@/lib/time';
import type { BookingDeps } from '@/server/booking';
import {
  domainsIn,
  guardSentence,
  holdFallback,
  numbersIn,
  officialAmounts,
  replacesReply,
  SentenceBuffer,
  saysUnknown,
  tidySentence,
  toolNumbers,
  UNKNOWN_FALLBACK,
  UNLISTED_TOOL,
  withoutControlMarkup,
} from '@/server/chat/guard';
import {
  asksAvailability,
  asksForForm,
  asksOnlyToOpen,
  asksOversight,
  bookingIntent,
  correctsOrChooses,
  faqTopic,
  messageIntent,
  requestedDays,
  resolvedDays,
  unlistedTool,
} from '@/server/chat/intent';
import { replyLanguage } from '@/server/chat/language';
import { chatCallOptions } from '@/server/chat/model';
import {
  lastStepNote,
  systemPrompt,
  turnContext,
  VISITOR_BOUNDARY,
} from '@/server/chat/prompt';
import { relatedPage } from '@/server/chat/related-page';
import { chatRequestSchema, splitTest } from '@/server/chat/schema';
import {
  namesTime,
  type OfferedSlot,
  slotBelow,
  slotsOf,
  toolSlots,
} from '@/server/chat/slot-guard';
import {
  claimTurn,
  countAddressTurn,
  createSession,
  history,
  persistTurn,
  refuse,
  reserveNeurons,
  saveReadBack,
  todayNeurons,
} from '@/server/chat/store';
import { emailsIn } from '@/server/chat/text';
import {
  aiTools,
  type BookingDetails,
  chatToolNames,
  chatTools,
  openingTools,
  proposalMade,
} from '@/server/chat/tools';
import {
  estimateTokens,
  NO_USAGE,
  neuronsFor,
  reservationFor,
  type TurnUsage,
} from '@/server/chat/usage';
import { CONSENT_VERSION } from '@/server/lead-fields';
import { ipBucket, type Limiter } from '@/server/rate-limit';
import { gate, verifyHuman } from '@/server/request';
import { errorName, jsonError } from '@/server/responses';
import type { ClientTool } from '@/server/tools/types';
import type { ChatModelId } from '../../../site.config';

const MAX_BODY_BYTES = 8192;
const MAX_STEPS = 4;
const MAX_OUTPUT_TOKENS = 600;
const SLOT_TOOLS = new Set(['check_availability', 'book_meeting']);

export type ChatDeps = BookingDeps & {
  limiter: Limiter;
  turnstileSecret: () => Promise<string>;
  now: () => number;
  // `served` hears which model answered each request of the turn.
  model: (
    sessionId: string,
    served: (model: ChatModelId) => void,
  ) => Promise<LanguageModel | null>;
};

const STATUS = {
  ...GUARD_STATUS,
  session: 404,
  'session-full': 409,
  budget: 503,
} as const satisfies Record<ChatError, number>;

function reject(error: ChatError): Response {
  return jsonError(error, STATUS[error]);
}

// A refusal before the session exists leaves no row behind, so it is logged
// with its stage: otherwise "the assistant can't reply" has no trace at all.
// A rate refusal is the limiter doing its job, and the noisiest, so it is not.
function refused(error: ChatError, stage: string): Response {
  if (error !== 'rate') console.warn('chat: refused', { stage, code: error });
  return reject(error);
}

const encoder = new TextEncoder();

function encodeEvent(event: ChatEvent): Uint8Array {
  return encoder.encode(`${JSON.stringify(event)}\n`);
}

type Turn = {
  deps: ChatDeps;
  model: LanguageModel;
  sessionId: string;
  isNew: boolean;
  locale: Locale;
  message: string;
  page: string;
  timeZone: string;
  remaining: number;
  reserved: number;
  hostname: string;
  // A time was held from this conversation: no second hold, and a reply may say so.
  held: boolean;
  // That hold still waits for the visitor's Confirm in the email.
  holdPending: boolean;
  // The visitor confirmed it from the email.
  holdConfirmed: boolean;
  // The address in the session's live read-back, the visitor's own.
  readBackEmail: string | null;
  // Its button still works.
  readBackLive: boolean;
  // Which model answered each request, in order (the fallback's included).
  servedBy: readonly ChatModelId[];
  emit: (event: ChatEvent) => void;
};

type Outcome = {
  shown: string;
  guards: number;
  failed: boolean;
  responseMessages: ModelMessage[];
  // What the SDK reported for the whole turn, when it got that far.
  usage: TurnUsage | null;
  // What the steps that finished reported, for a turn that failed half-way.
  completed: TurnUsage;
  // Those steps priced at the rates of the model that answered each one.
  stepNeurons: number;
  fallbacks: number;
  tools: string[];
  steps: number;
  firstTextMs: number | null;
  promptChars: number;
  historyChars: number;
};

function newOutcome(): Outcome {
  return {
    shown: '',
    guards: 0,
    failed: false,
    responseMessages: [],
    usage: null,
    completed: { ...NO_USAGE },
    stepNeurons: 0,
    fallbacks: 0,
    tools: [],
    steps: 0,
    firstTextMs: null,
    promptChars: 0,
    historyChars: 0,
  };
}

type StepUsage = {
  inputTokens: number | undefined;
  inputTokenDetails: { cacheReadTokens: number | undefined };
  outputTokens: number | undefined;
};

function usageOf(step: StepUsage): TurnUsage {
  return {
    inputTokens: step.inputTokens ?? 0,
    cachedInputTokens: step.inputTokenDetails.cacheReadTokens ?? 0,
    outputTokens: step.outputTokens ?? 0,
  };
}

const ANNOUNCEMENT_WORDS = 15;

// Text that only announces the page ("I've opened our pricing page for you."):
// one short sentence, so the answer is still to come.
function onlyAnnounces(text: string): boolean {
  const trimmed = text.trim();
  const sentences = trimmed.split(/[.!?…]+(?:\s+|$)/).filter(Boolean);
  return (
    sentences.length <= 1 && trimmed.split(/\s+/).length <= ANNOUNCEMENT_WORDS
  );
}

// A step that wrote its answer and only opened something is the whole reply:
// a client tool returns nothing to read, and a further step only restates the
// text. A contact draft counts only when it was shown (not repeated or dropped).
function answeredAndOpened(opening: ReadonlyMap<string, ClientTool['opens']>) {
  return ({
    steps,
  }: {
    steps: ReadonlyArray<{
      text: string;
      toolCalls: ReadonlyArray<{ toolName: string }>;
      toolResults: ReadonlyArray<{ toolName: string; output?: unknown }>;
    }>;
  }): boolean => {
    const last = steps.at(-1);
    const text = withoutControlMarkup(last?.text ?? '');
    if (
      last === undefined ||
      text.trim() === '' ||
      onlyAnnounces(text) ||
      last.toolCalls.length === 0
    ) {
      return false;
    }
    return last.toolCalls.every((call) => {
      const opens = opening.get(call.toolName);
      if (opens === undefined) return false;
      return (
        opens === 'page' ||
        last.toolResults.some(
          (result) =>
            result.toolName === call.toolName &&
            isRecord(result.output) &&
            result.output.status === 'shown',
        )
      );
    });
  };
}

// The text of a stored visitor message (a string, or text parts).
function userText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part: unknown) =>
      isRecord(part) && typeof part.text === 'string' ? part.text : '',
    )
    .join(' ');
}

// The details shown back become the session's live read-back (a new id, so an
// older button stops working). Null when they could not be stored.
async function showReadBack(
  turn: Turn,
  readBack: { details: BookingDetails; topic: string },
): Promise<string | null> {
  const id = crypto.randomUUID();
  try {
    await saveReadBack(turn.deps.db, turn.sessionId, {
      id,
      ...readBack.details,
      topic: readBack.topic,
      locale: turn.locale,
      timeZone: turn.timeZone,
      consentVersion: CONSENT_VERSION,
      state: 'shown',
      claimedAt: null,
      result: null,
    });
    return id;
  } catch (error) {
    console.error('chat: read-back failed', {
      session: turn.sessionId,
      code: errorName(error),
    });
    return null;
  }
}

async function modelTurn(turn: Turn, outcome: Outcome): Promise<void> {
  const { deps, locale } = turn;
  const started = Date.now();
  const names = chatToolNames(deps.site);
  const language = replyLanguage(turn.message, locale);
  const [past, { services }, system, { faq }, { faq: replyFaq }] =
    await Promise.all([
      history(deps.db, turn.sessionId),
      loadPricingContent(locale),
      systemPrompt(locale, deps.site, names),
      loadHomeContent(locale),
      loadHomeContent(language),
    ]);
  const allowed = new Set([
    ...officialAmounts(services),
    ...toolNumbers(past.messages),
  ]);
  // The visitor's own addresses (the live read-back's, and those typed in the
  // loaded history or this message), built once for the turn: a reply may
  // read them back, and book_meeting takes no other. Never in a draft.
  const typed = [
    ...past.messages.flatMap((message) =>
      message.role === 'user' ? [userText(message.content)] : [],
    ),
    turn.message,
  ];
  const allowedEmails = new Set([
    ...(turn.readBackEmail === null ? [] : [turn.readBackEmail]),
    ...typed.flatMap(emailsIn),
  ]);
  const allowedDomains = new Set([
    ...typed.flatMap(domainsIn),
    ...[...allowedEmails].map((address) => address.split('@')[1] ?? ''),
  ]);
  const now = deps.now();
  const booking = deps.site.booking.published;
  // One accumulator for the slot guard and the chips: the chips are the times
  // check_availability (or a missed book_meeting) returned in this turn, from
  // `pastSlots` on.
  const slots = toolSlots(past.messages);
  const pastSlots = slots.length;
  // With booking dark there is no calendar to offer from, and no slot check.
  const offeredSlots = booking ? slots : undefined;
  // An availability turn: booking is on and the visitor asks about free times
  // (or follows times already shown). It gets today and tomorrow and the
  // exact days the message names ("el domingo", "¿lunes o martes?").
  const availability =
    booking && (slots.length > 0 || asksAvailability(turn.message));
  const visitorDays = availability
    ? resolvedDays(turn.message, now, turn.timeZone)
    : [];
  // A visitor who asks for a call gets the calendar on the first step, not a
  // question about whether to look at it. So does one who, after times were
  // shown and before any card, names a day and no time while asking about
  // times or correcting a choice ("Sorry, I meant Tuesday"): that is a day to
  // look at, never a time to book.
  const forceAvailability =
    booking &&
    (slots.length === 0
      ? bookingIntent(turn.message)
      : visitorDays.length > 0 &&
        !namesTime(turn.message) &&
        !proposalMade(past.messages) &&
        (asksAvailability(turn.message) || correctsOrChooses(turn.message)));
  // The market's FAQ answers the market questions; who owns the code is the
  // same everywhere, so it is quoted in the language of the reply.
  const answerOf = (id: string, entries = faq) =>
    entries.find((entry) => entry.id === id)?.answer ?? null;
  const topic = faqTopic(turn.message);
  const ownership = answerOf('ownership', replyFaq);
  const tool = unlistedTool(turn.message, answerOf('tools') ?? '');
  const toolCopy = UNLISTED_TOOL[language];
  const unlisted =
    tool === null
      ? undefined
      : {
          name: tool,
          answer: `${toolCopy.answer(tool)} ${booking ? toolCopy.booking : toolCopy.contact}`,
        };
  const facts =
    ownership === null
      ? undefined
      : { ownership, ...(unlisted ? { unlisted } : {}) };
  // The refusal sentence belongs to off-topic and injection messages only.
  const intent = messageIntent(turn.message);
  // The booking details turn: times were offered or a read-back shows, and the
  // visitor sends an address.
  const detailsTurn =
    booking &&
    (slots.length > 0 || turn.readBackLive) &&
    emailsIn(turn.message).length > 0;
  const refusal =
    intent === 'injection' ||
    (topic === null &&
      !detailsTurn &&
      intent !== 'on-topic' &&
      !asksAvailability(turn.message));
  let refusalDropped = false;
  // The sentence before the one being checked was taken out.
  let lastDropped = false;
  // The time and the messages left change every turn, so they ride with the
  // visitor's message and the system prompt stays one cacheable prefix.
  const context = turnContext({
    locale,
    now,
    timeZone: turn.timeZone,
    page: turn.page,
    remaining: turn.remaining,
    language,
    official:
      topic === null
        ? null
        : answerOf(
            topic,
            topic === 'ownership' || topic === 'mistakes' ? replyFaq : faq,
          ),
    topic,
    oversight: topic === 'mistakes' && asksOversight(turn.message),
    openOnly: asksOnlyToOpen(turn.message),
    booking,
    unlisted: unlisted ?? null,
    availability,
    days: visitorDays,
  });

  outcome.promptChars = system.length + context.length;
  outcome.historyChars = past.chars;
  const buffer = new SentenceBuffer();
  const offered = new Set<NavigateTarget>();
  // After a leak the model is read to its end and ignored: aborting a stream in
  // flight makes the SDK throw inside its own pipeline.
  let stopped = false;
  // After a replaced sentence the rest of the model's text is dropped; its
  // tool calls still run.
  let muted = false;

  // A new step's text starts a new paragraph: steps are streamed back to back.
  let newStep = false;
  // What earlier steps said this turn, so a step that restates it adds nothing.
  // Repeats inside one step stay (the same time under two days of a list).
  const earlier = new Set<string>();
  let current: string[] = [];
  // What the visitor has read since the last tool call.
  let sinceCall = '';
  const say = (raw: string) => {
    // No blank lines before the first words (what a removed block leaves).
    if (raw === '' || (outcome.shown === '' && raw.trim() === '')) return;
    const joined =
      newStep && outcome.shown !== '' && !/\s$/.test(outcome.shown);
    const sentence = tidySentence(raw, joined ? '\n' : outcome.shown);
    const key = sentence.trim().toLowerCase().replace(/\s+/g, ' ');
    if (key !== '' && earlier.has(key)) return;
    current.push(key);
    const text = joined ? `\n\n${sentence.trimStart()}` : sentence;
    newStep = false;
    outcome.shown += text;
    sinceCall += text;
    outcome.firstTextMs ??= Date.now() - started;
    turn.emit({ t: 'text', v: text });
  };
  const offer = (page: NavigateTarget, href = navigateHref(locale, page)) => {
    if (offered.has(page)) return;
    offered.add(page);
    turn.emit({ t: 'navigate', page, href });
  };
  // The reply pointed at the chips; a proposal that lands later in the same
  // step clears them, so they are sent again after the booking card.
  let pointedAtChips = false;
  // book_meeting was asked for a time that was not free; its answer carried
  // that day's free times, which are the chips from then on (never cut by
  // times shown earlier in the turn), so the pointer at them is true.
  let missed = false;
  let recovered: OfferedSlot[] | null = null;
  const chipSlots = () => recovered ?? slots.slice(pastSlots);
  let markupDropped = false;
  const dropMarkup = () => {
    markupDropped = true;
    outcome.guards += 1;
    console.log('chat: guard', { session: turn.sessionId, kind: 'markup' });
  };
  const flush = () => {
    speak(buffer.flush());
    if (buffer.takeRemoved()) dropMarkup();
  };
  const speak = (sentence: string) => {
    if (stopped || muted) return;
    const chips =
      slots.length > pastSlots &&
      pending.proposal === null &&
      pending.readBack === null;
    const guarded = guardSentence(sentence, {
      locale,
      allowed,
      previous: outcome.shown,
      language,
      now,
      slots: offeredSlots,
      chips,
      missed,
      visitorDays,
      facts,
      refusal,
      stripped: lastDropped,
      oversight: topic === 'mistakes' && asksOversight(turn.message),
      allowedEmails,
      allowedDomains,
      // Only the hold button holds a time; until it has, no reply says so.
      ...(booking ? { held: turn.held } : {}),
      readBack: turn.readBackLive || pending.readBack !== null,
      pending: turn.holdPending,
      confirmed: turn.holdConfirmed,
    });
    if (sentence.trim() !== '') lastDropped = guarded.text.trim() === '';
    if (guarded.guard === 'refusal') refusalDropped = true;
    if (guarded.guard === 'markup') dropMarkup();
    else if (guarded.guard !== null) {
      outcome.guards += 1;
      console.log('chat: guard', {
        session: turn.sessionId,
        kind: guarded.guard,
      });
    }
    say(guarded.text);
    if (guarded.guard === 'price') offer('pricing');
    if (
      guarded.guard === 'slot' ||
      guarded.guard === 'time' ||
      guarded.guard === 'calendar'
    ) {
      if (chips) pointedAtChips = true;
      offer('book');
    }
    if (guarded.guard === 'leak') stopped = true;
    else if (replacesReply(guarded.guard)) muted = true;
  };

  let drafted = false;
  const pending: {
    proposal: Proposal | null;
    readBack: { details: BookingDetails; topic: string } | null;
  } = { proposal: null, readBack: null };
  const tools = chatTools({
    locale,
    timeZone: turn.timeZone,
    language,
    requestedDays: requestedDays(turn.message, now, turn.timeZone),
    site: deps.site,
    run: {
      now,
      channel: 'chat',
      hostname: turn.hostname,
      consentAt: null,
      attribution: null,
      chatSessionId: null,
      deps,
    },
    onNavigate: (event) => {
      if (stopped) return;
      offered.add(event.page);
      turn.emit({ t: 'navigate', ...event });
    },
    onProposal: (next) => {
      pending.proposal = next;
    },
    formAsked: asksForForm(turn.message),
    visitorEmails: allowedEmails,
    held: turn.held,
    onReadBack: (readBack) => {
      pending.readBack = readBack;
    },
    onContactDraft: (message) => {
      if (drafted) return 'already_shown';
      if (stopped || muted) return 'dropped';
      // The draft is the model's text going to the visitor: the same leak,
      // price and claim checks as a reply sentence. A leak ends the turn.
      const guarded = guardSentence(message, {
        locale,
        allowed,
        now,
        language,
        slots: offeredSlots,
        facts,
      });
      if (guarded.guard !== null) {
        outcome.guards += 1;
        console.log('chat: guard', {
          session: turn.sessionId,
          kind: guarded.guard,
        });
        if (guarded.guard === 'leak') stopped = true;
        return 'dropped';
      }
      drafted = true;
      turn.emit({ t: 'contact_draft', message });
      return 'shown';
    },
  });

  const result = streamText({
    model: turn.model,
    instructions: system,
    messages: [
      ...past.messages,
      {
        role: 'user',
        content: [
          { type: 'text', text: context },
          { type: 'text', text: VISITOR_BOUNDARY },
          { type: 'text', text: turn.message },
        ],
      },
    ],
    tools: aiTools(tools),
    activeTools: names,
    stopWhen: [
      isStepCount(MAX_STEPS),
      () => stopped,
      answeredAndOpened(openingTools(deps.site)),
    ],
    prepareStep: ({ stepNumber, messages }) => {
      // The tools are still sent, so the model is also told to answer now, or
      // it writes its next call as text. A last message of this step only: the
      // prompt, history and tool results stay cached, and it is never stored.
      if (stepNumber >= MAX_STEPS - 1) {
        return {
          toolChoice: 'none',
          messages: [
            ...messages,
            { role: 'user', content: lastStepNote(locale, language) },
          ],
        };
      }
      if (stepNumber === 0 && forceAvailability) {
        return {
          toolChoice: { type: 'tool', toolName: 'check_availability' },
        };
      }
      return {};
    },
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    ...chatCallOptions(deps.server.assistant.model),
    onError: noop,
  });

  for await (const part of result.stream) {
    if (part.type === 'finish-step') {
      outcome.steps += 1;
      const step = usageOf(part.usage);
      // The fallback answered this request: priced at its own rates.
      const servedBy =
        turn.servedBy[outcome.steps - 1] ?? deps.server.assistant.model;
      if (servedBy !== deps.server.assistant.model) outcome.fallbacks += 1;
      outcome.stepNeurons += neuronsFor(servedBy, step);
      outcome.completed = {
        inputTokens: outcome.completed.inputTokens + step.inputTokens,
        cachedInputTokens:
          outcome.completed.cachedInputTokens + step.cachedInputTokens,
        outputTokens: outcome.completed.outputTokens + step.outputTokens,
      };
    }
    if (stopped) continue;
    switch (part.type) {
      case 'text-start':
        newStep = true;
        for (const key of current) earlier.add(key);
        current = [];
        break;
      case 'text-delta':
        for (const sentence of buffer.push(part.text)) speak(sentence);
        break;
      case 'text-end':
        flush();
        break;
      case 'tool-call':
        sinceCall = '';
        outcome.tools.push(part.toolName);
        turn.emit({ t: 'tool', name: part.toolName });
        break;
      case 'tool-result': {
        for (const value of numbersIn(part.output)) allowed.add(value);
        // check_availability's times, or the free times a book_meeting for a
        // time that was not free answered with.
        const free = SLOT_TOOLS.has(part.toolName) ? slotsOf(part.output) : [];
        if (part.toolName === 'book_meeting' && free.length > 0) {
          missed = true;
          recovered = free;
        }
        if (part.toolName === 'check_availability' || free.length > 0) {
          slots.push(...free);
          // Before any text, so the panel never shows a list that then goes.
          const shown = turnSlots(chipSlots());
          if (shown !== null && !stopped) turn.emit(shown);
        }
        break;
      }
      case 'tool-error':
        console.error('chat: tool failed', {
          session: turn.sessionId,
          code: errorName(part.error),
        });
        break;
      case 'error':
        outcome.failed = true;
        console.error('chat: model failed', {
          session: turn.sessionId,
          code: errorName(part.error),
        });
        stopped = true;
        break;
      default:
        break;
    }
  }
  if (!stopped) flush();
  if (pending.proposal !== null && !stopped) {
    turn.emit({ t: 'confirm_booking', proposal: pending.proposal });
    const chips = pointedAtChips ? turnSlots(chipSlots()) : null;
    if (chips !== null) turn.emit(chips);
  }
  // The details shown back with the consent line and the hold button: after
  // the text, so the block sits under the reply.
  // Stored as the session's live read-back only once the turn shows it, so a
  // stopped or failed turn keeps the previous button working.
  if (pending.readBack !== null && !stopped && !outcome.failed) {
    const id = await showReadBack(turn, pending.readBack);
    if (id !== null) {
      turn.emit({ t: 'read_back', id, ...pending.readBack.details });
    }
  }
  const related = stopped ? null : relatedPage(turn.message, locale, deps.site);
  if (related !== null && offered.size === 0) offer(related.page, related.href);
  if (!stopped) {
    // Markup took the answer with it when nothing but an announcement was
    // shown since the last look-up.
    const unanswered = markupDropped
      ? onlyAnnounces(sinceCall) && !saysUnknown(sinceCall)
      : refusalDropped && outcome.shown.trim() === '';
    if (unanswered) {
      // Beside a card or chips "I don't have that" would contradict them: with
      // nothing else said, point at what is shown.
      const { readBack, proposal } = pending;
      const chips = chipSlots().length > 0;
      let line = '';
      if (readBack === null && proposal === null && !drafted && !chips) {
        line = UNKNOWN_FALLBACK[language][booking ? 'booking' : 'contact'];
      } else if (outcome.shown.trim() === '') {
        if (readBack !== null) line = holdFallback(language, '', true);
        else if (chips && proposal === null) line = slotBelow(language, '');
      }
      newStep = true;
      say(line);
    }
    const askPerson =
      tool !== null || topic === 'where' || saysUnknown(outcome.shown);
    if (askPerson && offered.size === 0) {
      offer(booking ? 'book' : 'contact');
    }
  }
  if (!outcome.failed) {
    try {
      const [messages, total] = await Promise.all([
        result.responseMessages,
        result.totalUsage,
      ]);
      outcome.responseMessages = messages;
      outcome.usage = usageOf(total);
    } catch {
      outcome.failed = true;
    }
  }
}

const MAX_CHIPS = 8;

// The times this turn's check_availability calls returned, merged, without
// repeats, in time order, at most eight: the panel's chips (it drops them if
// the turn proposes a booking). No times, no event.
function turnSlots(offered: readonly OfferedSlot[]): ChatEvent | null {
  const [first] = offered;
  if (first === undefined) return null;
  const starts = [...new Set(offered.map((slot) => slot.start))].sort(
    (a, b) => a - b,
  );
  return { t: 'slots', zone: first.zone, starts: starts.slice(0, MAX_CHIPS) };
}

async function runTurn(turn: Turn): Promise<void> {
  const { deps } = turn;
  const started = Date.now();
  if (turn.isNew) turn.emit({ t: 'session', id: turn.sessionId });
  const outcome = newOutcome();
  try {
    await modelTurn(turn, outcome);
  } catch (error) {
    outcome.failed = true;
    console.error('chat: turn failed', {
      session: turn.sessionId,
      code: errorName(error),
    });
  }
  const failed = outcome.failed;
  const shown = outcome.shown;
  const counted = outcome.usage ?? outcome.completed;
  // A provider that reports nothing is billed from the text length: every step
  // sends the whole prompt again.
  const usage =
    counted.inputTokens === 0 && counted.outputTokens === 0
      ? {
          ...counted,
          inputTokens:
            estimateTokens(
              outcome.promptChars + outcome.historyChars + turn.message.length,
            ) * Math.max(1, outcome.steps),
          outputTokens: estimateTokens(shown.length),
        }
      : counted;
  const model = deps.server.assistant.model;
  // Each finished step at the rates of the model that answered it; a provider
  // that reported nothing, at the chosen model's.
  const neurons =
    usage === counted && outcome.steps > 0
      ? Math.max(outcome.stepNeurons, 0)
      : neuronsFor(model, usage);
  const stored = persistTurn(deps.db, {
    sessionId: turn.sessionId,
    now: deps.now(),
    user: turn.message,
    responseMessages: outcome.responseMessages,
    shown,
    usage,
    neurons,
    reserved: turn.reserved,
    guards: outcome.guards,
  }).catch((error: unknown) => {
    console.error('chat: persist failed', {
      session: turn.sessionId,
      code: errorName(error),
    });
  });
  deps.waitUntil(stored);
  await stored;
  if (failed) turn.emit({ t: 'error', code: 'unavailable' });
  turn.emit({ t: 'done', remaining: turn.remaining });
  console.log('chat: turn', {
    session: turn.sessionId,
    model,
    ms: Date.now() - started,
    firstTextMs: outcome.firstTextMs,
    steps: outcome.steps,
    tools: outcome.tools,
    inputTokens: usage.inputTokens,
    cachedInputTokens: usage.cachedInputTokens,
    outputTokens: usage.outputTokens,
    neurons,
    fallbacks: outcome.fallbacks,
    guards: outcome.guards,
  });
}

function streamTurn(turn: Omit<Turn, 'emit'>): Response {
  let open = true;
  const body = new ReadableStream<Uint8Array>({
    start(stream) {
      const emit = (event: ChatEvent) => {
        if (open) stream.enqueue(encodeEvent(event));
      };
      const work = runTurn({ ...turn, emit })
        .catch((error: unknown) => {
          console.error('chat: stream failed', {
            session: turn.sessionId,
            code: errorName(error),
          });
        })
        .finally(() => {
          if (open) stream.close();
          open = false;
        });
      turn.deps.waitUntil(work);
    },
    // The model keeps going and the turn is stored: a closed tab loses nothing.
    cancel() {
      open = false;
    },
  });
  return new Response(body, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'Content-Encoding': 'identity',
    },
  });
}

// One address may spend only so many turns a day. Counted by a keyed
// fingerprint of the address (see countAddressTurn); when the key is not
// readable nothing is counted, and the Turnstile check already failed for a
// new session in that case.
async function withinAddressShare(
  deps: ChatDeps,
  secret: { value: string } | null,
  ip: string | null,
  day: string,
): Promise<boolean> {
  if (secret === null) return true;
  try {
    return await countAddressTurn(deps.db, {
      secret: secret.value,
      address: ip === null ? 'unknown' : ipBucket(ip),
      day,
      limit: deps.server.assistant.perAddressDailyTurns,
    });
  } catch (error) {
    console.error('chat: address count failed', { code: errorName(error) });
    return true;
  }
}

export async function handleChatPost(
  request: Request,
  deps: ChatDeps,
): Promise<Response> {
  if (!deps.site.assistant.published) return reject('unavailable');
  const gated = await gate({
    request,
    schema: chatRequestSchema,
    label: 'chat',
    limiter: deps.limiter,
    maxBytes: MAX_BODY_BYTES,
    secret: deps.turnstileSecret,
  });
  if (gated.status === 'rejected') return refused(gated.error, 'gate');
  const { input, ip } = gated;
  const sessionId = input.sessionId ?? crypto.randomUUID();
  const { hostname } = new URL(request.url);
  const { message, marked } = splitTest(input.message);
  const now = deps.now();
  const day = utcDay(now);
  const { dailyNeuronBudget, model: modelId } = deps.server.assistant;

  const servedBy: ChatModelId[] = [];
  const [model, spent] = await Promise.all([
    deps
      .model(sessionId, (served) => servedBy.push(served))
      .catch((error: unknown) => {
        console.error('chat: model failed', { code: errorName(error) });
        return undefined;
      }),
    todayNeurons(deps.db, day).catch((error: unknown) => {
      console.error('chat: budget check failed', { code: errorName(error) });
      return undefined;
    }),
  ]);
  if (model === undefined || spent === undefined) {
    return refused('unavailable', 'setup');
  }
  if (model === null) {
    console.error('chat: model unavailable', { code: 'unconfigured' });
    return reject('unavailable');
  }
  if (spent >= dailyNeuronBudget) {
    await refuse(deps.db, day).catch(noop);
    return refused('budget', 'daily-budget');
  }

  let used: number;
  let session: {
    held: boolean;
    readBackEmail: string | null;
    readBackLive: boolean;
    pending: boolean;
    confirmed: boolean;
  };
  if (input.turnstileToken !== undefined) {
    const failure = await verifyHuman({
      token: input.turnstileToken,
      action: 'chat',
      label: 'chat',
      ip,
      secret: gated.secret,
      fetch: deps.fetch,
      hostname,
      testingKeys: deps.server.turnstile.testingKeys,
      now,
    });
    if (failure !== null) return refused(failure, 'turnstile');
  }
  if (!(await withinAddressShare(deps, await gated.secret, ip, day))) {
    return refused('budget', 'address-share');
  }
  if (input.turnstileToken !== undefined) {
    try {
      await createSession(deps.db, {
        id: sessionId,
        now,
        locale: input.locale,
        model: modelId,
        startPage: input.page,
        isTest: !isLiveHost(hostname) || marked,
      });
    } catch (error) {
      console.error('chat: session failed', { code: errorName(error) });
      return reject('unavailable');
    }
    used = 1;
    session = {
      held: false,
      pending: false,
      confirmed: false,
      readBackEmail: null,
      readBackLive: false,
    };
  } else {
    try {
      const claim = await claimTurn(deps.db, sessionId, now);
      if (claim.status !== 'ok') return refused(claim.status, 'claim');
      if (claim.session.locale !== input.locale) {
        return refused('invalid', 'claim');
      }
      used = claim.session.userMessages;
      session = claim.session;
    } catch (error) {
      console.error('chat: session failed', { code: errorName(error) });
      return reject('unavailable');
    }
  }

  // Set the turn's expected cost aside, atomically, so turns running at the
  // same time cannot all pass the budget check above.
  const reserved = reservationFor(modelId, MAX_STEPS);
  try {
    if (!(await reserveNeurons(deps.db, day, reserved, dailyNeuronBudget))) {
      await refuse(deps.db, day);
      return refused('budget', 'reservation');
    }
  } catch (error) {
    console.error('chat: reservation failed', { code: errorName(error) });
    return reject('unavailable');
  }

  return streamTurn({
    deps,
    model,
    sessionId,
    isNew: input.turnstileToken !== undefined,
    locale: input.locale,
    message,
    page: input.page,
    timeZone:
      (input.timeZone && canonicalZone(input.timeZone)) ||
      DEFAULT_ZONE[input.locale],
    remaining: CHAT_LIMITS.messages - used,
    reserved,
    hostname,
    held: session.held,
    holdPending: session.pending,
    holdConfirmed: session.confirmed,
    readBackEmail: session.readBackEmail,
    readBackLive: session.readBackLive,
    servedBy,
  });
}
