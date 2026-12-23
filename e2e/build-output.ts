import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord } from '../src/lib/is-record';

export const BUILD_OUTPUT = '.cloudflare/output';
const WORKER = join(process.cwd(), BUILD_OUTPUT, 'v1/workers/default');
const CONFIG = join(WORKER, 'worker.config.json');

export const CLIENT_DIR = join(WORKER, 'assets');

// The type of each binding the built Worker declares; null without a build.
// An unreadable config throws, so a change of format cannot pass for "no AI".
export function builtBindings(): Map<string, unknown> | null {
  if (!existsSync(CONFIG)) return null;
  const config: unknown = JSON.parse(readFileSync(CONFIG, 'utf8'));
  if (!isRecord(config) || !isRecord(config.env)) {
    throw new Error(`${CONFIG} lists no bindings: has its format changed?`);
  }
  return new Map(
    Object.entries(config.env).map(([name, binding]) => [
      name,
      isRecord(binding) ? binding.type : undefined,
    ]),
  );
}
