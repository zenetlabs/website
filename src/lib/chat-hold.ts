import type { ChatCopy } from '@/content/types';
import type { HoldOutcome } from '@/lib/chat-events';
import { addNotice, holdTime } from '@/lib/chat-store';

function holdMessage(
  copy: ChatCopy,
  kind: Exclude<HoldOutcome['kind'], 'held' | 'busy' | 'expired'>,
): string {
  switch (kind) {
    case 'taken':
      return copy.booking.taken;
    case 'limit':
      return copy.booking.limit;
    case 'disposable':
      return copy.booking.disposable;
    case 'stale':
      return copy.readBack.stale;
    case 'alreadyHeld':
      return copy.readBack.alreadyHeld;
    case 'retry':
      return copy.readBack.retry;
    case 'rate':
      return copy.booking.rate;
    case 'error':
      return copy.booking.error;
  }
}

// The press of "Yes, hold this time": a held time becomes the store's notice;
// a refusal says why.
export function pressHold(readBackId: string, copy: ChatCopy): void {
  void holdTime(readBackId).then((outcome) => {
    if (
      outcome === null ||
      outcome.kind === 'held' ||
      outcome.kind === 'busy' ||
      outcome.kind === 'expired'
    ) {
      return;
    }
    addNotice(holdMessage(copy, outcome.kind));
  });
}
