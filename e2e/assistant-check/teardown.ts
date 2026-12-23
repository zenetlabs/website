import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ASSISTANT_CHECK_STATE } from '../../site.config';
import { BUILD_OUTPUT } from '../build-output';
import { loadReport, runDir } from './modules';

const read = (file: string) =>
  existsSync(file) ? readFileSync(file, 'utf8') : '';

const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8' }).trim();

// Writes report.md, deletes the run's local state and the check build (which
// would reach Workers AI if anything served it), then fails on a hard failure.
async function writeReport(dir: string) {
  const { isRunRecord, renderReport, summarise } = await loadReport();
  const records = read(join(dir, 'turns.jsonl'))
    .split('\n')
    .filter(Boolean)
    .map((line): unknown => JSON.parse(line))
    .filter(isRunRecord);
  const log = read(join(dir, 'server.log'));
  const started = Number(process.env.ASSISTANT_CHECK_STARTED ?? Date.now());
  const file = join(dir, 'report.md');
  writeFileSync(
    file,
    renderReport(records, log, {
      date: new Date().toISOString(),
      branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
      sha: git('rev-parse', '--short', 'HEAD'),
      model: process.env.ASSISTANT_CHECK_MODEL ?? 'unknown',
      minutes: Math.round((Date.now() - started) / 60_000),
    }),
  );
  return { file, ...summarise(records, log) };
}

export default async function teardown() {
  try {
    const { file, turns, notRun, hard, flags, fallbacks, neurons } =
      await writeReport(runDir());
    console.log(
      `assistant check: ${turns} turns, ${notRun} not run, ${hard.length} hard failures, ${flags.length} flags, ${fallbacks} fallbacks, ${Math.round(neurons)} neurons\nreport: ${file}`,
    );
    if (hard.length > 0) {
      throw new Error(`${hard.length} hard checks failed (${file})`);
    }
  } finally {
    rmSync(ASSISTANT_CHECK_STATE, { recursive: true, force: true });
    rmSync(BUILD_OUTPUT, { recursive: true, force: true });
  }
}
