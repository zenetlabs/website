import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type ChatEvent, isChatEvent } from '@/lib/chat-events';
import { clearBusyCache } from '@/server/booking';
import { UNKNOWN_FALLBACK } from '@/server/chat/guard';
import { handleChatPost } from '@/server/chat/handler';
import { chatModel, FALLBACK_MODEL } from '@/server/chat/model';
import { clearTokenCache } from '@/server/google-auth';
import { serverConfig } from '../../../site.config';
import {
  bookingDeps,
  newWorld,
  signingCredentials,
  TEST_SERVER,
} from '../../../test/google';

// The handler over the real provider: what Workers AI streams, as createAI
// parses it, through the guards the visitor's text passes.
const ORIGIN = 'https://zenetlabs.com';
const NOW = Date.UTC(2027, 0, 4, 8, 0);
const ASSISTANT = serverConfig('production').assistant;
const MARKUP =
  '<|DSML| calls>\n<|DSML| invoke name="get_page">Zebra</|DSML| invoke>\n</|DSML| calls>';

type Delta = Record<string, unknown>;

function streamed(deltas: Delta[], reason: 'stop' | 'tool_calls') {
  const events = [
    ...deltas.map((delta) => ({ choices: [{ index: 0, delta }] })),
    { choices: [{ index: 0, delta: {}, finish_reason: reason }] },
    { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 20 } },
  ];
  return new Response(
    [...events.map((event) => JSON.stringify(event)), '[DONE]']
      .map((data) => `data: ${data}\n\n`)
      .join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

const typed = (text: string): Delta[] =>
  [...text].map((content) => ({ content }));
const called = (name: string, input: unknown): Delta => ({
  tool_calls: [
    {
      index: 0,
      id: `call-${name}`,
      type: 'function',
      function: { name, arguments: JSON.stringify(input) },
    },
  ],
});

function isAi(value: unknown): value is Ai {
  return typeof value === 'object' && value !== null && 'run' in value;
}

let secret: string;

beforeEach(async () => {
  secret = JSON.stringify((await signingCredentials()).credentials);
  clearTokenCache();
  clearBusyCache();
  vi.restoreAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

type Answer = Response | Error;

async function turn(message: string, answers: Answer[]) {
  const inputs: unknown[] = [];
  const models: string[] = [];
  const binding: unknown = {
    run: async (model: string, input: unknown) => {
      models.push(model);
      inputs.push(input);
      const next = answers.shift();
      if (!next) throw new Error('unexpected request');
      if (next instanceof Error) throw next;
      return next;
    },
  };
  if (!isAi(binding)) throw new Error('fake');
  const world = newWorld(NOW);
  world.turnstile = {
    success: true,
    action: 'chat',
    hostname: 'zenetlabs.com',
  };
  const background: Promise<unknown>[] = [];
  const response = await handleChatPost(
    new Request(`${ORIGIN}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({
        locale: 'en',
        message,
        page: '/pricing',
        timeZone: 'Asia/Singapore',
        turnstileToken: 'token',
      }),
    }),
    {
      ...bookingDeps(env.DB, world, secret, background),
      server: { ...TEST_SERVER, assistant: ASSISTANT },
      limiter: { limit: async () => ({ success: true }) },
      turnstileSecret: async () => 'ts-secret',
      now: () => NOW,
      model: (session, served) =>
        chatModel(binding, ASSISTANT, session, served),
    },
  );
  const lines = new TextDecoder()
    .decode(await response.arrayBuffer())
    .split('\n')
    .filter(Boolean);
  await Promise.all(background);
  const list: ChatEvent[] = [];
  for (const line of lines) {
    const event: unknown = JSON.parse(line);
    if (isChatEvent(event)) list.push(event);
  }
  const text = list
    .flatMap((event) => (event.t === 'text' ? [event.v] : []))
    .join('');
  return { inputs, models, list, text };
}

describe('the chat over createAI', () => {
  it('cuts tool-call markup that arrives a character at a time on the last step', async () => {
    const { inputs, text } = await turn('What happens during a sync?', [
      streamed([called('get_faq', { query: 'sync' })], 'tool_calls'),
      streamed([called('search_site', { query: 'sync' })], 'tool_calls'),
      streamed([called('get_page', { page: 'integrations' })], 'tool_calls'),
      streamed(typed(MARKUP), 'stop'),
    ]);
    expect(inputs).toHaveLength(4);
    expect(inputs[3]).toMatchObject({ tool_choice: 'none' });
    expect(text).toBe(UNKNOWN_FALLBACK.en.booking);
  });

  it('cuts it on a step that forces a tool, before the call the model then makes', async () => {
    const { inputs, list, text } = await turn('Can I book a call?', [
      streamed(
        [...typed(MARKUP), called('check_availability', {})],
        'tool_calls',
      ),
      streamed(typed('These times are free.'), 'stop'),
    ]);
    expect(inputs[0]).toMatchObject({
      tool_choice: { function: { name: 'check_availability' } },
    });
    expect(text).not.toMatch(/DSML|Zebra/);
    expect(text).toContain('These times are free.');
    expect(list).toContainEqual(expect.objectContaining({ t: 'slots' }));
  });

  const CALL = '{"name":"check_availability","arguments":{}}';
  const FREE = 'These times are free.';
  const whole = (text: string): Delta[] => [{ content: text }];
  const free = () => streamed(typed(FREE), 'stop');
  const refused = () => new Error('3021: rate limiting');

  it.each([
    ['in one chunk', whole, false],
    ['a character at a time', typed, false],
    ['in one chunk, by the fallback', whole, true],
    ['a character at a time, by the fallback', typed, true],
  ] as const)(
    'makes the forced call the model wrote as JSON %s',
    async (_, write, fallback) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { inputs, models, list, text } = await turn('Can I book a call?', [
        ...(fallback ? [refused()] : []),
        streamed(write(CALL), 'stop'),
        free(),
      ]);
      expect(text).toBe(FREE);
      expect(list).toContainEqual({ t: 'tool', name: 'check_availability' });
      expect(list).toContainEqual(expect.objectContaining({ t: 'slots' }));
      expect(list.filter(({ t }) => t === 'error')).toEqual([]);
      expect(models.at(-2)).toBe(fallback ? FALLBACK_MODEL : ASSISTANT.model);
      expect(inputs).toHaveLength(fallback ? 3 : 2);
    },
  );

  it.each([
    ['an unknown tool', '{"name":"delete_everything","arguments":{}}'],
    ['a tool other than the forced one', '{"name":"get_faq","query":"x"}'],
    ['a call cut short', '{"name":"check_availability","argum'],
    [
      'arguments that are not JSON',
      '{"name":"check_availability","arguments":"{from"}',
    ],
    ['a call after an announcement', `Let me look. ${CALL}`],
    ['a call in a code fence', `\`\`\`json\n${CALL}\n\`\`\``],
  ])('never shows, or makes, %s', async (_, written) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { inputs, list, text } = await turn('Can I book a call?', [
      streamed(typed(written), 'stop'),
    ]);
    expect(inputs).toHaveLength(1);
    expect(text).not.toMatch(/[{}"`]|check_availability/);
    expect(list.filter(({ t }) => t === 'tool')).toEqual([]);
    // The AI SDK refuses a forced step without its call: the panel's notice.
    expect(list).toContainEqual({ t: 'error', code: 'unavailable' });
  });

  it('shows ordinary prose from a forced step as it is', async () => {
    const prose =
      'Yes, a call takes 30 minutes and it is free. Which day suits you?';
    const { text } = await turn('Can I book a call?', [
      streamed(typed(prose), 'stop'),
    ]);
    expect(text).toBe(prose);
  });

  it('makes a structured call once and drops the copy written beside it', async () => {
    const { inputs, list, text } = await turn('Can I book a call?', [
      streamed(
        [...typed(`Let me look. ${CALL}`), called('check_availability', {})],
        'tool_calls',
      ),
      free(),
    ]);
    expect(text.replace(/\s+/g, ' ')).toBe(`Let me look. ${FREE}`);
    expect(list.filter(({ t }) => t === 'tool')).toHaveLength(1);
    expect(inputs).toHaveLength(2);
  });

  it('leaves JSON alone on a step that forces nothing', async () => {
    const { inputs, list, text } = await turn('What happens during a sync?', [
      streamed(typed('{"name":"get_faq","arguments":{}}'), 'stop'),
    ]);
    expect(text).toBe('{"name":"get_faq","arguments":{}}');
    expect(inputs).toHaveLength(1);
    expect(list.filter(({ t }) => t === 'tool')).toEqual([]);
  });
});
