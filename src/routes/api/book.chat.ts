import { createFileRoute } from '@tanstack/react-router';

// The chat's "Yes, hold this time" button: the visitor's consent to hold the
// time shown back in the conversation. The handler checks the flags.
export const Route = createFileRoute('/api/book/chat')({
  server: {
    handlers: {
      POST: async ({ request }) =>
        (await import('@/server/chat/hold-route')).postChatHold(request),
      ANY: async () =>
        (await import('@/server/responses')).methodNotAllowed('POST'),
    },
  },
});
