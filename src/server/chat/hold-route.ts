import { env } from 'cloudflare:workers';
import { handleChatHoldPost } from '@/server/chat/hold';
import { bookingDeps } from '@/server/tool-deps';

// Apart from the chat route, so a press never loads the AI SDK.
export function postChatHold(request: Request): Promise<Response> {
  return handleChatHoldPost(request, {
    ...bookingDeps(),
    limiter: env.CHAT_LIMITER,
    turnstileSecret: () => env.TURNSTILE_SECRET_KEY.get(),
    now: () => Date.now(),
  });
}
