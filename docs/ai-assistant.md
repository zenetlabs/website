# AI assistant: tools API, bookings and chat

This file holds the shared tool layer and the booking flow (R9) and the site chat assistant (R10, from "Chat assistant" on). WebMCP (R11, from "WebMCP" on) and the voice agent (R12) extend it.

## Tools API

One registry, `src/server/tools/registry.ts`, defines ten tools with zod input and output schemas. Chat, WebMCP and the voice webhooks all read it.

| Tool | Does | Mutates |
|---|---|---|
| `get_faq` | keyword search of the home FAQ, up to 3 answers with their URL | no |
| `get_pricing` | the official price list (or one service), formatted | no |
| `estimate_project` | the calculator estimate. `unavailable` / `not_published` while `calculator.published` is false | no |
| `check_availability` | up to 30 free 30-minute slots from a date (`from`, `to`, `timeZone`), with `more` when there are others; each `start`/`end` is ISO 8601 in the visitor's wall clock with its offset (`2026-11-17T17:00:00+08:00`, the same instant as the UTC form, so no caller reads a UTC hour as local) beside its hand-formatted `label` | no |
| `book_meeting` | holds a slot, creates the Google event with a Meet link, stores a `booking` lead, sends both emails | yes |
| `navigate` | client-only (declared for schema sharing); `resolveNavigation` in `src/lib/navigate.ts` | no |
| `list_pages` | `{ pages: [{ id, title }] }` for the pages of the locale (`pagesIn`), WebMCP only | no |
| `get_page` | one page of the site as its `.md`: without `section` the title, description and headings; with one, the text under that heading in parts of at most 1,500 characters (`part`, `parts`, `next`). `not_available` for `book`, a page missing in the locale and a dark page | no |
| `search_site` | up to 5 passages (2 per page, excerpts of at most 200 characters) from the locale's `llms-full` text, with their page id, plus the contact block | no |
| `open_contact_form` | client-only: puts a drafted message into the contact form (`/contact?message=`); nothing is sent | no |

**Who gets what.** WebMCP: all ten (nine in production while the calculator is dark, because `enabledTools` drops `estimate_project` while `calculator.published` is false). Chat and voice (`offeredTools`): the same minus `list_pages`, because their knowledge block already lists every page id with its title. `open_contact_form` is a client tool everywhere, so `POST /api/tools/open_contact_form` is 404 `unknown`.

**Reading the site.** `get_page` renders the page's Markdown in process: `src/server/page-markdown.ts` imports TanStack's server entry (`@tanstack/react-start/server-entry`, the handler `src/server.ts` calls), fetches the page with `Accept: text/html` and runs the result through `toMarkdownResponse`, the converter behind `/<page>.md`. It is memoised per `locale:page` per isolate and forgets failures; a failed render is a 503 `unavailable` (never the page body). `page-outline.ts` reads the converter's format (headings, links reduced to their text). `get_page` accepts registry ids only. `search_site` indexes `llms-full` (`llmsFullText`): a passage is a heading with the lines under it, mapped to its page by the heading's link, else the nearest linked `###`, else its section; `Pages` and `Optional` are skipped. It scores like the FAQ search (heading x3), but without the loose "text word starts the query word" match, so English "Holded" honestly finds nothing.

### HTTP

| Request | Answer |
|---|---|
| `GET /api/tools` | manifest `{ version, tools[] }` with `inputSchema` / `outputSchema` (JSON Schema from zod), `Cache-Control: public, max-age=300` |
| `POST /api/tools/:name` | `200 { ok: true, result }` for every tool outcome, including `unavailable` and `rejected` |
| other methods | 405 with `Allow` |
| `GET /api/health` | `{ ok, booking, toolsBearer, assistant, voice }`; each boolean means the feature is published and its secrets parse. No Google, Workers AI or ElevenLabs call |

Transport errors are `{ ok: false, error, issues? }` with `Cache-Control: no-store`:

| Status | `error` | When |
|---|---|---|
| 404 | `unknown` | no such tool, or `navigate` / `open_contact_form` (client-only) |
| 401 | `auth` | an `Authorization` header is present and wrong (never falls through to the browser path) |
| 401 | `session` | a bearer call without a live voice session (see Voice) |
| 403 | `origin` | browser `book_meeting` without a same-origin `Origin` |
| 415 | `unsupported` | not `application/json` |
| 429 | `rate` | `TOOLS_LIMITER` (reads) or `BOOK_LIMITER` (booking), `Retry-After: 60` |
| 413 | `too-large` | body over 16 KiB |
| 400 | `invalid` | schema failure, with `issues: [{ path, message }]` (at most 10, never the values) |
| 403 | `captcha` | Turnstile action `book` failed |
| 503 | `unavailable` | the Turnstile secret is unreadable, or the tool threw (logged as `{ tool, code }`) |

Auth matrix:

- **Read tools:** public, `TOOLS_LIMITER` per `CF-Connecting-IP`.
- **`book_meeting` from a browser:** same-origin `Origin`, `BOOK_LIMITER`, and the body extends the tool input with `consent: true`, `turnstileToken`, `website` (honeypot, must be empty) and `attribution`. A filled honeypot gets a fake `booked` result and nothing is stored or sent.
- **Any tool from a server (the voice agents):** `Authorization: Bearer <TOOLS_BEARER_SECRET>` plus `X-Voice-Session`. Channel `voice`, no Turnstile, no per-IP limit; the session stands in for them (see Voice). The D1 caps still apply.

Curl examples (local preview with `scripts/fake-services.mjs`):

```bash
curl -s localhost:4173/api/tools | head -c 300
curl -s -X POST localhost:4173/api/tools/get_pricing -H 'Content-Type: application/json' -d '{"locale":"es"}'
curl -s -X POST localhost:4173/api/tools/check_availability -H 'Content-Type: application/json' -d '{"timeZone":"Asia/Tokyo","limit":5}'
curl -s -X POST localhost:4173/api/tools/book_meeting -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <local-tools-bearer>' -H 'X-Voice-Session: <session-id>' \
  -d '{"slot":"2027-01-12T09:00:00.000Z","name":"[TEST] Ada","email":"ada@example.com","topic":"Automate our inbox triage.","confirmed":true}'
```

### Booking rules

`src/content/booking-rules.ts` (Europe/Madrid wall clock): Monday to Thursday, 10:00-16:00 (the last call starts at 15:30; 16:00 Madrid is 23:00 in Shanghai in winter and 22:00 in summer), 30-minute slots, 15-minute buffer, at most 3 a day, at least 12 h notice, 14-day horizon. No calls on Spanish national holidays, the Comunidad de Madrid's, the cities of Madrid's and Barcelona's, Catalonia's or Singapore's public holidays (`src/content/booking-holidays.ts`, a dated list for the years the horizon can reach, each a full day in its own zone; a day past the list's last year is closed and logged once as `booking: holidays not listed`, and the booking door shows it as not open yet): a working day closes when a holiday in either place touches any part of its window. `candidateSlots` (`src/server/booking-slots.ts`, server only, with the rest of the rules) drops those days, so the page, `check_availability`, `book_meeting` and the confirm (`checkSlot`) all refuse them. The booking door draws a month grid (two months when the horizon crosses a month end) from the slots plus `calendar` in the page data (`bookingCalendar`: now, the notice, the horizon, the weekdays with calls and every working day's span with its holidays, names included, so the client never imports the holiday list), so a closed day says why: past, too soon, a day with no calls ("Calls are Monday to Thursday", from the rules' days), holiday (named), fully booked or not open yet. The grid is a semantic table of named day buttons with the WAI-ARIA date grid keys. The server renders it; in the browser its code is a lazy chunk (prefetched with the times on a client navigation). The island takes the browser's zone only after its root has committed (`rootRef`), since an update to a boundary that has not hydrated would replace the server HTML with the empty fallback; until then only the calendar is disabled. A chunk that fails to load leaves the mail address. Slots are shown in the visitor's zone, hand-formatted by `src/lib/slot-format.ts` (never render `Intl` output).

Guards in D1 (`bookings`, migrations `0002_bookings.sql` and `0006_booking_confirmation.sql`), one batch per hold: an overlapping active booking, the third booking of the owner day (pending requests included), a second pending or active booking from the same mailbox (`email_key`) in 24 hours and the email caps (below) each lose the hold. A request holds its slot for 30 minutes (`confirmMinutes`); the click on Confirm turns it into the 120 s insert window (`holdSeconds`). Statuses: `held` (pending while it has a `request` and no `confirmed_at`), `confirmed`, `unknown`, `failed`, `expired`, `cancelled`. `unknown` means the insert response was lost and the follow-up read failed too: the event may exist, so the slot, the day and the address stay blocked until the owner checks the calendar and sets the row to `confirmed` or `cancelled`. `failed`, `expired` and `cancelled` rows are deleted after 30 days; `confirmed` and `unknown` rows live with their lead (24 months).

### Google Calendar

Service account with domain-wide delegation impersonating the booking user. Scopes `calendar.events.owned` and `calendar.freebusy`. The token is a signed JWT exchanged at Google's token URL (RS256 through `jose`), cached per isolate. Free/busy fails closed. The event has a fixed per-locale summary and description, the visitor's email as the only attendee, `sendUpdates=all`, a Meet request and a deterministic id (`bk` + booking id) so a lost insert response can be recovered with a `get`.

The calendar secret is one JSON bundle (the downloaded key plus `subject`, `calendar_id`, an optional `test_calendar_id` and an optional `busy_calendar_ids`, at most 49 of the owner's other calendars). Missing, the placeholders `UNSET` and `unconfigured`, invalid JSON or a failed schema all mean "not configured": `/api/health` says `booking:false`, the tools answer `unavailable` / `not_configured` (never a 5xx) and the booking door says booking is unavailable, linking the message door. The deploy needs the Secrets Store entry to exist, so it holds the placeholder `unconfigured` until the owner edits it. An invalid bundle is parsed once per isolate and logged once. The host decides, never the name: on any non-live host (local, previews, workers.dev) free/busy, the booking and the `is_test` rows all use `test_calendar_id`; on the live host they use `calendar_id`. The acceptance booking therefore runs on a preview alias; if it runs on the live host after the flip, delete the event and the `[TEST]` rows by hand. Free/busy asks for `calendar_id` plus `busy_calendar_ids` in one request on the live host and for the test calendar alone elsewhere; the busy blocks of all of them are merged. An extra calendar Google cannot find (`notFound`, or no entry in the reply; ids match the reply keys case-insensitively) is skipped and logged as `booking: busy calendar error { index, reason }` (the index in the list, never an id); any other per-calendar error fails closed like the main calendar's. `/api/health` carries `busyCalendarsOk`, false while the last free/busy read in that isolate skipped an extra calendar. The list may not repeat an id or hold the main or test calendar.

Error codes in Workers Logs (`booking: calendar error { op, code }`):

| Code | Meaning |
|---|---|
| `auth_unauthorized_client` | domain-wide delegation not authorised yet, or the client ID is wrong |
| `auth_access_denied` | a scope is missing from the delegation entry |
| `auth_invalid_grant` | bad key, `subject` unknown, or clock skew |
| `auth_key` | the private key does not parse |
| `dwd` | insert refused for a service account without delegation |
| `conference` | Meet could not be created (Meet off for the user, or the conference failed) |
| `freebusy_*` (also `freebusy_<reason>` from an extra calendar other than `notFound`), `insert_*`, `network`, `timeout` | Google or network failure |

A skipped extra calendar logs `booking: busy calendar error { index, reason }` (`reason` is `notFound` or `missing`); runbook section 12 has the playbook.

### Email confirmation

Nothing reaches the calendar, and the owner hears nothing, until the visitor clicks a link sent to their email (owner decision D14, 2026-11-05). Every channel works the same way: the contact page's booking door (`/contact?door=book`), the chat card, the WebMCP dialog and voice.

1. **Request** (`POST /api/tools/book_meeting`). Browser bodies carry `surface: 'page' | 'chat' | 'webmcp'`; the server derives the Turnstile action (`book-page`, `book-chat`, `book-webmcp`, one table in `src/lib/booking-surfaces.ts` shared with the clients) and the channel from it, so a token minted for one surface fails on another. Order: the gate (origin, JSON, `BOOK_LIMITER`, size, schema), the flag and the calendar secret (with booking off, a honeypot hit gets exactly the `not_configured` answer a real request gets, before any Siteverify call), the honeypot, strict Turnstile, then in the booking core (the target resolved once and passed on) the disposable-domain check (`email_not_accepted`), the resend path, fresh free/busy and `checkSlot`, and the hold batch. The answer is `{ status: 'pending', start, end, label, expiresAt, resent }`.
2. **Hold batch** (one D1 batch): sweep lapsed holds (`expired`, `request` nulled), insert the pending row under every cap, bump the IP counter and queue the `verify` row in `booking_emails`, both only if the row exists.
3. **Verify email**: tried inline for up to 4 s, then left to the cron. The secret is an HMAC-SHA-256 of `verify|<booking_emails id>` keyed with the Turnstile secret (32 bytes, base64url), so a retry of the same email carries the same link and the same message, and Resend's idempotency key holds. Only its SHA-256 is stored (`confirm_hash`), and only after Resend accepted the email, by a guarded update that only works while the request is pending: a failed or throttled resend never replaces the link the visitor already has; a resend that went out makes the older link `invalid`. The email names the time the hold lapses ("before 4:30 pm"), hand-formatted in the visitor's zone.
4. **The link** is `<request origin>/contact?confirm=<booking-id>.<secret>&door=book` (`/es/contacto…` in Spanish); it shows the booking door alone. A link minted before the move (`/book?confirm=…`, `/es/reservar?confirm=…`) answers 301 to that form, query kept. Opening it (`GET` or `HEAD`) never changes anything: link scanners prefetch. The page shows the slot, "30 minutes on Google Meet" and the masked address, never the name, company or topic, and sends `noindex`, `private, no-store` and `Referrer-Policy: same-origin` (not `no-referrer`: under `no-referrer` browsers send `Origin: null` on the form post, which the guard refuses).
5. **Confirm**: a native `<form method="post" action="/api/book/confirm">` (works without JavaScript, never auto-submitted). The POST needs `Origin` equal to the request origin, `Sec-Fetch-Site: same-origin` when present, a form body of at most 1 KB and `BOOK_LIMITER`. Then: the constant-time token check, a fresh snapshot with the booking's own row excluded and `checkSlot` at the row's `created_at` (only conflicts matter now), the one-time consume (`confirmed_at`), `createEvent` (`bk<id>`) and the lead (`consent_at` = request time). The answer is a 303 back to the link, with `&outcome=taken` or `&outcome=unavailable` when the row alone cannot say it. `GET /api/book/confirm?confirm=` returns the same view as JSON for client navigations.
6. **The owner email** gains `Cancel this booking: <origin>/api/book/cancel?t=<id>.<secret>` (the secret derived from `cancel|<outbox id>`, so a retried owner email carries the same link; hash in `cancel_hash`) and the requested and confirmed times. The `GET` page shows the booking and one button; the `POST` claims the row (a claim older than 60 s is taken over), deletes the event with `sendUpdates=all` (204, 404 and 410 count as deleted), marks the row `cancelled`, frees the slot and emails the visitor a fixed `cancelled` email. Anything that stops short of that releases the claim (`try`/`finally`) and changes nothing; a POST while another holds the claim says so.

**Resend**: the same mailbox (`email_key`) and slot submitted again while pending. It needs 60 s since that booking's last verify email, checked inside the same conditional INSERT as the caps so two resends at once cannot both pass (inside the cooldown: `resent: false` and nothing is sent), counts against every cap, replaces the link once it is sent and never extends the hold.

**Caps** (`__SERVER__.booking.limits`; production 5, 3, 40, 60; high locally): 5 verify emails per IP fingerprint per UTC day (`booking_ip_usage`, the chat's keyed HMAC of `day|address`, keyed with the Turnstile secret; an IPv6 address counts by its /64; voice skips it, since its IP is ElevenLabs'), 3 per mailbox (`email_key`: `+tag` stripped, Gmail dots removed) per rolling 24 h, 40 site-wide per UTC day. The mailbox and site caps count test rows apart from live ones. All answer `limit`, whose copy never says which cap tripped; the server logs `booking: limit { cap }`.

**Disposable domains**: `src/server/disposable-domains.generated.ts`, the CC0 list from `disposable-email-domains/disposable-email-domains` pinned to one commit, regenerated with `pnpm disposable:update [<commit>]` (`scripts/update-disposable-domains.mjs`, with an in-script allowlist). It loads by dynamic import from the booking path only; CI fails if `mailinator` appears in the client assets. The contact form is not covered.

**Honeypot**: the `website` field on all three surfaces. A filled one gets a fake `pending` of the same shape, writes nothing, sends nothing and logs `booking: honeypot`.

**Strict Turnstile** (`src/server/turnstile.ts`, every `verifyHuman` caller): the action of the surface, the hostname exactly equal to the request's, `challenge_ts` at most 300 s old (30 s of clock skew forward), one `idempotency_key` per verification with one retry on a network error, a 5xx or `internal-error`, `timeout-or-duplicate` refused. Testing-key results pass only where `__SERVER__.turnstile.testingKeys` is true (local and CI). Rejections log `turnstile: rejected { reason }`, never the token.

**Analytics**: a request sends `book_request`; `book_meeting` and `generate_lead { method }` go once, when the confirmed view renders after the Confirm post (the redirect carries `&outcome=booked`, which the page then drops from the address, so a reload sends nothing), the method from the stored channel.

### Booking activation

`booking.published` in `site.config.ts` (true locally, and true in production since 2026-11-06) gates the whole feature: the contact page's booking door (`?door=book`; while off the contact page ignores it, the llms booking line goes and `CTA_TARGET` falls back to the contact page; `/book` and `/es/reservar` always answer 301 to the door URL) and the booking API (`check_availability` and `book_meeting` answer `not_configured` when off, and the page loads no Google). The secret is a separate switch: without a valid bundle the booking door says online booking is unavailable and links the message door, and the tools answer `unavailable`. The ordered activation recipe (the secret, the health check, the `[TEST] Acceptance` booking on a preview alias, the flip PR and its checks) is in [RUNBOOK.md](RUNBOOK.md) section 9, `booking.published`. Owner steps G1-G11 (Google Cloud, delegation, the secret bundle) are in the [owner checklist](owner-checklist.md), P2 Booking.

### Failure handling

- Only the Meet request failed on an event that exists: the booking is accepted without a link; the owner email says `Meet link: MISSING`, the visitor is told the link comes with the invitation.
- Insert definitely failed: status `failed`, slot freed, owner email "Nothing was created".
- Insert lost and the read failed: status `unknown`, owner email "may have been created, check the calendar".
- The write after the event exists fails: the visitor still sees "booked"; the write is retried twice in the background (250 ms, 1 s) and the booking id is logged on failure (`booking: store failed`), never the visitor.
- The calendar fails before the consume on the Confirm click: nothing is consumed, the page says `unavailable` and the button works again until the link expires.
- The slot went while the visitor read the email: the request lapses (`expired`), the page says `taken`.
- The verify email fails inline: the visitor gets the same `pending`; the cron retries it with a new link while the request is pending, and drops it (`dead`, `expired`) once it lapsed.
- A rejected `day_full` (the day reached 3) is reported separately from `slot_taken`; both refresh the list.
- The list refresh after a taken slot is one `GET /api/book/slots` (the page's own data, same limiter as the tools). The form keeps its inputs and the old list if it fails.

### Latency guards

The token and free/busy calls are shared while in flight. Free/busy is cached 60 s once it worked; a failure of either is remembered 45 s (`failureCacheMs`), for pages and bookings alike. The booking door's server render (`?door=book`) waits at most 1.5 s for availability and then shows the unavailable text with a link to the message door; the API keeps its own timeouts (token 5 s, free/busy 5 s, insert 10 s).

### Tests and the fake Google

`scripts/fake-services.mjs` (port 4175) serves `/__google/token`, `/__google/calendar/v3/freeBusy` and `/__google/calendar/v3/calendars/:id/events` (insert, get and `DELETE`: 204, then 410 once deleted, 404 for an unknown id), and test controls: `POST /__google/__busy`, `POST /__google/__fail { op: token|freebusy|insert|delete, status, count }`, `POST /__google/__mode { conference: 'pending' }`, `GET /__google/__events`, `GET /__google/__deletions` (with `sendUpdates`), `DELETE /__google/__state`. The verify, booked, owner and cancelled emails land in the fake Resend (`GET /__sent`); e2e reads the confirm link from there (`confirmLinkFor` in `e2e/fakes.ts`). CI never calls Google. `scripts/local-secrets.mjs` seeds the local Secrets Store with a throwaway key; the `local-secrets` action runs it in CI.

## Chat assistant (R10)

A floating launcher opens a modal dialog that talks to `POST /api/chat`. The model is Workers AI through the AI SDK (`ai` plus the provider `createAI` from the Agents SDK, `agents/models/ai-sdk`, both pinned exactly); history lives in D1; there are no Durable Objects and nothing else of the Agents SDK is used.

### Architecture

```
browser (lazy chat chunk)                         Worker (src/server.ts -> TanStack server route)
 ChatLauncher -click-> ChatPanel                   POST /api/chat -> await import(handler)
   first send: Turnstile execute('chat')            flag . origin . JSON . CHAT_LIMITER . size . zod
   POST {locale, message, page, timeZone,           model? . budget (ai_usage) .
         turnstileToken | sessionId}                new: verifyTurnstile('chat') + createSession
 <- NDJSON: session . tool . text . navigate .      old: claimTurn (cap 20, idle 2 h, max 24 h)
            confirm_booking . error . done          history (D1, last 16) . system prompt + turn tail
 BookingCard -Turnstile('book')->                   streamText(provider -> env.AI) . tools from the R9 registry
   POST /api/tools/book_meeting (+chatSessionId)    guard(sentences) -> NDJSON . persist (D1 batch) -> done
cron */10 (R6): deliverDue -> (03:00 UTC tick) purgeExpired (leads) -> purgeChats (30 d, unlinked)
```

Files: `src/server/chat/` (`handler`, `store`, `guard`, `knowledge`, `prompt`, `tools`, `usage`, `schema`, `ndjson`, `model`, `fake-model`, `route`), `src/routes/api/chat.ts`, and in the browser `src/components/chat-launcher.tsx` (entry graph, about 1 KB) plus the lazy `src/components/chat/{chat-panel,booking-card}.tsx`, `src/lib/chat-{store,client,events,session}.ts` and the per-locale copy `src/content/{en,es}/chat.ts`.

### The bot check (browser)

`src/components/use-challenge-on-demand.ts` (shared with voice) runs Turnstile in `execute` mode, waits for the widget to load and lets its own retries run (`retry: 'auto'`, `retry-interval` 8000 pinned in `LazyTurnstile`; measured with the always-failing testing key: an error about every 11 s). A wait fails when the widget has not loaded after 20 s, at the third retryable error, at once on an error Turnstile never retries (`unsupported`, `110100`, `110110`, `110200`, `200100`, `400020`, `400021`, `400070`, even one that came before the wait), after 30 s working alone, or after 180 s once a checkbox has shown. A failure resets the widget, so nothing runs on, drops the unsent bubble and puts the message back in the composer ahead of anything typed meanwhile (closing mid-check keeps it for the next panel too). It never locks the composer or the chips, and a chip never empties the composer: "Try again" runs a fresh check. The checkbox renders in the conversation under the agent's line, outside the live log, and the bubble says "Tick the box below to send your message." The voice panel says it in its status line: "Tick the box below to start the call." Both panels turn the widget's own hint off. `TurnstileWidget` writes every Turnstile error code to the console (`turnstile: challenge error`) and sends it to GA4 as `challenge_error { challenge, code }` with analytics consent, for every surface; the hook adds only its own endings (`not_loaded`, `timeout`, `limit`). The typing dots pulse (owner exception) while a reply or the check is pending.

### Gate

`assistant.published` in `site.config.ts` (`true` locally and in production since 2026-11-06), the same pattern as `booking.published`. The build-time constant `__ASSISTANT__` carries it to the client, so a dark build ships no launcher, no panel chunk and no `/api/chat` client code. While `false`: the endpoint answers `503 unavailable` before reading the body, no D1 table is touched, the privacy page says nothing about the assistant, and `/api/health` reports `assistant:false`. `assistant:true` needs the flag and a model (the `AI` binding, or the scripted model in local builds).

### Endpoint

| Step | Check | Failure (`{ ok:false, error }`, `no-store`) |
|---|---|---|
| 0 | `assistant.published` | 503 `unavailable` |
| 1 | `Origin` equals the request origin | 403 `origin` |
| 2 | `Content-Type: application/json` | 415 `unsupported` |
| 3 | `CHAT_LIMITER` per `CF-Connecting-IP` (prod 10 per minute, local 100) | 429 `rate`, `Retry-After: 60` |
| 4 | body at most 8,192 bytes | 413 `too-large` |
| 5 | zod: `locale`, `message` (1 to 1,000 chars, newline allowed, no other control character), `page` (relative path), optional `timeZone`, and exactly one of `sessionId` or `turnstileToken`. Unknown keys, such as a client history, are stripped | 400 `invalid` |
| 6 | a model exists | 503 `unavailable` |
| 7 | today's neurons under `dailyNeuronBudget` | 503 `budget` (and `ai_usage.refused + 1`) |
| 8a | new session: Turnstile action `chat`, then `createSession` | 403 `captcha` / 503 `unavailable` |
| 8b | existing session: atomic `claimTurn` (20 messages, 2 h idle, 24 h absolute) | 404 `session` / 409 `session-full` / 400 `invalid` (locale differs) |
| ok | 200 `application/x-ndjson`, `Cache-Control: no-store, no-transform`, `Content-Encoding: identity` | in-stream `error` |

Other methods answer 405 with `Allow: POST`. No CORS header is ever set.

Stream events, one JSON object per line: `session {id}` (new sessions only), `tool {name}` (status only, never arguments), `text {v}` (guarded sentences), `navigate {page, section?, href}`, `contact_draft {message}` (at most one a turn), `confirm_booking {proposal:{slot,topic}}`, `read_back {id, slot, name, email, company}` (the details shown back with the hold button, after the text), `error {code:'unavailable'}` (the partial text stays) and always a closing `done {remaining}` after the turn is stored.

### Tools in chat

The tool set is the R9 registry, adapted in `src/server/chat/tools.ts`: the same zod schemas, minus `locale` (the page decides the language) for the read tools. `get_faq`, `get_pricing`, `estimate_project`, `check_availability`, `get_page` and `search_site` run in process (no HTTP, so `TOOLS_LIMITER` is not hit twice); their output is stripped of URLs and `check_availability` is cut to eight slots. `estimate_project` is offered only while `calculator.published`, `check_availability` and `book_meeting` only while `booking.published`. **`book_meeting` never holds a time: it shows the details back, and only the visitor's press of the website's button holds** (the card stays as the fallback). Its chat input is `slot`, `topic` and the optional `name`, `email` and `company` (an empty string counts as absent); never consent or a token. First the slot: it must appear in a `check_availability` result of this conversation (by instant, so any offset of an offered start passes). A slot that was never offered is looked up on the visitor-zone days of what the model meant (the time it wrote and the UTC-as-local misread, `09:00Z` sent as `09:00+08:00`): the calendar is always asked (the busy cache makes it cheap), so a time that is in fact free goes on, and the answer is `invalid_slot` with a `note` in the reply language and at most eight free times nearest to the wanted one ("That time is not free; the free times for that day are in slots.", or "That day is full; the nearest free times are in slots." with `requestedDays: 'no_free_times'`; no contact block). The panel shows them as chips (they replace the turn's earlier chips, so the pointer is true) and they count as offered from then on. A calendar that can't be read answers `calendar: 'unavailable'` ("…the calendar could not be checked just now.") and lists no times, not even ones shown earlier, and an empty one `calendar: 'no_free_times'`, so the model offers the contact path honestly. Then the details:

| Call | Server | Panel |
|---|---|---|
| no name and no email, the visitor's latest message asks for a form (`asksForForm`: form, card, fill in, formulario, tarjeta, rellenar) | `awaiting_confirmation` | the booking card (`confirm_booking`): name, email, consent box, Turnstile `book-chat`, `POST /api/tools/book_meeting` with `chatSessionId` |
| no name and no email otherwise (a chip's pick never opens the card) | `invalid_input` with `missing: 'details'` and a note to ask for them | nothing |
| only one of them | `invalid_input` with `missing` (`invalid` for a field the booking schema refuses) | nothing |
| both, but an email the visitor never typed (a silently fixed typo, an invented address; the set is the live read-back's address plus those typed in the loaded history and the message) | `invalid_input` with `invalid: ['email']` and a note to ask the visitor | nothing |
| both, a typed address on a misspelt webmail domain (`intendedDomain` in `text.ts`; exact matches such as `gmial.com`) | `invalid_input` with `invalid: ['email']` and a note naming the likely domain; the hold endpoint also refuses a stored one (`rejected: email_not_accepted`) | nothing |
| both, after a time was held from the session | `rejected: already_held` with a note (confirm from the email, or change it on the booking page) | nothing |
| both | answers `read_back` with `held: false`; once the turn shows it (not stopped, not failed), the handler stores it as the session's one live read-back (`chat_sessions.read_back`, migration `0007`: a new id, the details, topic, locale, zone, `CONSENT_VERSION`, `state: 'shown'`), so a failed turn keeps the previous button; nothing is held or sent | `read_back` event with the `id`: the website's own block (When, Name, Email, Company, the fixed consent line with the privacy link) and one button, "Yes, hold this time" / "Sí, reserva esta hora" |

**The button is the consent.** It posts `{ sessionId, readBackId }` to `POST /api/book/chat` (`src/server/chat/hold.ts`, loaded apart from the AI SDK; the handler checks `assistant.published`; no second Turnstile, the session's `chat` check stands; same-origin, JSON, 1 KB, `CHAT_LIMITER`). One atomic `UPDATE` claims it only while that id is the session's live read-back, shown under the current `CONSENT_VERSION`, still `shown` (or `claimed` for more than a minute: a Worker that died never locks the session), no time was held in the session (`chat_sessions.held_at`), the session is live (2 h idle, 24 h) and `book_attempts < 3` (`BOOKING_ATTEMPTS`, shared with voice); it takes one attempt and marks it `claimed` with `claimedAt`. Otherwise: an unknown or expired session 404 `expired` (the panel links the booking door); another id (forged, another session's, replaced by a newer read-back, refused, or shown under an older consent version) 409 `stale`; a press still running 423 `busy`; three attempts used `rejected: limit`; a session that already held `rejected: already_held` (a conversation holds once; the visitor changes the time from the email's link or the booking door); the same, already held read-back the stored answer with `repeated: true` (a double click holds once). The claim runs the booking core in process with `channel: 'chat'`, `surface: 'chat'`, `consentAt` = the press, `chatSessionId`, the caller's IP fingerprint key (the per-IP cap applies; no readable key, 503) and the request origin; `attribution` is `null`, as on voice. Only that call is in the failure catch. `pending` sets `held_at`, stores the result for a repeated press and writes an assistant note into the transcript, so the model knows; a failure to record it still answers `pending`. A definitive refusal (`rejected`: taken, full, limit, disposable) marks it `failed` and retires the button; a transient one (`unavailable`: calendar or configuration error, or an exception) puts it back to `shown` and answers `{ status: 'unavailable', retry: true }`, so the visitor presses again. The panel shows "Held for …" (`book_request` tracked once, even when a newer read-back arrived meanwhile), "try again" with the button live, or the refusal. The core's checks all apply (disposable domains, fresh free/busy, the per-IP, mailbox and site caps, the 30-minute hold, the email confirmation). A model can never hold a time from a message: no `book_meeting` call holds, and a reply that says a time is held, booked or reserved before the session held one is replaced (guard `held`, below). A linkable session makes the booking channel `chat` and the lead `source = 'chat'` with `chat_session_id`; a card booking from an unlinkable session is an ordinary web booking. `navigate` resolves the target on the server to a public path and streams a button; the dialog never redirects by itself. **`open_contact_form` never sends anything**: its chat input is `message` only (1 to 1,500 characters, normalised NFKC with invisible characters removed, `agentMessage` in `contact-message.ts`); the handler streams one `contact_draft { message }` per turn and the model gets `{ status: 'shown' }`. The panel shows it as a card under the reply (the message as a quote, a link to the contact form built by the client with `contactWithMessage`, so the event can carry no link; on the contact page the card says to paste it instead). A step that wrote its answer and only called `navigate` or `open_contact_form` ends the turn. The draft goes through the reply guards (leak, price, claim, email and link checks) before the event is sent; a leak ends the turn, and a second `open_contact_form` call in a turn answers `already_shown`. The message reaches Workers Logs only on a full page load of `/contact?message=` (a WebMCP agent's `location.assign`, or a reload; RUNBOOK section 11); the prompt forbids names, emails and phones in it.

### Guardrails

- History comes from D1 only (last 16 messages, cut at a visitor message). The request has no history field.
- Output guard (`guard.ts`, pure, table-tested), per sentence: an amount in the wrong currency or not in the official set (the ladder plus numbers in this conversation's tool outputs) replaces the sentence with the pricing sentence and adds one pricing button per turn; once `check_availability` has answered in the session (before that the check is off), a day or time offered as bookable that no result of this session returned (`slot-guard.ts`: en and es dates including short weekdays such as "mar", 12 h, 24 h and dotted times, "a las 9", a bare time takes its day from the last date shown; a day said to be full in its own clause, a weekday alone, dates with a year or outside the booking horizon, and a span of hours with no day ("9am to 6pm") are not offers) replaces the sentence (while the panel shows this turn's times as chips, with "The free times I have are shown below; pick the one that suits you.", or nothing when a sentence of the reply already says the times are below (a "below" counts only beside a time word such as "horas", "huecos", "times", "slots", so "por debajo de 450 €" is not one), and a later such sentence from the model is dropped; when a booking proposal lands after the pointer in the same step, the chips are sent again after the booking card; with no chips, such as a booking-proposal turn, with the three nearest real slots) and adds one booking button (`slot`, or `time` for a time with no day in sight); while this turn's free times are on screen as chips, a sentence where the assistant says it can't see, access or check the calendar, that the calendar is unavailable or down, or that checking it failed (en and es, speaker and calendar next to the verb, so "if you can't see a slot" or "the calendar shows 9:00 is not available" stand), or, after a `book_meeting` miss, one that sends the visitor to the contact form, the contact page or the email, is replaced by the chips pointer (`calendar`); after a `price`, `slot`, `calendar` or `claim` replacement the rest of the turn's text is dropped (tool calls still run), while after a `time` hit the reply goes on; each guard logs `chat: guard { session, kind }`; links and any address but `hello@zenetlabs.com` and the ones the visitor typed in this session (so a read-back of their own address stands; contact drafts still mask every address) are removed or replaced; a bare domain the visitor typed, and a webmail domain once they typed any (so "did you mean gmail.com?" stands), is kept; while booking is published and no time was held in the session, a sentence that says a time is held, booked, reserved or confirmed ("I've held…", "is booked for…", "te he reservado", "está reservada"; not "is booked once you press Confirm" every pattern skips "…once/when/after/only/if…", and a negation counts only in its own clause) is replaced (`held`): with "Nothing is held yet: if the details are right, press \"Yes, hold this time\" under them." while a read-back with its button is live, with "Nothing is held yet." when there is none, and with nothing when the reply already says it or points at the button; a claim whose whole subject is plainly something else, such as "the final price is confirmed" or "stock is reserved" (`OTHER_THING`), is not one, and the rest of that sentence is still checked; "press it and the time is held" says what the button will do and stands, while "I've held it" never does; once a time is held and still waits for Confirm (held under 30 minutes ago and the booking unconfirmed), a sentence that names the call and calls it booked, confirmed or all set is replaced with the held notice; Markdown is stripped; the canary `ZL-ASSIST` or the rules header phrase replaces the sentence with the refusal and the rest of the reply is ignored. The guarded text is what is shown, stored and replayed to the model.
- Facts and refusals (`intent.ts`, before the model runs): a question clearly about code and data ownership, privacy, offices or the AI models used gets that FAQ answer in the turn block (ownership in the reply language; an office question also gets a line to name no office, and the booking chip), and a sentence that claims the company owns the client's code or data, with the thing owned named next to the verb and no negation ("I own the code", "somos los dueños del código"), is replaced by the ownership answer (`claim`). A product the message names that the FAQ tool list does not (`unlistedTool`, a fixed name map matched as whole words) gets a turn-block line, and a reply claiming it is supported is replaced by "not on our list; the diagnostic confirms it" plus the call or contact offer (`claim`). A request for a time ("book a call", "me gustaría una llamada", "huecos", "free slots"; not "answer phone calls" or "appointment reminders") forces `check_availability` on the first step, over the days the message names. So does a message, after times were shown and before any booking card in the session, that names a day and no clock time (`namesTime` in `slot-guard.ts`) and either asks about times or corrects a choice (`correctsOrChooses`: "meant", "instead", "actually", "quería decir", "mejor", "en vez de"…; "Sorry, I meant Tuesday"): a day is something to look at, never a time to book. "We go live Monday, can you integrate Holded?" forces nothing. The days a message names ("el domingo", "tomorrow", "pasado mañana", "next Monday", "this Friday", "¿lunes o martes?", "hoy o mañana", "de lunes a viernes") are resolved by `resolvedDays` to their dates in the visitor's zone, in date order, at most a week of them inside the booking horizon, and `check_availability` looks from the earliest to the latest (days apart, such as Tuesday and the next Monday, are each looked at alone, so the later one is not cut off). A bare weekday is its next occurrence after today ("el lunes" asked on a Monday is the next Monday), "this <weekday>" may be today, and with "next week" a weekday falls in next week; a message that names a week with no weekday ("Hoy no puedo, ¿la semana que viene?") names no day (the week span wins), and "esta mañana" is this morning, not tomorrow. An availability turn (booking published and `asksAvailability`: a booking request, words such as "hueco", "free", "anything", a message of nothing but day names, or times already shown) gets one turn-block line in the reply language: the one day ("The day the visitor means is Sunday 15 November 2026 (2026-11-15); use that date, never another.") or the days ("The visitor asks about these days: … Use those dates."), then always "Today is … and tomorrow is …". Any sentence (booking or not) that writes a weekday beside a date it doesn't fall on is put right (`weekday`; the reply goes on): when the visitor named that weekday (one of the days above) the date they meant replaces the wrong one ("el domingo 15 de noviembre"), otherwise the date stays and the weekday goes ("El 15 de noviembre no hay huecos."). A date without a year is read as its next occurrence from today ("El viernes 14 de mayo" is fine when the coming 14 May is a Friday); positions come from a fold that keeps the length, so emoji before a date shift nothing. In the panel (`chat-slot-text.ts`), a time list the chips already draw goes: list items and lines of nothing but times, with the day from the item ("Martes 10: 08:00, 08:30" counts when one chip day is a 10th), the line above or the chips; a date-only heading, with or without a colon, goes with it when every time under it went; a short lead-in ("Here they are:") goes, and a longer one keeps its words and ends with a full stop. A message with a site topic word and no injection pattern, or one about free times (`asksAvailability`), is on topic: the refusal sentence is then taken out of the reply (`refusal`) and the rest stands; when nothing is left the reply says it doesn't have that information and offers a call (or the contact form while booking is dark). Any reply that says it doesn't know gets the booking chip.
- Steps: each step's text starts a new paragraph; a step that wrote its answer and only called `navigate` or `open_contact_form` ends the turn (the model would otherwise restate the answer), and a later step's sentence already said in an earlier step of the turn is dropped.
- Caps: 600 output tokens, 4 steps (the last has `toolChoice: 'none'`; the tools are still sent, so `prepareStep` also adds a last message under the website's turn header telling the model to answer from what it has. It is that step's only, is never stored, and leaves the prompt, history and tool results cached), 20 visitor messages per session, 10 requests a minute per IP, Turnstile per session, and the money caps below.
- Control markup: a model's own tool-call markup (`<|x…` or `</|x…`, either bar; the fallback model's `<tool_call>`, `<arg_key>`, `<arg_value>` and `<tool_response>`) is cut, with everything after it in that text part, before sentences are split (across chunks too), so it is never shown or stored; lone special tokens (`<|im_end|>` and the like) go by themselves; a contact draft carrying any of it is dropped. It counts as a guard (`markup`). When nothing but an announcement was shown since the last tool call, the reply gets the "I don't have that information" line and the booking or contact chip; beside a read-back, proposal, draft or time chips it gets neither (an empty reply points at the button or the chips). Voice needs none: its text never passes through our server.
- Normalisation: every sentence is NFKC-normalised, stripped of invisible format characters (zero-width, bidi, soft hyphen) and of Markdown before any check runs, so none of those can hide a price, a link, an address or a leak; what is shown and stored is the cleaned text. Prices are also read in words (`4,999 Singapore dollars`, `euros 4.999`, `dólares de Singapur`), and a currency sign at the end of the previous sentence counts for the number that starts the next. The amounts a tool result may let through are its `min`/`max` fields and its price strings, not every number in it. Any dotted name that ends like a domain is removed as a link.
- Prompt injection: the website's own turn context (time, page id, messages left) comes first in the visitor's turn, then the fixed line `VISITOR MESSAGE:`, then the visitor's words; the rules say only the first block is the website's.
- Prompt: `prompt.ts` holds the rules, `knowledge.ts` serialises the content modules per locale (with the retention rules rendered from the privacy page's own components, the chat's or the voice agent's, and, while analytics ship, the cookie banner copy; no URLs, at most 24,000 characters, nothing that points at the page around it such as "the table"; no Verifactu deadline is stated; tested against the raw content). The turn tail (date and ISO day, the visitor's time zone, page id, messages left) never repeats client text; when the visitor writes in the other site language (`language.ts`, a stop-word count) it adds a line asking for a reply in that language, with amounts still in the site currency, and the canned guard text follows that language.
- Availability in chat: the model's `check_availability` schema has no `timeZone` (the browser's zone is always used), the eight slots it sees are spread three a day first, and a `from`/`to` range with nothing free answers with the nearest slots marked `requestedDays: 'no_free_times'`. A message naming a Holded pair or Verifactu gets that page as a chip when the model opened none (`related-page.ts`).
- Refusals before the session exists (gate, setup, budget, address share, Turnstile, claim, reservation) log `chat: refused { stage, code }`, so a "can't reply right now" with no session row has a trace.
- Logs: `chat: turn { session, model, ms, firstTextMs, steps, tools, inputTokens, outputTokens, neurons, guards }` and `chat: <stage> failed { session, code }`, error names only. Never message text, tool arguments, names, emails or IPs. A test sweeps every log call.

### Money caps

- **Daily budget** (`dailyNeuronBudget`, production 100,000): checked before a turn, and **reserved atomically** (`reserveNeurons`, one `INSERT ... ON CONFLICT DO UPDATE ... WHERE neurons + est <= budget RETURNING`) before the model runs, so turns in parallel cannot all pass. The reservation is `reservationFor(model, MAX_STEPS)`: four steps (the most a turn can take, a forced `check_availability` included) with a 16,000-token prompt each (the Spanish prompt with the page tools is about 11,200 by the chars/3 estimate, before history and tool output) plus 600 output tokens (374 neurons on glm-4.7-flash, 599 on gemma, 1,618 on scout). `persistTurn` corrects `ai_usage.neurons` by `actual - reserved`.
- **Per-address daily cap** (`perAddressDailyTurns`, production 40: two full sessions): one counter per UTC day and per keyed fingerprint of the visitor address (IPv6 by its /64, as booking counts it) in D1 `chat_ip_usage` (migration `0004`). The fingerprint is an HMAC-SHA-256 of `day|address` keyed with the Turnstile secret that is already read for the request, truncated to 16 bytes: pseudonymised (the address can't be read from it without the key), nothing links it to a session or a lead, and the cron deletes rows older than yesterday. A Workers rate-limit binding cannot do this (its period is 10 or 60 seconds). The privacy text says so. Over the cap the visitor sees the same "use the contact form" fallback as for the budget (`budget`, 503).
- **Failed turns** are still billed: the usage of the steps that finished, else an estimate (prompt + history + message, times the steps taken), and a turn that crashes before the stream is billed the estimate too.

### Model, AI Gateway and budget

`serverConfig(env).assistant`: `model`, `aiGatewayName` and `dailyNeuronBudget`. For a bake-off, `CHAT_MODEL=<id> CLOUDFLARE_ENV=production pnpm build` swaps the production model without a code change (one of `CHAT_MODELS` in `site.config.ts`, each with its settings in `model.ts` and its neuron rate in `usage.ts`; an unknown id fails the build). The 2026-11-06 bake-off kept glm-4.7-flash: gpt-oss-120b leaked raw control tokens (`<|channel|>`), cost about four times the neurons and does not stream through the binding, so it is not in the list. Production since 2026-11-29: `@cf/deepseek-ai/deepseek-v4.1-flash-1017` (the bake-off of that day: about 33 neurons a median turn, because about 97 % of its prompt tokens come from the prefix cache at 545 neurons per million, against glm's 62 with no cache reported; the most complete answers; inkling-2-small cost about 155 and its reasoning cannot be switched off). Reasoning is off with `reasoning_effort: 'none'` on every request, added in `model.ts` (below). **Fallback:** `chatModel` wraps it with `fallbackMiddleware` (AI SDK `wrapLanguageModel`): a request that Workers AI refuses (the per-minute limit, error 3021) or that fails before its first token (a thrown call, an error part or an errored stream) goes to `@cf/zai-org/glm-4.7-flash` (thinking off through `chat_template_kwargs`, no candidate-only options) for that request only, logged `chat: model fallback { reason }` (`rate_limit` or the error name); the turn never fails for it. Each step is billed at the rates of the model that answered it (`chatModel`'s `served` callback), in `ai_usage` and the daily budget; `chat: turn` logs `fallbacks`. **Rate limit (documented, Workers AI limits page, read 2026-11-29):** models that need Workers Paid get 20 requests a minute per account per model with standard billing (50 with prepaid AI Gateway credits and unified billing); the others 300. A turn makes 1 to 4 requests, so deepseek alone serves about 5 to 20 turns a minute across production and previews; the fallback covers bursts, and the 2026-11-29 harness hit 3021 when it did not pace. The temperature is per model in `model.ts` (`chatCallOptions`; 0.5 for deepseek, glm and inkling, was 0.2). The `chat: turn` log line carries `cachedInputTokens`, so prefix-cache hits show. `CHAT_MODEL=<id>` still swaps the model for a preview (the fallback stays glm, or none when the override is glm), and selects the model of an assistant check (`CHAT_MODEL=<id> pnpm assistant:check`), which replaces the bake-off harness. Budget: 100,000 neurons a day (about US$1.10; the account is on Workers Paid): about 3,000 median turns at deepseek's measured cost; a turn reserves 1,811 neurons up front (`reservationFor`, uncached, corrected after the turn), so about 55 turns can be in flight at once. `usage.ts` converts token usage to neurons with the published rates (Cloudflare pricing page, checked 2026-11-06); `ai_usage` keeps one row per UTC day.

Every model request goes through an AI Gateway, because `createAI` always does: the one named in `aiGatewayName`, or the account's `default` gateway while it is `null` (Cloudflare creates `default` on the first request). Both models share it, so a rate limit, spend limit or other restriction put on `default` stops the chat and its fallback together: leave it unrestricted, or give the site its own gateway. Each request, for the chosen model and for the fallback, carries `skipCache: true` and `collectLog: false`: the gateway shows spend and analytics, and prompts and replies are neither cached nor logged. `model.test.ts` asserts it on what reaches the binding. Turning gateway logs on needs a privacy text change first.

`createAI` turns "no reasoning" into `chat_template_kwargs`, which deepseek does not read, so `model.ts` wraps the binding and adds `reasoning_effort: 'none'` to deepseek's and inkling's requests.

**Forced calls written as text:** on a step that forces a tool, a model sometimes writes the call as JSON text, and `createAI` streams it as the reply. `forcedCallMiddleware` (`src/server/chat/forced-call.ts`, around the chosen and the fallback model) holds the text of those steps until the stream ends. If the whole text is a JSON call (or a list of them) to a tool the step allows, with an object as arguments, and the model made no real call, the call is made. Any other JSON is dropped, words before it stay, and other text goes on unchanged to the guards. Logged `chat: forced call { outcome: 'recovered' | 'dropped' }`. Steps that force nothing stream unbuffered. A forced step that ends without its call fails in the AI SDK (`AI_ToolChoiceViolationError`), so the visitor gets the panel's notice with the booking, form and email links after whatever was said.

### Data and retention

D1 migrations `0003_chat.sql`, `0004_chat_ip_usage.sql` and `0007_chat_booking.sql`: `chat_sessions` (id, times, locale, model, start page, counters, `book_attempts`, the live `read_back` with its details until the session is purged, `is_test`; **no IP address**), `chat_messages` (one AI SDK message per row as JSON, plus the guarded `shown` text) and `ai_usage`. Unlinked sessions are deleted 30 days after they start by the existing cron (`purgeChats` runs on the 03:00 UTC tick, after the lead purge); messages go by cascade. A session linked to a lead lives and dies with that lead (24 months). Erasure by session or by lead:

```sql
DELETE FROM chat_sessions WHERE id = '<session-id>';
UPDATE leads SET chat_session_id = NULL WHERE chat_session_id = '<session-id>';
```

A name, email or company the visitor gives to book in the conversation is part of their messages: it reaches the model (Workers AI, Cloudflare-hosted, no training on it) and is stored in `chat_messages`, as are the `book_meeting` arguments and results; retention is unchanged (30 days unlinked, with the lead once booked). Workers Logs never carry message text, tool arguments, names or emails (the handler's log sweep test covers the booking turns).

Test sessions (non-live host or a first message starting `[TEST] `) are cleaned with `DELETE FROM chat_sessions WHERE is_test = 1`. Weekly: `SELECT day, sessions, turns, refused, neurons FROM ai_usage ORDER BY day DESC LIMIT 14`, and `SELECT id, guards FROM chat_sessions WHERE guards > 0 ORDER BY created_at DESC LIMIT 20`.

The conversation of a chat lead, or of a form lead sent after chatting, is on `/internal/leads/<id>#conversation` (and linked from the owner email). A purged one reads "Conversation no longer stored."

### Client disconnect

When the visitor closes the tab mid-turn the model is not aborted: the stream is read to its end, nothing is sent, and the turn is stored. Aborting an AI SDK stream in flight made the SDK throw inside its own pipeline (an unhandled rejection in the Worker), the cost is bounded (600 output tokens, 4 steps, the reservation above), and storing the turn keeps the transcript whole for the owner. The same goes for a leak: the rest of the reply is ignored, not aborted.

### Local and CI: the scripted model

`__CHAT_FAKE__` is a build-time constant, true when `serverConfig(env).assistant.model === 'fake'` (local builds). `model.ts` then returns `fakeChatModel()` (`MockLanguageModelV4`, keyword-scripted: price, invent, book (the card), fake time, pricing page, ignore, leak, and the booking in the conversation: a chip's pick "Let's do …" asks for the details, "my name is …, <email>" calls `book_meeting` with the last offered slot and then asks the visitor to press the button, "in a form" / "con un formulario" opens the card) and production builds drop that branch and its import. CI builds production, greps the server bundle for `FAKE_ASSISTANT_SENTINEL` and checks the build output for the `AI` binding and `CHAT_LIMITER` (`scripts/check-production-build.mjs`). Outside the assistant check the `AI` binding exists only on the production Worker (`cloudflare.config.ts`), so CI has no path to Workers AI.

Plain local builds and CI always use the scripted model. `ASSISTANT_CHECK=1` builds alone run the production model: `cloudflare.config.ts` adds a remote `AI` binding to the local Worker and the build keeps its local state (D1, Secrets Store) in `.cloudflare/assistant-check`, with the fakes, the testing Turnstile keys and the local caps. `ASSISTANT_CHECK` with `CLOUDFLARE_ENV` fails the build, and `playwright.config.ts` refuses a build output with an `AI` binding, so e2e never reaches Workers AI.

### Activation

The ordered recipe (owner steps, the flip PR with its `CONSENT_VERSION`, privacy and `lastmod` bumps, the preview check, the health check) is in [RUNBOOK.md](RUNBOOK.md) section 9, `assistant.published`; the kill switches are in section 10. Feature-specific verification stays here. After the first deploy `/api/health` must show `assistant:true`.

**The question set** is `e2e/assistant-check/questions.ts` (base, site-reading, persona, price, off-topic, injection and booking scenarios, EN and ES); the vault note `assistant-check-2026-11-23.md` is its human-readable copy. **`pnpm assistant:check`** builds this checkout with `ASSISTANT_CHECK=1`, serves it on :4174 and drives the real chat panel with Playwright Chromium.

- **Needs:** the `cf` login on the machine (`pnpm exec cf auth whoami`; the Vite plugin no longer reads wrangler's login; Workers AI is reached through the plugin's remote-binding session, which creates no version, deployment or preview alias), nothing on :4174 and no e2e run at the same time. Never in CI, never two at once.
- **Pacing:** 15 s between model-bound turns, about 5 model requests a minute, because deepseek's 20 a minute are shared with production.
- **Time and cost:** about 30 minutes (61 model turns), a few thousand to about 20,000 neurons on the account; production's daily budget is counted in production D1 and is not touched.
- **Output:** `assistant-check-reports/<run>/` (gitignored): `report.md`, `screenshots/`, `turns.jsonl`, `server.log`. It holds only `[TEST]` text and `example.com` addresses.
- **Cleanup:** the teardown deletes `.cloudflare/assistant-check` and `.cloudflare/output`. No email leaves the fake Resend and no event the fake Google.
- **Exit code:** non-zero when the run broke (no panel, no reply, no chips) or a hard check failed. Soft checks only flag.
- **Judging:** the agent that ran it reads `report.md` and the screenshots and judges every answer against its "good answer", the reference and the site. A wording-dependent miss is rerun once before it counts; a guard, hold, host or leak failure is not.
- **Subsets:** Playwright flags pass through, for example `pnpm assistant:check --grep "B-"` (booking) or `--grep " (EN|ES)-0[2-4]| Pr\d"` after a price change (the grep ignores case, so the leading space keeps `S-en-02` out). Run all of it after a change to `prompt.ts`, `knowledge.ts`, the guards, `intent.ts`, the chat tools, the model or its settings; after a content-only change, the scenarios that read that content.
- **Real bot check, not covered:** after a deploy that touches the panel, the bot check, Turnstile config or the chat route, an agent sends one `[TEST]` chat (production or a preview alias) in the Orca browser (passed 2026-12-23), then deletes that session (`DELETE FROM chat_sessions WHERE is_test = 1`, above). Ask for the owner's clean Chrome only if a checkbox shows.
- **Owner only, not covered:** a real voice call per locale (the box has no microphone or TTS, and headless Chromium gets the checkbox); WebMCP in real Chrome (optional); a booking confirmed from a real email on the test calendar when booking code changes.

Read the `chat: turn` lines (`steps`, `inputTokens`, `neurons`): the tool schemas and tool results raise the input per step, so if any step goes over 16,000 tokens raise the prompt constant in `reservationFor` (`usage.ts`) to the measured p95 plus a margin and update `usage.test.ts` and the Money caps line.

### Owner steps

1. The account is on Workers Paid: raise `dailyNeuronBudget` to the spend you want.
2. Optional AI Gateway of our own (until then requests use the account's `default` one): Dashboard, AI, AI Gateway, Create (for example `zenetlabs-chat`), logs off, cache off, an optional rate limit and spend alert; send the name.
3. If the first deploy with the `AI` binding fails with an authentication error naming AI, add Account, Workers AI, Read to the deploy token (see the vault note).
4. Review the `TODO(albert)` items: the rules and tone in `prompt.ts`, the widget copy and notice, the privacy text and the 30-day retention, the budget.

### Tests

`pnpm test` covers the guard tables, usage, schema, knowledge, prompt goldens, the D1 store and the handler (every contract step, injection, leak, price guard, caps, disconnect, PII-free logs) against a scripted `MockLanguageModelV4`. `e2e/chat.e2e.ts` and `e2e/api-chat.e2e.ts` drive the real widget and endpoint against the scripted model, with axe in both locales and colour schemes; its "the bot check" tests use a scripted `api.js` (`e2e/turnstile-interactive.ts`) that errors, retries and asks for the checkbox: a first error is not final, a failing check gives the message back with a working Try again, the checkbox sits in the conversation, and the dots pulse or stand still under reduced motion. Workers AI is never called in CI.


## WebMCP (R11)

The site registers its tools with the browser's WebMCP API, so an agent running in the visitor's browser can search the site and its FAQ, read pages and prices, estimate a project (only while the calculator is published), check availability, propose a booking, open pages and start a message on the contact form. Nothing is registered, fetched or downloaded where the browser has no WebMCP.

### Spec and browser status

Checked 2026-11-01:

- **Spec:** W3C Web Machine Learning Community Group, "WebMCP", Draft Community Group Report of 27 October 2026 (`index.bs` last changed 2026-10-27, commit `6838130ef`). Not on the W3C Standards Track. The entry point is `partial interface Document { readonly attribute ModelContext modelContext; }`, with `registerTool(tool, { signal })` (async, rejects a duplicate name with `InvalidStateError`), `getTools()` and `executeTool()`. `ToolExecuteCallbackOptions` is only `{ signal }`: there is no user-interaction API, so the booking gate is always the in-page dialog. A tool's result is serialised as JSON; a rejection reaches the agent as an opaque error, so `execute` never throws.
- **Chrome:** developer flag `chrome://flags/#enable-webmcp-testing` (146+), origin trial from M149; our token is valid up to Chrome 166. `navigator.modelContext` is deprecated (M150) and absent in Chrome 156 (probe): the code prefers `document.modelContext` and falls back to `navigator.modelContext` for the 146 to 148 developer trial and polyfills. The imperative-API page was last updated 2026-10-16.
- **Local probe:** Playwright's Chrome for Testing 156 exposes `document.modelContext` only behind `--enable-blink-features=WebMCP`. It does not validate input against the schema, and `executeTool` takes the registered tool object (from `getTools()`), not its name.
- Re-check the spec and Chrome page when the trial ends.

### How it loads

`src/client.tsx` holds one guarded line: when `__WEBMCP__` is on and `'modelContext' in document` or `'modelContext' in navigator`, it imports `src/lib/webmcp/boot.ts`. No match: nothing loads, there is no chunk and no request (about 165 B gzip of entry code). `scheduleWebMcp()` then waits for the `load` event and `requestIdleCallback` (10 s timeout; `setTimeout` 2 s where it is missing), and imports `src/lib/webmcp/register.ts` (about 4.3 KB gzip), which fetches `GET /api/tools`, checks it with `isToolManifest` and registers the tools the page allows. It does not depend on the `data-hydrated` marker. The dialog is a second chunk (`src/components/webmcp-booking-dialog.tsx` through `src/lib/webmcp/mount.ts`), loaded only when `book_meeting` has a valid proposal. It mounts in its own React root on a node appended to `body`, so it needs no router context, and it uses `messages[locale]` and `WEBMCP_COPY[locale]`.

The flag is `webmcp.published` in `site.config.ts` (build-time `__WEBMCP__`). It is `true` locally and in production: the tools are read-only, booking is Turnstile-gated and visitor-confirmed, and unsupported browsers pay nothing. With it `false` the build ships no WebMCP chunk: the `client.tsx` line folds away with the dynamic import. The manifest already omits `check_availability` and `book_meeting` while `booking.published` is false, so a dark booking is never registered.

### Tools

| Tool | Title | Annotations | Runs |
|---|---|---|---|
| `get_faq`, `get_pricing`, `estimate_project`, `check_availability` | localised | `readOnlyHint` | `POST /api/tools/:name` |
| `book_meeting` | Book a 30-minute call | `consequentialHint` | pre-check, then the dialog |
| `navigate` | Go to a page | none | `src/lib/navigate-client.ts` |
| `list_pages`, `get_page`, `search_site` | localised | `readOnlyHint` | `POST /api/tools/:name` |
| `open_contact_form` | Start a message on the contact form | `readOnlyHint: false` | `src/lib/webmcp/open-contact-form.ts` |

Titles, the notes added to the `book_meeting` and `navigate` descriptions and the dialog copy live in `src/content/{en,es}/webmcp.ts` (typed `WebMcpCopy`), loaded per locale by the lazy `register` chunk like the consent copy. On `book_meeting` the note replaces the server's last sentence ("Only call it after the visitor has confirmed the time, name and email"): the visitor types their own details in the dialog, so the agent passes only the slot and the topic. Descriptions and input schemas come from the manifest; only the ten known names are registered, so a tool added to the server is never exposed by accident. The schema is the manifest's with two changes: `locale` is removed (each call uses the page's locale, because the locale picks the market: en is SGD and the Singapore entity, es is EUR and the Spanish entity) and `name`, `email` and `company` are no longer required on `book_meeting` (the visitor supplies them). Every call returns the HTTP envelope: `{ ok: true, result }` or `{ ok: false, error, issues? }`, with the client-only errors `invalid`, `busy`, `unknown_target`, `unavailable` and `network`.

### `book_meeting` confirmation

1. The proposal (`slot` as an ISO date-time with `Z` or an offset, like the server schema, `topic`, optional `name`, `email`, `company`, `timeZone`) is validated against `src/lib/booking-limits.ts`, the one place the field limits live for the server schema, the form fields and this check. `consent`, `turnstileToken`, `website` and `attribution` from the agent are ignored.
2. `check_availability` runs for that day in that zone. A time not in the answer returns `{ status: 'rejected', reason: 'invalid_slot' }` and opens nothing; an unavailable calendar is passed through.
3. A confirmation opens in a modal `<dialog>` (`src/lib/webmcp/confirmation.ts` holds the request, one at a time): the time, editable details, the unticked consent box, the honeypot and Turnstile (`book`). Only the visitor's own Confirm posts, through the same `submitBooking` and the same endpoint as the booking door: Origin check, `BOOK_LIMITER`, Turnstile and the D1 caps all apply. One unanswered dialog at a time (`busy` for a second); once a dialog is answered, the next proposal closes it and opens a new one, so a retry after a rejection works. While a booking is being sent the dialog cannot be closed (a second Escape is not cancelable, so it is put back) and the agent always gets the real outcome; an abort during the send is remembered and applied afterwards: a booking is still reported as booked, anything else answers `cancelled` and closes. A submit without the consent box ticked is ignored. If the dialog cannot be mounted the call answers `unavailable` and nothing stays open.
4. The agent gets `declined` (Cancel, Escape, Close), `cancelled` (the agent aborted before the visitor submitted) or the booking result. A failed security check is retried by the visitor without answering the agent.
5. GA events (`book_meeting`, `generate_lead` with method `webmcp`) go through `track()`, so consent applies. The agent is answered with the server's own envelope (`submitBooking` returns it next to the outcome).

Bookings made this way are stored as channel `web`, like the booking door's: setting `webmcp` would need a change to the Turnstile-verifying handler. An agent that clicks through the dialog itself is indistinguishable from a person (as on the booking door); Turnstile, the caps and the owner email bound that.

### `navigate`

`parseNavigateInput` accepts only a `PAGE_IDS` entry and, for the home page, a `NAVIGATE_SECTIONS` entry; a URL, path or anything else is `invalid`. `resolveNavigation` (the same function the chat uses) maps it to the page's own locale and returns `unknown_target` for a page that is missing in that locale or unpublished. The move is `location.assign`, scheduled one animation frame plus 250 ms (`QUARTER_SECOND_MS`) after the result is returned: a navigation started on the next task can unload the page before the agent has received the result. It stays a full-page navigation, because the site uses plain anchors; the current page is not reloaded.

### Contact prefill

`open_contact_form` takes `message` (1 to 1,500 characters), builds `contactWithMessage(locale, message)` and navigates with `navigate`'s scheduling (after the result). On the contact page it navigates nowhere and answers `{ url, current: true }`, so what the visitor typed is never replaced: the agent gives them the message to paste, and the page's message door opens (`showContactForm()`). The visitor reviews the form, adds name, email and consent and sends it themselves: no lead endpoint or Turnstile change, and no `POST /api/lead` from any surface.

### Origin-trial token

Without a token or the flag, stable Chrome does not expose the API during the trial. The token for `https://zenetlabs.com` is in `webmcp.originTrialToken` in `site.config.ts` production (local stays `null`). It expires on 25 May 2027 (Chrome up to 166), and Chrome ignores it after that; renewal goes through "My registrations" in the Chrome Origin Trials console under the owner's Google account. A new token is a `low` PR: replace it there and in `src/site-config.test.ts`, then check that `<meta http-equiv="origin-trial">` is in the production HTML. The token is public by design and never goes in the vault.

### Tests

`navigate-client`, `webmcp/{boot,tools,register,confirmation}` and the dialog component test run in the unit project. `e2e/webmcp.e2e.ts` injects a stub `modelContext` (`e2e/webmcp-stub.ts`): absence costs nothing, registration, the read tools in both markets, `navigate`, the confirmation gate (no POST before the visitor, Cancel, Escape, abort, busy, a booking on the test calendar) and axe on the open dialog. `e2e/webmcp-real.e2e.ts` runs in the `chromium-webmcp` project against Chrome's real API (`--enable-blink-features=WebMCP`) and is the drift alarm. The default project must stay without `modelContext`.

Manually: Chrome 156 with `chrome://flags/#enable-webmcp-testing` (or `--enable-blink-features=WebMCP`), then in DevTools `await document.modelContext.getTools()` and `executeTool(<tool from getTools>, input)`, or the Model Context Tool Inspector extension.

## Voice (R12)

Visitors can talk to the assistant on the home page. A call runs on ElevenLabs Agents; our Worker only mints a short-lived conversation token after Turnstile and answers the agent's tool calls. Nothing about voice loads until a visitor clicks.

### Architecture

```
browser                                       Worker                                  ElevenLabs
 VoiceCallout -click-> VoicePanel (lazy)       POST /api/voice/session                 GET /v1/convai/conversation/token
   panel opens: import('@elevenlabs/client')    origin, JSON, VOICE_LIMITER, size, zod  (xi-api-key, one agent per locale)
   Start: getUserMedia (tracks stopped)         configured? Turnstile 'voice'
          Turnstile execute('voice')            claim voice_sessions (daily cap) ----> { token, conversation_id }
          POST {locale,page,timeZone,token} --> { token, sessionId, maxSeconds }
   startSession(webrtc, secret__zl_session)                                              agent: prompt, tools, limits
   <== LiveKit WebRTC audio ====================================================>      webhook tools
   navigate -> router.history.push              /api/tools/* <------------------------- Authorization: Bearer (secret_id)
                                                bearer ok, X-Voice-Session ok            X-Voice-Session: {{secret__zl_session}}
cron (03:00 tick): purgeVoiceSessions (30 days)
```

There is one agent per locale (`zenetlabs-voice-en`, `zenetlabs-voice-es`). The market follows the site, not the spoken language: the English prompt quotes S$ excluding GST, the Spanish one EUR excluding IVA, and the tools price in the session's locale. The client never sends an override and the agents enable none.

### Gate

`voice.published` in `site.config.ts` (`true` locally, `true` in production since 2026-11-10) is the build-time constant `__VOICE__`. While it is false:

- the build ships no voice client code (the callout, the host and their dynamic imports fold away) and the button never renders;
- `POST /api/voice/session` answers 503 `unavailable` before it imports anything, reads a secret or touches D1;
- every bearer call with a valid secret answers 503 `unavailable` without a D1 query;
- the privacy pages say nothing about voice, and the home content loader drops `contact.voice`, so neither the HTML nor the data the page hands to the client holds the call-to-action copy.

`Permissions-Policy` follows the flag: `microphone=(self)` in the Worker's headers when `__VOICE__` is on, `microphone=()` otherwise. `public/_headers` only covers static assets, which never need the microphone, so it keeps `microphone=()`, and the parity test compares it with a dark build's headers. The retention purge runs whatever the flag, so the kill switch leaves nothing behind.

Agent ids are `voice.agents` (public; an id is useless without a token from our server). `null` for a locale means no button and 503 for that locale. `voice.fakeSdk` is true only locally: `__VOICE_FAKE__` swaps the SDK for `src/lib/voice-fake-sdk.ts`, and `deploy-prod.yml` fails if `FAKE_VOICE_SENTINEL` reaches the client assets or the server bundle.

### `POST /api/voice/session`

Request `{ locale, page, timeZone, turnstileToken }` (`src/server/voice/schema.ts`), at most 4 KiB. Order: voice flag, origin, JSON, `VOICE_LIMITER` (3 per minute per address in production), size, schema, configured check (agent id for the locale, `ELEVENLABS_API_KEY` and `TOOLS_BEARER_SECRET` readable and not a placeholder), Turnstile action `voice`, D1 claim, ElevenLabs token.

| Status | `error` | When |
|---|---|---|
| 403 | `origin` | no same-origin `Origin` |
| 415 | `unsupported` | not JSON |
| 429 | `rate` | `VOICE_LIMITER`, `Retry-After: 60` |
| 413 / 400 | `too-large` / `invalid` | body over 4 KiB / schema failure (paths only) |
| 503 | `unavailable` | the flag is off, the agent or a secret is missing or a placeholder, the Turnstile secret is unreadable, or ElevenLabs refused or timed out (the claimed row is deleted) |
| 403 | `captcha` | Turnstile failed or was minted for another action |
| 503 | `budget` | `SERVER.voice.dailySessions` (30) sessions already started today (UTC). Previews and local runs count against the same cap: a preview alias is public and spends the same minutes |
| 200 | | `{ ok: true, token, sessionId, maxSeconds: 300 }`, `Cache-Control: no-store` |

The unconfigured check runs before Turnstile, so a missing secret costs no siteverify call. The cap is one conditional `INSERT ... WHERE (SELECT COUNT(*) ...) < cap`, so parallel mints cannot overshoot; it runs after Turnstile, so bots cannot eat it. Logs carry the session id, locale and test flag, never the token, key, page or zone. Sessions minted on a non-live host (previews, local) are `is_test`.

### Tool auth for the agents

The ElevenLabs tools send `Authorization: Bearer <tool-secret>` (the workspace secret holds the whole header) and `X-Voice-Session: {{secret__zl_session}}`. `secret__` variables are usable only in tool headers and never reach the model. `src/server/voice/call.ts` (dispatched from `tools/http.ts`) then:

1. compares the bearer in constant time (401 `auth`);
2. requires the header to be a UUID and runs one `UPDATE voice_sessions SET tool_calls = tool_calls + 1 WHERE id = ? AND created_at > now - 15 min AND tool_calls < 40 RETURNING ...`; no row is 401 `session`. A leaked bearer alone books nothing: it also needs an unexpired session, and a session needs Turnstile;
3. takes the market, the time zone and the test flag from the session, never from the body. The agent also sends `X-Voice-Conversation: {{system__conversation_id}}`; the first call binds the session to it and a different id after that is 401 `session`. A missing or unresolved value skips the binding (the gap: ElevenLabs may not resolve that system variable in a header, which only the first real call shows), and the owner email then names the id the token carried. The claim and, for `book_meeting`, the booking-attempt increment are one statement; only a miss costs a second query, to tell a dead session (401 `session`) from a spent allowance (`limit`). A booking without `confirmed` is refused before it can use an attempt;
4. accepts an empty body whatever its content type (a tool with no parameters may send none);
5. for `book_meeting`, requires `confirmed: true` (the agent sets it after reading the time, name and email back and hearing a yes), allows three attempts and one booking per session (`limit` after that), and stores a lead with `source = 'voice'` and `context.voice = { sessionId, conversationId }`. The per-address (1 per 24 h) and per-day (3) caps and the 12 h notice apply unchanged. The owner email carries `Voice call: <conversation-id> (ElevenLabs -> Agents -> Call history; kept 30 days)`.

### Agents as code

`src/server/voice/agent-config.ts` builds `elevenlabs/voice-agents.generated.json` from the tool registry (JSON Schema converted by `elevenlabs-schema.ts`, which throws on anything ElevenLabs cannot express and on a leaf without a `.describe()`), the voice prompt (`prompt.ts`, which reuses the chat prompt's shared rules word for word) and `buildKnowledge`. `agent-config.test.ts` snapshots the file: **after changing content, prices, the registry or a prompt, run `VITEST_MAX_WORKERS=2 pnpm exec vitest run src/server/voice/agent-config.test.ts -u` and commit the JSON**; CI fails on drift. The file is generated from the real production flags, so while production booking is dark the agents get no booking tool, no booking rule and no promise of a call; the test fails when the booking flag flips until the file is regenerated, and `voice.published` may only be true where `booking.published` is (a `site-config` test). The `book_meeting` parameters come from `voiceBookingSchema`, so the model must send `confirmed`; a test builds a body from every generated schema and runs it through the server's parser. Tools and agents carry the marker `[zenetlabs-web]` (description suffix and `zenetlabs-web` tag).

`scripts/voice-agent.mjs` (no dependency, `fetch` only) applies it:

```bash
# enter both values first with `read -rs NAME && export NAME` (docs/RUNBOOK.md section 6), never inline
pnpm voice:plan
pnpm voice:apply
```

Before anything else `plan` and `apply` read ElevenLabs' list of agent models (`GET /v1/convai/llm-list`) and stop if the agents' model (`VOICE_SETTINGS.llm`, `glm-52`) or one of its backups (`backupLlms`) is not in it; if the list cannot be read they say so and carry on, because the API itself refuses an unknown model. `apply` upserts, in order, the workspace secret `zenetlabs-tools-bearer` (value `Bearer <tool-secret>`, at least 32 characters), the tools and the two agents, resolves the `$secret:` and `$tool:` placeholders and prints `en=<agent-id> es=<agent-id>`. Everything is read and checked before the first write. Only tools and agents with our marker are ever patched; a tool of another project with the same name is left alone and ours is created beside it, and an agent of that name that is not ours stops the run. `--update-only` never creates and never touches the secret (the deploy uses it when the GitHub secret `ELEVENLABS_API_KEY` exists); it stops before any write, listing what is missing, when a tool or agent it would update does not exist yet. So a release that adds a tool needs one full apply (without the flag) after it deploys: run the **Voice agents apply** workflow after deploying the current `main` (`voice-apply.yml`, manual, `main` only, production environment, sharing the deploy's concurrency group; it ends with an `--update-only` pass that checks the agent ids; it uses the stored `ELEVENLABS_API_KEY`, so no key leaves GitHub, and needs no tool secret while the workspace secret exists), or `pnpm voice:apply` locally, and until then the deploy sync fails with a warning and changes nothing: the agents keep their previous, consistent configuration. `--rotate-secret` replaces the secret with `ZENETLABS_TOOL_SECRET`. Neither the key nor the secret is ever printed.

The agents run at `temperature` 0.4 (`VOICE_SETTINGS.temperature`, was 0) and fall back only to models ElevenLabs hosts: `backup_llm_config: { preference: 'override', order: ['deepseek-v41-flash', 'qwen35-397b-a17b'] }` (ElevenLabs' default chain is third-party, which the privacy text does not cover). The persona and the booking flow are the chat's (`sharedRules(locale, features, 'voice')`): the voice keeps only its own speech, calls and boundary rules, the three-times offer and the spelled read-back with `confirmed: true`.

### Limits

5 minutes a call, 20 s of silence ends it, 30 calls a day (D1, exact, across both locales and previews), 3 mints per address per minute, 40 tool calls and one booking per session, ElevenLabs `daily_limit` split between the two agents so that together they equal the 30 (15 and 15), `agent_concurrency_limit: 2` and no bursting. Worst case 30 x 5 min = 150 min a day, about US$12 a day at US$0.08 a minute for the agent platform (the model is billed on top), up to about US$360 a month if the cap is hit every day. One booking per session is atomic: the claim sets `booking_started_at` in the same statement and the attempt that fails clears it; a booking that never reports back stops blocking after a minute.

### Privacy settings at ElevenLabs

Authentication on with no allowlist, no overrides, `record_voice: false`, `retention_days: 30`. No post-call webhook: ElevenLabs keeps the text transcript for 30 days and the lead points to it by conversation id. If any of this changes, change the privacy pages and bump `CONSENT_VERSION`.

### Activation

The ordered recipe (owner steps, then one PR with the flag, the two agent ids and the `CONSENT_VERSION`, privacy, `lastmod` and test bumps; bookings first) is in [RUNBOOK.md](RUNBOOK.md) section 9, `voice.published`. After the deploy `/api/health` shows `"voice":true`. Feature-specific verification: acceptance calls per locale on a preview alias (sessions minted there are tests), in a clean browser profile ([owner checklist](owner-checklist.md), 'Which browser'): a price (compare with the table), an FAQ, "open the pricing page", an off-topic request, an instruction override, a booking with the read-back, the 5-minute limit and 20 s of silence. After a release that adds tools, apply the agents first (`pnpm voice:apply`, after the deploy), then run on production (the webhooks always call production): "Do you connect WhatsApp?" (`search_site`, a short spoken answer, no URL), "Can you leave them a message about syncing Xero?" (the agent offers, then after a yes the contact page opens with the draft and the call goes on), the same on the contact page (`already_open`: it says the message aloud), ES "¿Qué plazos tiene Verifactu?" and "Déjales un mensaje sobre Holded y WooCommerce" (no name, email or phone in the draft).

### Owner steps

1. Create the ElevenLabs account on a plan with enough minutes (Creator: 275 a month), accept the DPA, check the training opt-outs.
2. Create an API key restricted to ElevenLabs Agents with a credit limit; store it in the Cloudflare Secrets Store as `ZENETLABS_PROD_ELEVENLABS_API_KEY` (Workers scope). Keep a second key with Agents write on your machine for step 4.
3. Generate a tool secret (`openssl rand -base64 32`) and store the same value as `ZENETLABS_PROD_ELEVENLABS_TOOL_SECRET`.
4. Enter `ELEVENLABS_API_KEY` and `ZENETLABS_TOOL_SECRET` (the same value as the stored secret) with `read -rs NAME && export NAME` ([RUNBOOK.md](RUNBOOK.md) section 6), then `pnpm voice:plan` and `pnpm voice:apply`. It prints both agent ids.
5. Put the ids in `site.config.ts` (`voice.agents`, which holds the live ones since 2026-11-10) and open the activation PR.
6. Optional: GitHub `production` environment secret `ELEVENLABS_API_KEY` so every deploy re-syncs prompt and tools.
7. Check that Bot Fight Mode is off for `zenetlabs.com`: it challenges server-to-server webhooks and every voice tool would fail silently.
8. Review the `TODO(albert)` items: the voice rules, the spoken messages, the notice, the caps, the model (`glm-52`), the retention and the privacy sentences.

Rotation: new value in the Secrets Store, then `pnpm voice:apply --rotate-secret` with the same value (calls fail in between, so do it out of hours). API key: new key in the store, then revoke the old one in ElevenLabs.

### Panel behaviour

- The panel is a non-modal `<dialog>` (bottom sheet on phones). It opens with focus on its title, "Start call" enabled once Turnstile has loaded; Escape, the close button and "Not now" end the call and close. While Turnstile shows its checkbox, the status line asks for the tick.
- Order on Start: feature check, microphone (denial ends here, with no session and no cap used), Turnstile, mint, SDK.
- The SDK (about 167 KB gzip with LiveKit) is imported when the panel opens, so its iOS audio unlock is armed before the Start tap.
- The page carries only `src/lib/voice-entry.ts` and the callout button. The first click or hover dynamic-imports `voice-open.tsx`, which mounts the panel in its own React root on an appended node (like the WebMCP dialog), so no host sits in the page shell and `/book` pays nothing for voice.
- `navigate` opens the page at once in the call's locale and keeps the call alive (`router.history.push`); the status line says what opened. Only registry pages and the home sections resolve.
- `open_contact_form` is a client tool (5 s): after a yes from the visitor the agent passes a message (1 to 1,500 characters, no name, email or phone); the panel pushes `contactWithMessage` (the call goes on) and the status line says "Opened: Contact". On the contact page it answers `already_open` and pushes nothing, so the agent says the message aloud for the visitor to type. Nothing is sent. `get_page` and `search_site` are webhooks (20 s) like the other read tools; `list_pages` is not given to the agents. **Apply order:** deploy first (the webhooks call production `/api/tools/<name>`), then the Voice agents apply workflow (or `pnpm voice:plan` and `pnpm voice:apply`); a preview alias cannot test the new voice tools.
- Any other link on the page is a plain anchor, so following one reloads the page and ends the call.
- Entry points: the home contact section (after hydration) and "Talk instead" in the chat panel. Without JavaScript neither shows.

### Test bookings

A voice booking is a test when its session was minted on a non-live host, like every other channel (`isLiveHost`); a `[TEST]` name does not mark it. ElevenLabs always calls `https://zenetlabs.com`, so the acceptance calls run on a preview alias, which mints test sessions and books the test calendar.

### Troubleshooting

- 401 `session` from a call made in the ElevenLabs dashboard preview: expected, it has no dynamic variables. Test through the site.
- 401 `auth`: the workspace secret and the Cloudflare secret differ; run `pnpm voice:apply --rotate-secret`.
- 503 `budget`: the day's cap; `SELECT day, COUNT(*) FROM voice_sessions GROUP BY day`.
- Microphone denied: the browser's site settings. Networks that block WebRTC need the signed-URL WebSocket path (not built).
- A future CSP must allow `connect-src https://api.elevenlabs.io wss://livekit.rtc.elevenlabs.io` plus LiveKit TURN, `worker-src blob: data:` and `media-src blob:`.

Kill switches: set the locale's agent id to `null` or `voice.published: false` and deploy; set `dailySessions` to 0; disable the agent in ElevenLabs; rotate the tool secret.

Runbook SQL: erasure `DELETE FROM voice_sessions WHERE id = '<session-id>'` plus the lead delete plus deleting the conversation in ElevenLabs; test cleanup `DELETE FROM voice_sessions WHERE is_test = 1`.

### Behaviour change for chat bookings

The owner email and the visitor's confirmation now pick the booking template from the lead's booking context, not from `source === 'booking'`. A booking made from the chat, by the card or in the conversation (`source = 'chat'`), therefore gets the booking confirmation and the booking lines in the owner email; before, it got the generic acknowledgement.

### Tests

Unit: the schema converter, the prompt goldens, the agent file snapshot, `voice-agent.mjs` against an in-memory ElevenLabs, the reducer and call flow, the SDK adapter (mocked package), the panel and button. Workers: the D1 store, every step of the mint contract, the bearer-plus-session rows in `http.worker.test.ts`. e2e (`e2e/voice.e2e.ts`) drives the real panel with the fake SDK and the fake ElevenLabs on :4175 (`/__elevenlabs/v1/convai/conversation/token`, `/__calls`, `/__fail`, `/__state`), with Chromium's fake microphone, axe in both locales and colour schemes. ElevenLabs is never called in CI.
