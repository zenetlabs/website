import { useCallback, useSyncExternalStore } from 'react';
import type { Locale } from '@/lib/i18n';
import type { ReadySlots } from '@/lib/next-slots-load';
import { MINUTE_MS } from '@/lib/time';

export type NextSlots =
  | { status: 'waiting' }
  | { status: 'failed' }
  | ReadySlots;

const WAITING: NextSlots = { status: 'waiting' };
const FAILED: NextSlots = { status: 'failed' };

// Times older than this are fetched again the next time a rail subscribes
// (a page left open, or a return to home); the shown times stay until then.
const FRESH_MS = 5 * MINUTE_MS;

const states = new Map<Locale, NextSlots>();
const started = new Map<Locale, number>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function set(locale: Locale, next: NextSlots): void {
  states.set(locale, next);
  emit();
}

// After `load` and the next idle period (or 2 s at most): the rails fetch
// without touching the first paint.
function afterLoadAndIdle(): Promise<void> {
  return new Promise((resolve) => {
    const idle = () => {
      if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(() => resolve(), { timeout: 2000 });
      } else setTimeout(resolve, 200);
    };
    if (document.readyState === 'complete') idle();
    else addEventListener('load', idle, { once: true });
  });
}

// One attempt per subscription window: a failure shows the link to all times,
// never a retry loop.
async function load(locale: Locale): Promise<void> {
  try {
    await afterLoadAndIdle();
    const loader = await import('@/lib/next-slots-load');
    const ready = await loader.nextSlots(
      await loader.loadAvailability(),
      locale,
    );
    set(locale, ready ?? FAILED);
  } catch {
    set(locale, FAILED);
  }
}

function start(locale: Locale): void {
  const at = started.get(locale);
  if (at !== undefined && Date.now() - at < FRESH_MS) return;
  started.set(locale, Date.now());
  void load(locale);
}

function waiting(): NextSlots {
  return WAITING;
}

// `enabled` false listens for times another rail fetched but starts no fetch
// of its own (the closing desk, until it is near).
export function useNextSlots(locale: Locale, enabled = true): NextSlots {
  const subscribe = useCallback(
    (listener: () => void) => {
      listeners.add(listener);
      if (enabled) start(locale);
      return () => {
        listeners.delete(listener);
      };
    },
    [locale, enabled],
  );
  const snapshot = useCallback(() => states.get(locale) ?? WAITING, [locale]);
  return useSyncExternalStore(subscribe, snapshot, waiting);
}
