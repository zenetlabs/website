import { type ModelMessage, type ToolSet, tool } from 'ai';
import { z } from 'zod';
import { BOOKING_LIMITS } from '@/lib/booking-limits';
import type { Proposal } from '@/lib/chat-events';
import type { Locale } from '@/lib/i18n';
import { isRecord } from '@/lib/is-record';
import {
  type NavigateSection,
  type NavigateTarget,
  resolveNavigation,
} from '@/lib/navigate';
import type { SiteFlags } from '@/lib/page-registry';
import { formatSlotLabel, zonedDay } from '@/lib/slot-format';
import { type Interval, zonedIso } from '@/lib/slots';
import { bookingInputSchema } from '@/server/booking-schema';
import { slotsOf, toolSlots } from '@/server/chat/slot-guard';
import { intendedDomain } from '@/server/chat/text';
import { errorName } from '@/server/responses';
import { navigateInput } from '@/server/tools/navigate';
import { openContactFormInput } from '@/server/tools/open-contact-form';
import { offeredTools } from '@/server/tools/registry';
import type {
  ClientTool,
  RunResult,
  ServerTool,
  Tool,
  ToolContext,
} from '@/server/tools/types';

const SLOTS_FOR_MODEL = 8;
const SLOTS_PER_DAY = 3;

// The flow itself is told once, in the prompt's booking rule.
const CHAT_BOOK_DESCRIPTION: Record<Locale, string> = {
  en: "Shows a free 30-minute call at a slot check_availability returned back to the visitor, with their name and email, under the website's hold button. It never holds a time.",
  es: 'Muestra al visitante una llamada gratuita de 30 minutos en una hora devuelta por check_availability, con su nombre y su email, bajo el botón de reserva de la web. Nunca guarda una hora.',
};

// The chat shows a card with a link; other surfaces fill the form in place,
// so the registry's description does not fit here.
const CHAT_DRAFT_DESCRIPTION: Record<Locale, string> = {
  en: 'Shows a card under your reply with a draft message to Zenet Labs, written from what the visitor told you, and a link to the contact page with it filled in. There the visitor adds their name and email and sends it. Nothing is sent from the chat.',
  es: 'Muestra debajo de tu respuesta una tarjeta con un borrador de mensaje para Zenet Labs, escrito a partir de lo que te ha contado el visitante, y un enlace a la página de contacto con el mensaje ya escrito. Allí añade su nombre y su email y lo envía. Desde el chat no se envía nada.',
};

const DRAFT_NOTE: Record<Locale, string> = {
  en: 'A card with the draft is under your reply. Its link opens the contact page with the message filled in; the visitor adds their name and email there and sends it (on the contact page itself, they paste it into the form). Nothing is sent yet, and the card has no send button.',
  es: 'Debajo de tu respuesta hay una tarjeta con el borrador. Su enlace abre la página de contacto con el mensaje ya escrito; allí el visitante añade su nombre y su email y lo envía (si ya está en la página de contacto, lo pega en el formulario). Aún no se ha enviado nada y la tarjeta no tiene botón de enviar.',
};

const DETAIL_DESCRIPTIONS: Record<
  Locale,
  { name: string; email: string; company: string }
> = {
  en: {
    name: "The visitor's full name as they wrote it in this conversation. Leave it out only when they asked for a form.",
    email:
      "The visitor's email exactly as they wrote it. Leave it out only when they asked for a form.",
    company: "The visitor's company, only if they gave one.",
  },
  es: {
    name: 'El nombre completo del visitante tal cual lo escribió en esta conversación. Omítelo solo si pidió un formulario.',
    email:
      'El email del visitante exactamente como lo escribió. Omítelo solo si pidió un formulario.',
    company: 'La empresa del visitante, solo si la dio.',
  },
};

// The details of a booking as the website showed them back: the instant, the
// name and company trimmed, the email lowercased.
export type BookingDetails = {
  slot: string;
  name: string;
  email: string;
  company: string | null;
};

export type NavigateEvent = {
  page: NavigateTarget;
  section?: NavigateSection;
  href: string;
};

export type ChatToolContext = {
  locale: Locale;
  timeZone: string;
  // The language of the reply, when it differs from the page's.
  language?: Locale;
  // The days the visitor's message names; they win over the model's from/to.
  // `days` when they are apart ("¿lunes o martes?"): each is looked at alone.
  requestedDays?: {
    from: string;
    to: string;
    days?: readonly string[];
  } | null;
  site: SiteFlags;
  run: ToolContext;
  onNavigate: (event: NavigateEvent) => void;
  onProposal: (proposal: Proposal) => void;
  // `already_shown`: one draft a turn. `dropped`: the guards or a stopped turn.
  onContactDraft: (message: string) => 'shown' | 'already_shown' | 'dropped';
  // The visitor's latest message asks for a form: only then does a booking
  // without details open the card (a chip's pick never does).
  formAsked: boolean;
  // The addresses the visitor typed (and the live read-back's): book_meeting
  // takes no other, so a model cannot fix a typo or invent an address.
  visitorEmails: ReadonlySet<string>;
  // A time was already held from this conversation: no second one.
  held: boolean;
  // The details to show back with the hold button, once the turn shows them.
  onReadBack: (readBack: { details: BookingDetails; topic: string }) => void;
};

export function chatToolNames(site: SiteFlags): string[] {
  return offeredTools(site, 'chat').map((def) => def.name);
}

// The tools that only put something on the visitor's screen: a turn that has
// written its answer and called one of them is done.
export function openingTools(
  site: SiteFlags,
): ReadonlyMap<string, ClientTool['opens']> {
  return new Map(
    offeredTools(site, 'chat').flatMap((def) =>
      def.clientOnly ? [[def.name, def.opens] as const] : [],
    ),
  );
}

// The model never chooses the language or the time zone: the page and the
// browser do, and the schema it sees has neither.
function modelInput(schema: z.ZodType): z.ZodType {
  if (!(schema instanceof z.ZodObject)) return schema;
  const view =
    'locale' in schema.shape ? schema.omit({ locale: true }) : schema;
  return 'timeZone' in view.shape ? view.omit({ timeZone: true }) : view;
}

const slotsView = z
  .object({
    timeZone: z.string(),
    slots: z.array(z.object({ start: z.string() }).loose()),
  })
  .loose();

function dayOf(start: string, zone: string): string {
  const instant = Date.parse(start);
  return Number.isNaN(instant) ? start : zonedDay(instant, zone);
}

// At most eight slots, three a day first, so the model sees several days and
// not only the first morning.
function spreadSlots<T extends { start: string }>(
  slots: readonly T[],
  zone: string,
): T[] {
  const picked = new Set<T>();
  const perDay = new Map<string, number>();
  for (const slot of slots) {
    if (picked.size >= SLOTS_FOR_MODEL) break;
    const day = dayOf(slot.start, zone);
    const count = perDay.get(day) ?? 0;
    if (count < SLOTS_PER_DAY) {
      perDay.set(day, count + 1);
      picked.add(slot);
    }
  }
  for (const slot of slots) {
    if (picked.size >= SLOTS_FOR_MODEL) break;
    picked.add(slot);
  }
  return slots.filter((slot) => picked.has(slot));
}

// What the model reads: no URLs (the page links are the navigate button's job)
// and a spread of at most eight slots.
function modelView(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(modelView);
  if (!isRecord(value)) return value;
  const slots = slotsView.safeParse(value);
  const base = slots.success
    ? {
        ...slots.data,
        slots: spreadSlots(slots.data.slots, slots.data.timeZone),
      }
    : value;
  return Object.fromEntries(
    Object.entries(base)
      .filter(([key]) => !/url$/i.test(key))
      .map(([key, entry]) => [key, modelView(entry)]),
  );
}

const freeSlotsSchema = z.object({
  status: z.literal('ok'),
  slots: z.array(z.unknown()),
});

function isEmptyRange(raw: Record<string, unknown>, result: unknown): boolean {
  const parsed = freeSlotsSchema.safeParse(result);
  return (
    ('from' in raw || 'to' in raw) &&
    parsed.success &&
    parsed.data.slots.length === 0
  );
}

// A day with nothing free answers with the nearest free slots instead, marked
// so the model says the asked day is full rather than offering it.
const okSlotsSchema = z
  .object({
    status: z.literal('ok'),
    slots: z.array(z.unknown()),
    more: z.boolean(),
  })
  .loose();

// Days apart ("¿lunes o martes?") are looked at one by one, so the second
// is not cut off by the first's slots, and answered as one result.
async function eachDay(
  def: ServerTool,
  raw: Record<string, unknown>,
  days: readonly string[],
  ctx: ChatToolContext,
): Promise<RunResult> {
  const runs = await Promise.all(
    days.map((day) => def.run({ ...raw, from: day, to: day }, ctx.run)),
  );
  const found = runs.flatMap((run) => {
    const parsed = run.ok ? okSlotsSchema.safeParse(run.result) : null;
    return parsed?.success ? [parsed.data] : [];
  });
  const [first] = found;
  if (first === undefined) return runs[0] ?? { ok: true, result: {} };
  return {
    ok: true,
    result: {
      ...first,
      slots: found.flatMap((result) => result.slots),
      more: found.some((result) => result.more),
    },
  };
}

async function availabilityFor(
  def: ServerTool,
  raw: Record<string, unknown>,
  ctx: ChatToolContext,
): Promise<RunResult> {
  const days = ctx.requestedDays?.days ?? [];
  const asked =
    days.length > 1
      ? await eachDay(def, raw, days, ctx)
      : await def.run(raw, ctx.run);
  if (!asked.ok || !isEmptyRange(raw, asked.result)) return asked;
  const { locale, timeZone } = raw;
  const nearest = await def.run({ locale, timeZone }, ctx.run);
  return nearest.ok && isRecord(nearest.result)
    ? {
        ok: true,
        result: { ...nearest.result, requestedDays: 'no_free_times' },
      }
    : asked;
}

async function runRegistryTool(
  def: ServerTool,
  input: unknown,
  ctx: ChatToolContext,
): Promise<unknown> {
  // No times once one is held: chips would invite a second hold.
  if (def.name === 'check_availability' && ctx.held) {
    return alreadyHeld(ctx);
  }
  const raw = {
    ...(isRecord(input) ? input : {}),
    locale: ctx.locale,
    ...(def.name === 'check_availability' && ctx.requestedDays
      ? {
          timeZone: ctx.timeZone,
          from: ctx.requestedDays.from,
          to: ctx.requestedDays.to,
        }
      : def.name === 'check_availability'
        ? { timeZone: ctx.timeZone }
        : {}),
  };
  try {
    const outcome =
      def.name === 'check_availability'
        ? await availabilityFor(def, raw, ctx)
        : await def.run(raw, ctx.run);
    return outcome.ok ? modelView(outcome.result) : { status: 'invalid_input' };
  } catch (error) {
    console.error('chat: tool failed', {
      tool: def.name,
      code: errorName(error),
    });
    return { status: 'unavailable' };
  }
}

// A chat tool before it meets the AI SDK: the model sees `description` and
// `inputSchema`; `execute` gets the call's input and the messages so far.
export type ChatTool = {
  description: string;
  inputSchema: z.ZodType;
  execute: (
    input: unknown,
    messages: readonly ModelMessage[],
  ) => unknown | Promise<unknown>;
};

function chatBookingInput(locale: Locale) {
  const described = DETAIL_DESCRIPTIONS[locale];
  return z.object({
    slot: bookingInputSchema.shape.slot,
    topic: bookingInputSchema.shape.topic,
    name: z
      .string()
      .max(BOOKING_LIMITS.name)
      .optional()
      .describe(described.name),
    email: z
      .string()
      .max(BOOKING_LIMITS.email)
      .optional()
      .describe(described.email),
    company: z
      .string()
      .max(BOOKING_LIMITS.company)
      .optional()
      .describe(described.company),
  });
}

type ChatBookingInput = z.output<ReturnType<typeof chatBookingInput>>;

// What a book_meeting for a time that was never offered answers, by case, in
// the reply language: that day's free times, the nearest ones when the day is
// full, or an honest "the calendar could not be checked".
const MISSED_NOTE: Record<
  Locale,
  { free: string; full: string; unknown: string; none: string }
> = {
  en: {
    free: 'That time is not free; the free times for that day are in slots.',
    full: 'That day is full; the nearest free times are in slots.',
    unknown:
      'That time is not one of the offered times, and the calendar could not be checked just now.',
    none: 'That time is not free, and there are no other free times to offer right now.',
  },
  es: {
    free: 'Esa hora no está libre; las horas libres de ese día están en slots.',
    full: 'Ese día está completo; las horas libres más cercanas están en slots.',
    unknown:
      'Esa hora no es una de las ofrecidas y ahora mismo no se ha podido consultar la agenda.',
    none: 'Esa hora no está libre y ahora mismo no hay otras horas libres que ofrecer.',
  },
};

const RECOVERY_SLOTS = 8;
const OFFSET = /(?:Z|[+-]\d\d(?::?\d\d)?)$/i;

// The instants the model may have meant: the one it wrote and the classic
// misread, an offered UTC wall clock sent with the visitor's offset (09:00Z
// sent as 09:00+08:00), read back as UTC.
function meantInstants(slot: string, wanted: number): number[] {
  const misread = Date.parse(slot.replace(OFFSET, 'Z'));
  return Number.isNaN(misread) || misread === wanted
    ? [wanted]
    : [wanted, misread];
}

// The free times nearest to what the model meant, in time order.
function nearestTo(
  slots: readonly Interval[],
  meant: readonly number[],
): Interval[] {
  const distance = (slot: Interval) =>
    Math.min(...meant.map((instant) => Math.abs(slot.start - instant)));
  const unique = [...new Map(slots.map((slot) => [slot.start, slot])).values()];
  return unique
    .sort((a, b) => distance(a) - distance(b))
    .slice(0, RECOVERY_SLOTS)
    .sort((a, b) => a.start - b.start);
}

function freeTimes(
  note: string,
  slots: readonly Interval[],
  meant: readonly number[],
  ctx: ChatToolContext,
) {
  const zone = ctx.timeZone;
  return {
    status: 'invalid_slot',
    note,
    timeZone: zone,
    slots: nearestTo(slots, meant).map(({ start, end }) => ({
      start: zonedIso(start, zone),
      end: zonedIso(end, zone),
      label: formatSlotLabel(ctx.locale, start, zone),
    })),
  };
}

// The free slots of one check_availability run, or null when it could not
// look (unavailable, invalid).
function freeOf(run: RunResult): Interval[] | null {
  return run.ok && freeSlotsSchema.safeParse(run.result).success
    ? slotsOf(run.result)
    : null;
}

type Missed = { status: 'proposed' } | Record<string, unknown>;

// A start that was never offered (often an offered UTC hour read as local
// time). The calendar is always asked (the busy cache makes it cheap), for
// the visitor-zone days of what the model meant: a time that is in fact free
// is proposed (the card, checkSlot and the email confirmation still apply),
// else the free times of those days nearest to it, else the nearest free
// times. A calendar that cannot be read says so and lists nothing, not even
// times shown earlier, which it can no longer vouch for: the model offers the
// contact path honestly.
async function notOffered(
  slot: string,
  wanted: number,
  def: ServerTool | undefined,
  ctx: ChatToolContext,
): Promise<Missed> {
  const notes = MISSED_NOTE[ctx.language ?? ctx.locale];
  const unknown = {
    status: 'invalid_slot',
    calendar: 'unavailable',
    note: notes.unknown,
  };
  const meant = meantInstants(slot, wanted);
  const days = new Set(meant.map((instant) => zonedDay(instant, ctx.timeZone)));
  if (def === undefined) return unknown;
  const { locale, timeZone } = ctx;
  try {
    const runs = await Promise.all(
      [...days].map((day) =>
        def.run({ locale, timeZone, from: day, to: day }, ctx.run),
      ),
    );
    const found = runs.map(freeOf);
    if (found.every((free) => free === null)) return unknown;
    const fresh = found.flatMap((free) => free ?? []);
    if (fresh.some((free) => free.start === wanted))
      return { status: 'proposed' };
    if (fresh.length > 0) return freeTimes(notes.free, fresh, meant, ctx);
    const nearest = freeOf(await def.run({ locale, timeZone }, ctx.run));
    if (nearest === null) return unknown;
    if (nearest.length === 0) {
      return {
        status: 'invalid_slot',
        calendar: 'no_free_times',
        note: notes.none,
      };
    }
    return {
      ...freeTimes(notes.full, nearest, meant, ctx),
      requestedDays: 'no_free_times',
    };
  } catch (error) {
    console.error('chat: tool failed', {
      tool: def.name,
      code: errorName(error),
    });
    return unknown;
  }
}

const proposedSchema = z.object({
  type: z.literal('tool-result'),
  toolName: z.literal('book_meeting'),
  output: z.object({
    type: z.literal('json'),
    value: z.object({ status: z.literal('awaiting_confirmation') }).loose(),
  }),
});

// Whether a booking card was proposed earlier in the conversation.
export function proposalMade(messages: readonly ModelMessage[]): boolean {
  return messages.some(
    (message) =>
      message.role === 'tool' &&
      message.content.some((part) => proposedSchema.safeParse(part).success),
  );
}

function textOrNull(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

type Details =
  | { status: 'none' }
  | { status: 'missing'; missing: 'name' | 'email' }
  | { status: 'invalid'; fields: string[] }
  | { status: 'ok'; details: BookingDetails; topic: string };

// The visitor's details in a book_meeting call, checked as the booking form
// checks them. An empty string counts as absent.
function detailsOf(
  input: ChatBookingInput,
  wanted: number,
  ctx: ChatToolContext,
): Details {
  const name = textOrNull(input.name);
  const email = textOrNull(input.email);
  if (name === null && email === null) return { status: 'none' };
  if (name === null) return { status: 'missing', missing: 'name' };
  if (email === null) return { status: 'missing', missing: 'email' };
  const company = textOrNull(input.company);
  const parsed = bookingInputSchema.safeParse({
    slot: new Date(wanted).toISOString(),
    topic: input.topic,
    name,
    email,
    ...(company === null ? {} : { company }),
    locale: ctx.locale,
    timeZone: ctx.timeZone,
  });
  if (!parsed.success) {
    return {
      status: 'invalid',
      fields: [
        ...new Set(parsed.error.issues.map((issue) => String(issue.path[0]))),
      ],
    };
  }
  return {
    status: 'ok',
    topic: parsed.data.topic,
    details: {
      slot: parsed.data.slot,
      name: parsed.data.name,
      email: parsed.data.email,
      company: parsed.data.company ?? null,
    },
  };
}

const NOTES: Record<
  Locale,
  {
    details: string;
    email: string;
    typo: (domain: string) => string;
    held: string;
  }
> = {
  en: {
    details:
      'Ask for their full name and email in one message, then call book_meeting with them. The card opens only when they ask for a form. Nothing is shown yet and there is no button: do not mention one.',
    email:
      'Use the email exactly as the visitor typed it. If it looks mistyped, ask them to write it again; never correct or invent it.',
    typo: (domain) =>
      `The address looks mistyped: they probably meant @${domain}. Say so and ask them to retype it; never correct it yourself. Nothing is shown and there is no button: do not mention one.`,
    held: 'A time is already held from this conversation. It is not booked until they press Confirm in our email within 30 minutes. Never offer to move it, and that link cannot change the time: to change it they do not confirm it, wait the 30 minutes until the hold lapses and pick another time on the booking page (navigate to book). If they already confirmed it, they write to hello@zenetlabs.com.',
  },
  es: {
    details:
      'Pídele en un mensaje su nombre completo y su email y después llama a book_meeting con ellos. La tarjeta solo se abre si pide un formulario. Todavía no se muestra nada ni hay botón: no menciones ninguno.',
    email:
      'Usa el email exactamente como lo escribió el visitante. Si parece mal escrito, pídele que lo vuelva a escribir; no lo corrijas ni lo inventes nunca.',
    typo: (domain) =>
      `La dirección parece mal escrita: seguramente quería decir @${domain}. Díselo y pídele que la vuelva a escribir; no la corrijas tú. No se muestra nada ni hay botón: no menciones ninguno.`,
    held: 'Ya hay una hora guardada desde esta conversación. No está reservada hasta que pulse Confirmar en nuestro correo en los próximos 30 minutos. No te ofrezcas nunca a moverla, y ese enlace no sirve para cambiar la hora: para cambiarla, que no la confirme, espere los 30 minutos hasta que se libere y elija otra en la página de reservas (navigate a book). Si ya la ha confirmado, que escriba a hello@zenetlabs.com.',
  },
};

function alreadyHeld(ctx: ChatToolContext): unknown {
  const { held } = NOTES[ctx.language ?? ctx.locale];
  return { status: 'rejected', reason: 'already_held', note: held };
}

// Without details it opens the card (only for a visitor who asked for a form);
// with them it shows them back with the hold button. It never holds: only the
// visitor's press of that button does, on the server.
function booked(
  input: ChatBookingInput,
  wanted: number,
  ctx: ChatToolContext,
): unknown {
  const notes = NOTES[ctx.language ?? ctx.locale];
  if (ctx.held) return alreadyHeld(ctx);
  const found = detailsOf(input, wanted, ctx);
  if (found.status === 'none') {
    if (!ctx.formAsked) {
      return {
        status: 'invalid_input',
        missing: 'details',
        note: notes.details,
      };
    }
    ctx.onProposal({
      slot: new Date(wanted).toISOString(),
      topic: input.topic,
    });
    return { status: 'awaiting_confirmation' };
  }
  if (found.status === 'missing') {
    return { status: 'invalid_input', missing: found.missing };
  }
  if (found.status === 'invalid') {
    return { status: 'invalid_input', invalid: found.fields };
  }
  const { details, topic } = found;
  if (!ctx.visitorEmails.has(details.email)) {
    return { status: 'invalid_input', invalid: ['email'], note: notes.email };
  }
  // No read-back, so no button can hold a time on a misspelt address.
  const meant = intendedDomain(details.email);
  if (meant !== null) {
    return {
      status: 'invalid_input',
      invalid: ['email'],
      note: notes.typo(meant),
    };
  }
  ctx.onReadBack({ details, topic });
  return {
    status: 'read_back',
    ...details,
    label: formatSlotLabel(ctx.language ?? ctx.locale, wanted, ctx.timeZone),
    held: false,
  };
}

function bookingTool(
  ctx: ChatToolContext,
  availability: ServerTool | undefined,
): ChatTool {
  const schema = chatBookingInput(ctx.locale);
  return {
    description: CHAT_BOOK_DESCRIPTION[ctx.locale],
    inputSchema: schema,
    execute: async (input, messages) => {
      const parsed = schema.safeParse(input);
      if (!parsed.success) return { status: 'invalid_input' };
      const { slot } = parsed.data;
      const wanted = Date.parse(slot);
      const offered = toolSlots(messages).map((shown) => shown.start);
      if (offered.includes(wanted)) return booked(parsed.data, wanted, ctx);
      const missed = await notOffered(slot, wanted, availability, ctx);
      return missed.status === 'proposed'
        ? booked(parsed.data, wanted, ctx)
        : missed;
    },
  };
}

function navigateTool(def: ClientTool, ctx: ChatToolContext): ChatTool {
  return {
    description: def.description[ctx.locale],
    inputSchema: navigateInput.omit({ locale: true }),
    execute: (input) => {
      const parsed = navigateInput.safeParse({
        ...(isRecord(input) ? input : {}),
        locale: ctx.locale,
      });
      if (!parsed.success) return { ok: false };
      const { page, section } = parsed.data;
      const href = resolveNavigation({ page, section }, ctx.locale, ctx.site);
      if (href === null) return { ok: false };
      ctx.onNavigate({ page, ...(section ? { section } : {}), href });
      return { ok: true };
    },
  };
}

// The model only drafts: a card under the reply carries the message to the
// contact form, where the visitor reviews it and sends it themselves.
function contactDraftTool(ctx: ChatToolContext): ChatTool {
  return {
    description: CHAT_DRAFT_DESCRIPTION[ctx.locale],
    inputSchema: openContactFormInput.omit({ locale: true }),
    execute: (input) => {
      const parsed = openContactFormInput.safeParse({
        ...(isRecord(input) ? input : {}),
        locale: ctx.locale,
      });
      if (!parsed.success) return { status: 'invalid_input' };
      const outcome = ctx.onContactDraft(parsed.data.message);
      if (outcome !== 'shown') {
        return {
          status: outcome === 'dropped' ? 'not_shown' : outcome,
        };
      }
      return { status: outcome, note: DRAFT_NOTE[ctx.language ?? ctx.locale] };
    },
  };
}

function toolFor(
  def: Tool,
  ctx: ChatToolContext,
  availability: ServerTool | undefined,
): ChatTool {
  if (def.name === 'book_meeting') return bookingTool(ctx, availability);
  if (def.clientOnly) {
    return def.opens === 'contactForm'
      ? contactDraftTool(ctx)
      : navigateTool(def, ctx);
  }
  return {
    description: def.description[ctx.locale],
    inputSchema: modelInput(def.input),
    execute: (input) => runRegistryTool(def, input, ctx),
  };
}

export function chatTools(ctx: ChatToolContext): Record<string, ChatTool> {
  const defs = offeredTools(ctx.site, 'chat');
  const availability = defs.find(
    (def): def is ServerTool =>
      def.name === 'check_availability' && !def.clientOnly,
  );
  return Object.fromEntries(
    defs.map((def) => [def.name, toolFor(def, ctx, availability)]),
  );
}

export function aiTools(tools: Record<string, ChatTool>): ToolSet {
  return Object.fromEntries(
    Object.entries(tools).map(([name, chat]) => [
      name,
      tool({
        description: chat.description,
        inputSchema: chat.inputSchema,
        execute: (input, { messages }) => chat.execute(input, messages),
      }),
    ]),
  );
}
