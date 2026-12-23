import { generateId, type LanguageModelMiddleware } from 'ai';
import { isRecord } from '@/lib/is-record';

type WrapStream = NonNullable<LanguageModelMiddleware['wrapStream']>;
type StreamCall = Parameters<WrapStream>[0];
type Params = StreamCall['params'];
type Parts = Awaited<ReturnType<WrapStream>>['stream'];
type Part = Parts extends ReadableStream<infer Item> ? Item : never;

type WrittenCall = { toolName: string; input: string };

// The tools a step must call one of; null when it is free to answer in words.
function forcedTools({ toolChoice, tools = [] }: Params): Set<string> | null {
  if (toolChoice?.type !== 'required' && toolChoice?.type !== 'tool') {
    return null;
  }
  const offered = tools.map(({ name }) => name);
  return new Set(
    toolChoice.type === 'tool'
      ? offered.filter((name) => name === toolChoice.toolName)
      : offered,
  );
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// The arguments as JSON text, or null when they are not an object.
function inputOf(call: Record<string, unknown>): string | null {
  const { name: _name, ...flat } = call;
  let args: unknown = flat;
  if ('arguments' in call) args = call.arguments;
  else if ('parameters' in call) args = call.parameters;
  const value = typeof args === 'string' ? parsed(args) : (args ?? {});
  return isRecord(value) ? JSON.stringify(value) : null;
}

// The calls in a text that is nothing but JSON: one, or a list of them.
function writtenCalls(text: string, names: Set<string>): WrittenCall[] {
  const value = parsed(text);
  return (Array.isArray(value) ? value : [value]).flatMap((call: unknown) => {
    if (!isRecord(call) || typeof call.name !== 'string') return [];
    const input = names.has(call.name) ? inputOf(call) : null;
    return input === null ? [] : [{ toolName: call.name, input }];
  });
}

// Where JSON starts in a reply: a whole reply that opens like it, or an object
// with a quoted key (or cut before one) after some words, with its code fence,
// or a fence or bracket the reply was cut after.
const JSON_START =
  /^\s*(?:```\w*\s*)?(?:\{|\[\s*(?:[{"]|$))|(?:```\w*\s*)?(?:\[\s*)?\{\s*(?:"|$)|```\w*\s*(?:\[\s*)?$|\[\s*$/;

function textOf(parts: readonly Part[]): string {
  return parts
    .map((part) => (part.type === 'text-delta' ? part.delta : ''))
    .join('');
}

const isText = ({ type }: Part) =>
  type === 'text-start' || type === 'text-delta' || type === 'text-end';

// The held parts as they came or, when they hold JSON, only the words before it.
function released(held: readonly Part[]): Part[] {
  const text = textOf(held);
  const at = text.search(JSON_START);
  if (at === -1) return [...held];
  console.warn('chat: forced call', { outcome: 'dropped' });
  const words = text.slice(0, at);
  const id = generateId();
  const kept: Part[] =
    words.trim() === ''
      ? []
      : [
          { type: 'text-start', id },
          { type: 'text-delta', id, delta: words },
          { type: 'text-end', id },
        ];
  return [...kept, ...held.filter((part) => !isText(part))];
}

function callParts({ toolName, input }: WrittenCall): Part[] {
  const id = `written-${generateId()}`;
  return [
    { type: 'tool-input-start', id, toolName },
    { type: 'tool-input-delta', id, delta: input },
    { type: 'tool-input-end', id },
    { type: 'tool-call', toolCallId: id, toolName, input },
  ];
}

async function* repaired(
  reader: ReadableStreamDefaultReader<Part>,
  names: Set<string>,
): AsyncGenerator<Part, void> {
  let held: Part[] = [];
  let called = false;
  const release = () => {
    const parts = released(held);
    held = [];
    return parts;
  };
  for (;;) {
    let next: Awaited<ReturnType<typeof reader.read>>;
    try {
      next = await reader.read();
    } catch (error) {
      yield* release();
      throw error;
    }
    if (next.done) {
      yield* release();
      return;
    }
    const part = next.value;
    if (part.type === 'finish') {
      const calls = called ? [] : writtenCalls(textOf(held), names);
      if (calls.length > 0) {
        console.warn('chat: forced call', { outcome: 'recovered' });
        yield* held.filter((item) => !isText(item));
        held = [];
        yield* calls.flatMap(callParts);
        const { raw } = part.finishReason;
        yield { ...part, finishReason: { unified: 'tool-calls', raw } };
      } else {
        yield* release();
        yield part;
      }
    } else if (
      part.type === 'tool-input-start' ||
      part.type === 'tool-call' ||
      part.type === 'error'
    ) {
      called ||= part.type !== 'error';
      yield* release();
      yield part;
    } else if (held.length > 0 || isText(part)) {
      held.push(part);
    } else {
      yield part;
    }
  }
}

// A model told to call a tool sometimes writes the call as JSON text. On those
// steps the text waits for the end of the stream: a valid call to a tool the
// step allows is made, and any other JSON is dropped, so the visitor never reads
// it. A step that forces nothing streams untouched.
export const forcedCallMiddleware: LanguageModelMiddleware = {
  wrapStream: async ({ doStream, params }) => {
    const result = await doStream();
    const names = forcedTools(params);
    if (names === null) return result;
    const reader = result.stream.getReader();
    const parts = repaired(reader, names);
    return {
      ...result,
      stream: new ReadableStream<Part>({
        async pull(controller) {
          const next = await parts.next();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        },
        cancel: (reason) => reader.cancel(reason),
      }),
    };
  },
};
