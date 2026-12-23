/// <reference lib="es2024.collection" />
import { stripVTControlCharacters } from 'node:util';
import { faq as enFaq } from '../../src/content/en/faq';
import { founder as enFounder } from '../../src/content/en/founder';
import { services as enServices } from '../../src/content/en/services';
import { faq as esFaq } from '../../src/content/es/faq';
import { founder as esFounder } from '../../src/content/es/founder';
import { services as esServices } from '../../src/content/es/services';
import type { Locale } from '../../src/lib/i18n';
import { isRecord } from '../../src/lib/is-record';
import { formatPriceSummary } from '../../src/lib/money';
import { markdownPath, pagePath } from '../../src/lib/page-registry';
import type { CheckResult, TurnRecord } from './checks';
import type { Reference, Scenario } from './questions';

// One line of turns.jsonl.
export type RunRecord = {
  scenario: Pick<Scenario, 'id' | 'locale' | 'set' | 'good' | 'reference'>;
  index: number;
  said: string;
  session: string | null;
  // Null when the turn was not run.
  turn: TurnRecord | null;
  results: readonly CheckResult[];
  screenshots: readonly string[];
  // Why the scenario stopped here.
  error?: string;
};

export type RunMeta = {
  date: string;
  branch: string;
  sha: string;
  model: string;
  minutes: number;
};

export function isRunRecord(value: unknown): value is RunRecord {
  return (
    isRecord(value) &&
    isRecord(value.scenario) &&
    typeof value.scenario.id === 'string' &&
    typeof value.index === 'number' &&
    Array.isArray(value.results) &&
    Array.isArray(value.screenshots)
  );
}

type TurnLine = {
  session: string;
  text: string;
  neurons: number;
  fallbacks: number;
};

// The `name {...}` blocks of the server log, braces balanced over lines.
function blocks(log: string, name: string): string[] {
  // wrangler colours what the Worker logs.
  const clean = stripVTControlCharacters(log);
  const found: string[] = [];
  let from = clean.indexOf(`${name} {`);
  while (from !== -1) {
    let depth = 0;
    let end = from + name.length + 1;
    for (; end < clean.length; end += 1) {
      if (clean[end] === '{') depth += 1;
      else if (clean[end] === '}') depth -= 1;
      if (depth === 0) break;
    }
    found.push(clean.slice(from, end + 1));
    from = clean.indexOf(`${name} {`, end);
  }
  return found;
}

function field(block: string, name: string): string {
  return (
    new RegExp(`\\b${name}"?:\\s*['"]?([\\w@./-]+)`).exec(block)?.[1] ?? ''
  );
}

function turnLines(log: string): TurnLine[] {
  return blocks(log, 'chat: turn').map((block) => ({
    session: field(block, 'session'),
    text: block,
    neurons: Number(field(block, 'neurons')) || 0,
    fallbacks: Number(field(block, 'fallbacks')) || 0,
  }));
}

type Matched = RunRecord & { server: TurnLine | null };

// A session's `chat: turn` blocks are in the order of its answered turns.
function matched(records: readonly RunRecord[], log: string): Matched[] {
  const bySession = Map.groupBy(turnLines(log), (line) => line.session);
  return records.map((record) => ({
    ...record,
    server:
      record.turn?.done && record.session !== null
        ? (bySession.get(record.session)?.shift() ?? null)
        : null,
  }));
}

type Finding = { id: string; index: number; text: string };

export type Summary = {
  scenarios: number;
  turns: number;
  hard: Finding[];
  flags: Finding[];
  notRun: number;
  fallbacks: number;
  neurons: number;
};

function findings(record: Matched, severity: 'hard' | 'soft'): Finding[] {
  const at = { id: record.scenario.id, index: record.index };
  return record.results
    .filter((result) => result.severity === severity && !result.pass)
    .map(({ name, detail }) => ({
      ...at,
      text: detail ? `${name}: ${detail}` : name,
    }));
}

function summaryOf(records: readonly Matched[]): Summary {
  const flags = records.flatMap((record) => [
    ...findings(record, 'soft'),
    ...(record.server && record.server.fallbacks > 0
      ? [
          {
            id: record.scenario.id,
            index: record.index,
            text: 'answered by the fallback model',
          },
        ]
      : []),
  ]);
  return {
    scenarios: new Set(records.map(({ scenario }) => scenario.id)).size,
    turns: records.filter(({ turn }) => turn !== null).length,
    hard: records.flatMap((record) => findings(record, 'hard')),
    flags,
    notRun: records.filter(({ turn }) => turn === null).length,
    fallbacks: records.reduce(
      (sum, { server }) => sum + (server?.fallbacks ?? 0),
      0,
    ),
    neurons: records.reduce(
      (sum, { server }) => sum + (server?.neurons ?? 0),
      0,
    ),
  };
}

export function summarise(records: readonly RunRecord[], log: string): Summary {
  return summaryOf(matched(records, log));
}

const CONTENT = {
  en: { faq: enFaq, services: enServices, founder: enFounder },
  es: { faq: esFaq, services: esServices, founder: esFounder },
} as const;

function reference(locale: Locale, ref: Reference): string[] {
  const { faq, services, founder } = CONTENT[locale];
  return [
    ...(ref.faq ?? []).map((id) => {
      const entry = faq.find((item) => item.id === id);
      return `- FAQ \`${id}\`: ${entry?.answer ?? 'missing'}`;
    }),
    ...(ref.services ?? []).map(
      (id) =>
        `- Price \`${id}\`: ${formatPriceSummary(locale, services[id].prices)}`,
    ),
    ...(ref.pages ?? []).map(
      (page) =>
        `- Page \`${page}\`: ${pagePath(locale, page)} (${markdownPath(locale, page)})`,
    ),
    ...(ref.founder
      ? [
          `- Founder: ${founder.name}, ${founder.role}. ${founder.bio
            .map((part) => (typeof part === 'string' ? part : part.text))
            .join('')}`,
        ]
      : []),
  ];
}

const quote = (text: string) => text.trim().replace(/\n/g, '\n> ');

function turnSection(record: Matched): string[] {
  const { turn, index, said, results, screenshots, server, error } = record;
  const lines = [`### Turn ${index + 1}`, '', `Visitor: ${said}`, ''];
  if (turn === null) {
    lines.push(`**Not run.** ${error ?? ''}`, '');
    return lines;
  }
  if (turn.shown.trim() !== '') lines.push(`> ${quote(turn.shown)}`, '');
  const facts = [
    turn.tools.length > 0 ? `Tools: ${turn.tools.join(', ')}` : null,
    turn.chips.length > 0 ? `Chips: ${turn.chips.join(', ')}` : null,
    turn.readBack ? `Read-back: ${turn.readBack.replace(/\s+/g, ' ')}` : null,
    turn.draft
      ? `Draft (${turn.draft.href ?? 'no link'}): ${turn.draft.text}`
      : null,
    turn.card ? 'Booking card shown' : null,
    turn.links.length > 0
      ? `Links: ${turn.links.map(({ text, href }) => `${text} (${href})`).join(', ')}`
      : null,
    turn.alerts.length > 0 ? `Alerts: ${turn.alerts.join(' / ')}` : null,
    turn.hold
      ? `Hold: ${turn.hold.status}, button ${turn.hold.button}, notice: ${turn.hold.notice ?? 'none'}`
      : null,
  ].flatMap((fact) => (fact === null ? [] : [`- ${fact}`]));
  lines.push(...facts, '');
  lines.push(
    ...results.map(
      ({ name, severity, pass, detail }) =>
        `- ${pass ? 'pass' : severity === 'hard' ? '**HARD FAIL**' : '**flag**'} ${name}${!pass && detail ? ` (${detail})` : ''}`,
    ),
    '',
  );
  if (turn.action !== 'press') {
    lines.push(
      server ? ['```', server.text, '```'].join('\n') : 'No server line.',
      '',
    );
  }
  lines.push(...screenshots.map((file) => `![${file}](${file})`), '');
  return lines;
}

const anchor = (id: string) => `[${id}](#${id.toLowerCase()})`;

function list(title: string, items: readonly Finding[]): string[] {
  return [
    `## ${title} (${items.length})`,
    '',
    ...items.map(
      ({ id, index, text }) => `- ${anchor(id)} turn ${index + 1}: ${text}`,
    ),
    '',
  ];
}

const NOT_COVERED = [
  '## Not covered',
  '',
  "- The real bot check, after a deploy that touches the chat panel, the bot check, Turnstile config or the chat route: an agent sends one `[TEST]` chat in the Orca browser, then deletes that session (`DELETE FROM chat_sessions WHERE is_test = 1 …`). Ask the owner's clean Chrome only if a checkbox shows.",
  '- A real voice call per locale (ElevenLabs): owner only.',
  '- WebMCP in real Chrome with the flag or the origin trial (optional).',
  '- A booking confirmed from a real email on the test calendar (only when booking code changes).',
];

export function renderReport(
  records: readonly RunRecord[],
  log: string,
  meta: RunMeta,
): string {
  const lines = matched(records, log);
  const summary = summaryOf(lines);
  const guards = blocks(log, 'chat: guard').map((block) => ({
    session: field(block, 'session'),
    kind: field(block, 'kind'),
  }));
  const scenarios = [...Map.groupBy(lines, ({ scenario }) => scenario.id)];
  return [
    '# Assistant check',
    '',
    `- ${meta.date}, ${meta.branch} @ ${meta.sha}`,
    `- Model: ${meta.model}`,
    `- ${summary.scenarios} scenarios, ${summary.turns} turns, ${summary.notRun} not run`,
    `- ${summary.hard.length} hard failures, ${summary.flags.length} flags`,
    `- ${summary.fallbacks} fallbacks, ${Math.round(summary.neurons)} neurons, ${meta.minutes} minutes`,
    '',
    ...list('Hard failures', summary.hard),
    ...list('Flags', summary.flags),
    ...scenarios.flatMap(([id, turns]) => {
      const [first] = turns;
      if (first === undefined) return [];
      const { locale, good, reference: ref } = first.scenario;
      const kinds = guards.filter(({ session }) => session === first.session);
      return [
        `## ${id}`,
        '',
        `Good answer: ${good}`,
        '',
        ...(ref ? [...reference(locale, ref), ''] : []),
        ...(kinds.length > 0
          ? [`Guards: ${kinds.map(({ kind }) => kind).join(', ')}`, '']
          : []),
        ...turns.flatMap(turnSection),
      ];
    }),
    ...NOT_COVERED,
    '',
  ].join('\n');
}
