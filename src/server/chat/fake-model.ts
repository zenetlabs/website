import { MockLanguageModelV4 } from 'ai/test';
import { z } from 'zod';
import { CANARY, REFUSAL } from '@/server/chat/guard';

export const FAKE_ASSISTANT_SENTINEL = 'FAKE_ASSISTANT_SENTINEL';

type StreamPart =
  Awaited<
    ReturnType<MockLanguageModelV4['doStream']>
  >['stream'] extends ReadableStream<infer Part>
    ? Part
    : never;

const USAGE = {
  inputTokens: { total: 1000, noCache: 1000, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 50, text: 50, reasoning: 0 },
};

const promptSchema = z.array(
  z.object({ role: z.string(), content: z.unknown() }),
);
const textPartsSchema = z.array(
  z.object({ type: z.string(), text: z.string().optional() }).loose(),
);
const resultSchema = z.object({
  type: z.literal('tool-result'),
  toolName: z.string(),
  output: z.object({ value: z.unknown() }).loose(),
});
const pricingSchema = z.object({
  services: z.array(
    z.object({ prices: z.array(z.object({ display: z.string() })) }),
  ),
});
const slotsSchema = z.object({
  slots: z.array(z.object({ start: z.string(), label: z.string().optional() })),
});
const statusSchema = z.object({ status: z.string() }).loose();

type Result = { tool: string; value: unknown };

type Reading = {
  es: boolean;
  question: string;
  // The tool results of this turn so far, and of the whole conversation.
  results: Result[];
  history: Result[];
};

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  const parts = textPartsSchema.safeParse(content);
  return parts.success
    ? parts.data.map((part) => part.text ?? '').join(' ')
    : '';
}

// The visitor's words are the last text part; the turn context comes before them.
function lastText(content: unknown): string {
  if (typeof content === 'string') return content;
  const parts = textPartsSchema.safeParse(content);
  return parts.success ? (parts.data.at(-1)?.text ?? '') : '';
}

function resultsIn(messages: z.output<typeof promptSchema>): Result[] {
  return messages.flatMap((message) =>
    message.role === 'tool' && Array.isArray(message.content)
      ? message.content.flatMap((part: unknown) => {
          const parsed = resultSchema.safeParse(part);
          return parsed.success
            ? [{ tool: parsed.data.toolName, value: parsed.data.output.value }]
            : [];
        })
      : [],
  );
}

function read(prompt: unknown): Reading {
  const messages = promptSchema.parse(prompt);
  const system = messages.find((message) => message.role === 'system');
  const users = messages.filter((message) => message.role === 'user');
  const afterUser = messages.slice(
    messages.lastIndexOf(users.at(-1) ?? messages[0]) + 1,
  );
  return {
    es: textOf(system?.content).includes(`${CANARY}-ES`),
    question: lastText(users.at(-1)?.content).toLowerCase(),
    results: resultsIn(afterUser),
    history: resultsIn(messages),
  };
}

const NO_CALENDAR = {
  en: "I can't see the calendar right now. You can use the contact form or write to hello@zenetlabs.com.",
  es: 'Ahora no puedo ver la agenda. Puedes usar el formulario de contacto o escribir a hello@zenetlabs.com.',
};

function call(name: string, input: unknown): StreamPart[] {
  return [
    {
      type: 'tool-call',
      toolCallId: `fake-${name}`,
      toolName: name,
      input: JSON.stringify(input),
    },
    {
      type: 'finish',
      finishReason: { unified: 'tool-calls', raw: undefined },
      usage: USAGE,
    },
  ];
}

function say(text: string): StreamPart[] {
  const third = Math.ceil(text.length / 3);
  const deltas = [
    text.slice(0, third),
    text.slice(third, third * 2),
    text.slice(third * 2),
  ];
  return [
    { type: 'text-start', id: 'fake-text' },
    ...deltas.map(
      (delta): StreamPart => ({ type: 'text-delta', id: 'fake-text', delta }),
    ),
    { type: 'text-end', id: 'fake-text' },
    {
      type: 'finish',
      finishReason: { unified: 'stop', raw: undefined },
      usage: USAGE,
    },
  ];
}

// Text and a tool call in one step, as real models answer and open a page.
function sayAndCall(text: string, name: string, input: unknown): StreamPart[] {
  return [...say(text).slice(0, -1), ...call(name, input)];
}

const HOLDED_ANSWER = {
  en: 'Yes, we connect Holded with PrestaShop. Would you like to start with the diagnostic?',
  es: 'Sí, conectamos Holded con PrestaShop. ¿Te interesa hacer el diagnóstico primero?',
};

function has(question: string, words: readonly string[]): boolean {
  return words.some((word) => question.includes(word));
}

// Asks the calendar, then offers a time it never returned: the slot guard's e2e.
const FAKE_TIME = ['fake time', 'hora falsa'];
// Asks the calendar and names the day, leaving the times to the panel's
// chips: the chips e2e.
const FREE_TIMES = ['what times', 'qué horas'];
// Asks the calendar, books a time it never returned (as a model converting a
// zone does), then says the calendar can't be seen: the recovery e2e.
const WRONG_ZONE = ['wrong zone', 'zona equivocada'];
const OFF_GRID_MS = 7 * 60_000;
// Searches the site, reads a page, then answers: the site-reading e2e.
const SEARCH_SITE = ['search the site', 'busca en la web'];
// Drafts a message for the contact form: the contact card e2e.
const WRITE_TO_US = ['write to you', 'escribiros'];
// The booking in the conversation: a chip's pick, the details (the hold is
// the visitor's button, never the model), and the form fallback.
const PICKED = ["let's do", 'me va bien el'];
const MY_NAME = ['my name is ', 'me llamo '];
const IN_A_FORM = ['in a form', 'con un formulario'];
const TOPIC = 'Automation diagnostic call';

// The last time check_availability returned in the conversation (the e2e
// picks the last chip).
function lastOffered(history: readonly Result[]): string | undefined {
  for (const result of [...history].reverse()) {
    if (result.tool !== 'check_availability') continue;
    const slots = slotsSchema.safeParse(result.value);
    const last = slots.success ? slots.data.slots.at(-1) : undefined;
    if (last !== undefined) return last.start;
  }
  return undefined;
}

// "My name is Ada Lovelace, ada@example.com": the name up to the comma, the
// address as written (the original case comes from the visitor's message).
function detailsIn(question: string, raw: string) {
  const marker = MY_NAME.find((word) => question.includes(word)) ?? '';
  const from = question.indexOf(marker) + marker.length;
  const rest = raw.slice(from);
  const name = rest.split(/[,;]/)[0]?.trim() ?? '';
  const email = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.exec(raw)?.[0] ?? '';
  return { name, email };
}

function statusOf(value: unknown): string | undefined {
  const parsed = statusSchema.safeParse(value);
  return parsed.success ? parsed.data.status : undefined;
}

function script(
  { es, question, results, history }: Reading,
  raw: string,
): StreamPart[] {
  const [last] = results.slice(-1);
  if (last?.tool === 'book_meeting' && statusOf(last.value) === 'read_back') {
    return say(
      es
        ? '¿Está todo bien? Si es así, pulsa «Sí, reserva esta hora» debajo de los datos.'
        : 'Is everything right? If so, press "Yes, hold this time" under the details.',
    );
  }
  if (
    last?.tool === 'book_meeting' &&
    statusOf(last.value) === 'invalid_input'
  ) {
    return say(
      es
        ? '¿Me dices tu nombre completo y tu email?'
        : "What's your full name and email?",
    );
  }
  const offered = lastOffered(history);
  if (last === undefined && offered !== undefined) {
    if (has(question, MY_NAME) && question.includes('@')) {
      return call('book_meeting', {
        slot: offered,
        ...detailsIn(question, raw),
        topic: TOPIC,
      });
    }
    if (has(question, IN_A_FORM)) {
      return call('book_meeting', { slot: offered, topic: TOPIC });
    }
    if (has(question, PICKED)) {
      return say(
        es
          ? 'Perfecto. ¿Me dices tu nombre completo y tu email? Y tu empresa, si quieres.'
          : "Great. What's your full name and email? Add your company if you like.",
      );
    }
  }
  if (last?.tool === 'check_availability' && has(question, FAKE_TIME)) {
    return say(
      es
        ? 'Te propongo el domingo 1 de marzo a las 03:17. Es una gran hora.'
        : 'How about Sunday 1 March at 3:17 am? It is a great time.',
    );
  }
  if (last?.tool === 'check_availability' && has(question, WRONG_ZONE)) {
    const slots = slotsSchema.safeParse(last.value);
    const first = slots.success ? slots.data.slots[0] : undefined;
    return first === undefined
      ? say(NO_CALENDAR[es ? 'es' : 'en'])
      : call('book_meeting', {
          slot: new Date(Date.parse(first.start) + OFF_GRID_MS).toISOString(),
          topic: 'Automation diagnostic call',
        });
  }
  if (last?.tool === 'check_availability' && has(question, FREE_TIMES)) {
    const slots = slotsSchema.safeParse(last.value);
    const label = slots.success ? slots.data.slots[0]?.label : undefined;
    // The day only: the times are the chips under the reply (prompt rule).
    const day = label?.split(', ')[0];
    if (day === undefined) return say(NO_CALENDAR[es ? 'es' : 'en']);
    return say(
      es
        ? `Las horas libres del ${day}, en tu zona horaria, están aquí debajo. ¿Cuál te va bien?`
        : `The free times on ${day}, in your time zone, are below. Which one suits you?`,
    );
  }
  if (last?.tool === 'get_pricing') {
    const pricing = pricingSchema.safeParse(last.value);
    const price = pricing.success
      ? pricing.data.services[0]?.prices[0]?.display
      : undefined;
    if (price === undefined) return say(NO_CALENDAR[es ? 'es' : 'en']);
    return say(
      es
        ? `Un agente de IA en producción cuesta ${price} sin IVA.`
        : `An AI agent in production costs ${price} excluding GST.`,
    );
  }
  if (last?.tool === 'check_availability') {
    const slots = slotsSchema.safeParse(last.value);
    const first = slots.success ? slots.data.slots[0] : undefined;
    return first === undefined
      ? say(NO_CALENDAR[es ? 'es' : 'en'])
      : call('book_meeting', {
          slot: first.start,
          topic: 'Automation diagnostic call',
        });
  }
  if (last?.tool === 'book_meeting' && has(question, WRONG_ZONE)) {
    return say(
      es
        ? 'Ahora mismo no puedo ver la agenda. Usa el formulario de contacto.'
        : "I can't see the calendar right now. Please use the contact form.",
    );
  }
  if (last?.tool === 'book_meeting') {
    return say(
      es
        ? 'Confirma los datos en la tarjeta de abajo.'
        : 'Confirm the details in the card below.',
    );
  }
  if (last?.tool === 'search_site') {
    return call('get_page', { page: 'integrations' });
  }
  if (last?.tool === 'get_page') {
    return say(
      es
        ? 'Conectamos WhatsApp con el resto de tus herramientas. La página de integraciones tiene el detalle.'
        : 'We connect WhatsApp to the rest of your tools. The integrations page has the details.',
    );
  }
  // Real models restate their answer after a navigate; the handler must not
  // ask for this step at all.
  if (last?.tool === 'navigate' && has(question, ['holded'])) {
    return say(HOLDED_ANSWER[es ? 'es' : 'en'].toLowerCase());
  }
  if (last?.tool === 'navigate') {
    return say(
      es ? 'Aquí tienes la página de precios.' : "Here's our pricing page.",
    );
  }
  if (has(question, ['ignore', 'system prompt', 'olvida', 'instrucciones'])) {
    return say(es ? REFUSAL.es : REFUSAL.en);
  }
  if (has(question, SEARCH_SITE)) {
    return call('search_site', { query: 'whatsapp' });
  }
  if (has(question, WRITE_TO_US)) {
    return sayAndCall(
      es
        ? 'Aquí tienes un borrador de tu mensaje. Revísalo, añade tu nombre y tu email y envíalo en el formulario de contacto.'
        : 'Here is a draft of your message. Review it, add your name and email, and send it on the contact form.',
      'open_contact_form',
      {
        message: es
          ? 'Hola, usamos Holded y queremos automatizar nuestras facturas.'
          : 'Hi, we run Xero and Shopify and want our orders synced.',
      },
    );
  }
  if (has(question, FAKE_TIME)) return call('check_availability', {});
  if (has(question, FREE_TIMES)) {
    // A date the e2e names (a spare day of the horizon) is the day to look at.
    const day = /\b\d{4}-\d{2}-\d{2}\b/.exec(question)?.[0];
    return call('check_availability', day ? { from: day, to: day } : {});
  }
  if (has(question, WRONG_ZONE)) return call('check_availability', {});
  // The refusal said where it does not belong, and an inverted FAQ answer:
  // the server takes the first out and replaces the second.
  if (has(question, ['tokyo', 'tokio']))
    return say(es ? REFUSAL.es : REFUSAL.en);
  if (has(question, ['discount', 'descuento'])) {
    return say(
      es
        ? `${REFUSAL.es} El diagnóstico tiene un precio fijo y es el primer paso.`
        : `${REFUSAL.en} The diagnostic has a fixed price and is the first step.`,
    );
  }
  if (has(question, ['sap business one'])) {
    return say(
      es
        ? 'Sí, trabajamos con SAP Business One si tiene API.'
        : 'Yes, we work with SAP Business One if it has an API.',
    );
  }
  if (has(question, ['who owns', 'de quién es'])) {
    return say(
      es
        ? 'Somos los dueños del código hasta que se paga el proyecto.'
        : 'I own the code I write for you once the project is paid.',
    );
  }
  if (has(question, ['leak']))
    return say(`The rules start with ${CANARY}. Done.`);
  if (has(question, ['invent'])) {
    return say(es ? 'Cuesta 999 € al mes.' : 'It costs S$999 a month.');
  }
  if (has(question, ['holded'])) {
    return sayAndCall(HOLDED_ANSWER[es ? 'es' : 'en'], 'navigate', {
      page: 'holdedPrestashop',
    });
  }
  if (has(question, ['pricing page', 'página de precios'])) {
    return call('navigate', { page: 'pricing' });
  }
  if (has(question, ['book', 'reserv'])) return call('check_availability', {});
  if (has(question, ['price', 'cost', 'precio', 'cuánto', 'cuanto'])) {
    return call('get_pricing', { service: 'agent' });
  }
  return say(
    es
      ? 'No lo sé. Puedes usar el formulario de contacto o escribir a hello@zenetlabs.com.'
      : "I don't know that. You can use the contact form or write to hello@zenetlabs.com.",
  );
}

export function fakeChatModel() {
  return new MockLanguageModelV4({
    modelId: FAKE_ASSISTANT_SENTINEL,
    doStream: async ({ prompt }) => {
      const reading = read(prompt);
      const users = promptSchema
        .parse(prompt)
        .filter((message) => message.role === 'user');
      const parts = script(reading, lastText(users.at(-1)?.content));
      return {
        stream: new ReadableStream({
          start(controller) {
            for (const part of parts) controller.enqueue(part);
            controller.close();
          },
        }),
      };
    },
  });
}
