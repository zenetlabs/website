import { z } from 'zod';
import { BOOKING_ATTEMPTS } from '@/lib/booking-limits';
import { GUARD_STATUS } from '@/lib/guard-error';
import type { Locale } from '@/lib/i18n';
import { isLiveHost } from '@/lib/redirects';
import { MINUTE_MS } from '@/lib/time';
import type { BookingDeps } from '@/server/booking';
import {
  claimReadBack,
  type StoredReadBack,
  settleReadBack,
} from '@/server/chat/store';
import { intendedDomain } from '@/server/chat/text';
import { CONSENT_VERSION } from '@/server/lead-fields';
import type { Limiter } from '@/server/rate-limit';
import { gate } from '@/server/request';
import { errorName, jsonError } from '@/server/responses';
import { bookMeeting, pendingOutput } from '@/server/tools/book-meeting';

const MAX_BODY_BYTES = 1024;
// A press that never reported back (the Worker died) stops blocking after this.
const CLAIM_TTL_MS = MINUTE_MS;

export type ChatHoldDeps = BookingDeps & {
  limiter: Limiter;
  turnstileSecret: () => Promise<string>;
  now: () => number;
};

const holdRequestSchema = z.object({
  sessionId: z.uuid(),
  readBackId: z.uuid(),
});

const rejectedSchema = z.object({ status: z.literal('rejected') }).loose();

// What the model reads in the transcript once the button held the time.
const HELD_NOTE: Record<Locale, (label: string) => string> = {
  en: (label) =>
    `(The visitor pressed "Yes, hold this time": ${label} is held and we emailed them a link. The call is booked once they press Confirm in that email within 30 minutes.)`,
  es: (label) =>
    `(El visitante pulsó «Sí, reserva esta hora»: ${label} está guardada y le hemos enviado un enlace por correo. La llamada queda reservada cuando pulse Confirmar en ese correo, en los próximos 30 minutos.)`,
};

function answer(body: Record<string, unknown>): Response {
  return Response.json(
    { ok: true, ...body },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

async function hold(
  readBack: StoredReadBack,
  sessionId: string,
  isTest: boolean,
  request: Request,
  ip: { address: string; secret: string },
  deps: ChatHoldDeps,
  now: number,
): Promise<unknown> {
  // A read-back stored before the tool refused misspelt addresses.
  if (intendedDomain(readBack.email) !== null) {
    return { status: 'rejected', reason: 'email_not_accepted' };
  }
  const url = new URL(request.url);
  const outcome = await bookMeeting.run(
    {
      slot: readBack.slot,
      name: readBack.name,
      email: readBack.email,
      ...(readBack.company === null ? {} : { company: readBack.company }),
      topic: readBack.topic,
      locale: readBack.locale,
      timeZone: readBack.timeZone,
    },
    {
      now,
      channel: 'chat',
      surface: 'chat',
      hostname: url.hostname,
      origin: url.origin,
      consentAt: now,
      attribution: null,
      chatSessionId: sessionId,
      ip,
      testSession: isTest || !isLiveHost(url.hostname),
      deps,
    },
  );
  return outcome.ok ? outcome.result : { status: 'invalid_input' };
}

// The visitor's press of "Yes, hold this time" under a read-back: the consent.
// It is bound to the session and to that read-back (only the session's latest,
// unpressed one, shown under the current consent version), takes one of the
// session's attempts, and holds the time through the booking core, which keeps
// every other cap and check. A session holds once. The session's Turnstile
// check stands; CHAT_LIMITER limits the presses.
export async function handleChatHoldPost(
  request: Request,
  deps: ChatHoldDeps,
): Promise<Response> {
  if (!deps.site.assistant.published) return jsonError('unavailable', 503);
  const gated = await gate({
    request,
    schema: holdRequestSchema,
    label: 'chat-hold',
    limiter: deps.limiter,
    maxBytes: MAX_BODY_BYTES,
    secret: deps.turnstileSecret,
  });
  if (gated.status === 'rejected') {
    return jsonError(gated.error, GUARD_STATUS[gated.error]);
  }
  const { input, ip } = gated;
  const secret = await gated.secret;
  // Without the key the per-IP cap cannot be counted: nothing is held.
  if (secret === null) return jsonError('unavailable', 503);
  const now = deps.now();
  let claim: Awaited<ReturnType<typeof claimReadBack>>;
  try {
    claim = await claimReadBack(deps.db, {
      sessionId: input.sessionId,
      readBackId: input.readBackId,
      now,
      max: BOOKING_ATTEMPTS,
      consentVersion: CONSENT_VERSION,
      claimTtlMs: CLAIM_TTL_MS,
    });
  } catch (error) {
    console.error('chat: hold failed', { code: errorName(error) });
    return jsonError('unavailable', 503);
  }
  switch (claim.status) {
    case 'expired':
      return jsonError('expired', 404);
    case 'stale':
      return jsonError('stale', 409);
    case 'busy':
      return jsonError('busy', 423);
    case 'limit':
      return answer({ result: { status: 'rejected', reason: 'limit' } });
    case 'already_held':
      return answer({ result: { status: 'rejected', reason: 'already_held' } });
    // A second press of a button that held: the same answer, nothing more.
    case 'held':
      return answer({ result: claim.readBack.result, repeated: true });
    case 'claimed':
      break;
  }
  const { readBack, isTest } = claim;
  const settle = (
    state: 'held' | 'failed' | 'shown',
    result: Record<string, unknown> | null,
    note: string | null,
  ) =>
    settleReadBack(deps.db, {
      sessionId: input.sessionId,
      readBackId: readBack.id,
      now,
      state,
      result,
      note,
    }).catch((error: unknown) => {
      console.error('chat: hold settle failed', { code: errorName(error) });
    });
  let result: unknown;
  try {
    result = await hold(
      readBack,
      input.sessionId,
      isTest,
      request,
      { address: ip ?? 'unknown', secret: secret.value },
      deps,
      now,
    );
  } catch (error) {
    console.error('chat: hold failed', { code: errorName(error) });
    result = { status: 'unavailable', reason: 'calendar_error' };
  }
  const pending = pendingOutput.safeParse(result);
  if (pending.success) {
    // Held: the answer stands even if recording it fails.
    await settle(
      'held',
      pending.data,
      HELD_NOTE[readBack.locale](pending.data.label),
    );
    return answer({ result: pending.data });
  }
  const rejected = rejectedSchema.safeParse(result);
  if (rejected.success) {
    await settle('failed', rejected.data, null);
    return answer({ result: rejected.data });
  }
  // A transient failure (calendar, configuration, an error): the button works
  // again, so the visitor can press it once more.
  await settle('shown', null, null);
  return answer({ result: { status: 'unavailable', retry: true } });
}
