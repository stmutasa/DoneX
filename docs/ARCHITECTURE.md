# DoneX Architecture

Self-hosted AI task companion for two people: the owner, who has everything, and
a partner, who sees only the shared "Ours" list. Next.js 15 (App Router, TS strict)
+ SQLite (better-sqlite3) on a Railway volume. Installable PWA. All AI calls
run server-side; keys never reach the client.

## Module map & ownership

| Area | Path | Notes |
|---|---|---|
| Shared types | `src/lib/types.ts` | Source of truth for cross-module shapes |
| Request shapes | `src/lib/schemas.ts` | What a task and a note may hold (zod), for every route that takes one in |
| DB + repos | `src/lib/db/` | Schema, migrations + typed repositories |
| Auth | `src/lib/auth.ts` | Two PINs (scrypt), one per role; opaque session cookie; limits on wrong PINs |
| Recurrence | `src/lib/recurrence.ts` | `nextOccurrence(rule, from, tz)` |
| Utils | `src/lib/utils.ts` | ids, tz-aware date keys |
| AI engine | `src/lib/ai/` | Facade `index.ts` signatures are FROZEN |
| Quick-add parser | `src/lib/quickparse.ts` | chrono-node NL parsing, on the server and in the browser. `quickTokens.ts` finds #project, @tag and !p1, `quickRepeat.ts` repeats, `quickDates.ts` the dates chrono misses and what only looks like one |
| Google | `src/lib/google/` | OAuth + Calendar + Gmail + Places via fetch (no SDK) |
| Push | `src/lib/push.ts` | web-push; VAPID keys generated on demand → settings.vapid |
| Scheduler | `src/lib/scheduler.ts` | interval loop started from `src/instrumentation.ts` |
| Backups | `src/lib/backup.ts` | Snapshots in `DATA_DIR/backups`; every restore takes one first |
| API routes | `src/app/api/**` | Thin: zod-validate → repo/facade call → JSON |
| Browser client | `src/lib/api.ts` | The calls the UI makes, typed, + SWR keys |
| Offline | `src/lib/offline.ts`, `public/sw.js` | Writes that wait, reads that were kept |
| UI | `src/app/**`, `src/components/**`, `src/hooks/**` | Client fetches via SWR |

## Conventions (all code)

- Imports via `@/` alias. TypeScript strict; **no `any`** unless unavoidable.
- Every API handler starts with `const gate = await requireOwner(); if (gate) return gate;`. Use `requireSession()` only where the partner may call it too, and then filter by role (`sessionRole()`).
  No gate: `auth/login`, `auth/logout` and `auth/setup`; `health`; `push/forget`; `ingest/sms` and `share/[token]`, which check a token. `auth/me` checks the session itself and answers 401 without one. `src/lib/apiGates.test.ts` lists every route that isn't the owner's alone.
- API errors: `NextResponse.json({ error: string }, { status })`. Success: plain JSON, no envelope.
- Route handlers export `export const dynamic = "force-dynamic"` (DB reads must not be cached).
- Validate request bodies with zod; coerce nothing silently.
- Settings never echoes a secret (AI keys, Google secret, Maps key, calendar links), only whether it is set and, except for the links, its last four characters. The SMS and share-link tokens do go out in full: the owner has to copy them. In `PATCH /api/settings` a secret field arriving as an empty string means "unchanged"; the literal `"__clear__"` clears it.
- A new field on a task or note goes in `src/lib/schemas.ts` (a field missing there is dropped without a word), `src/lib/types.ts`, and the repo and table in `src/lib/db/`.
- No new npm dependencies. Env vars: `DATA_DIR`, `PORT`, `APP_URL` and the AI keys, all explained in `.env.example`.
- Server code may use Node APIs; anything under `components/`/`hooks/` must be client-safe.
- Dates: store UTC ISO strings; use `localDateKey(date, tz)` helpers for local-day logic; tz comes from `settingsRepo.getApp().tz`. An all-day due date is midnight in that tz.

## API

The routes are the folders in `src/app/api`. `src/lib/api.ts` shows what the app sends to them and gets back.
`POST /api/chat` answers with **SSE** (`ChatStreamEvent`, one `data: <json>` per event): `meta`, then `token` and `tool` events, then `done` or `error`.

## AI engine notes (files in `src/lib/ai/`)

- Providers: OpenAI, Gemini and Custom (any OpenAI-compatible base URL) share `openai.ts`; Anthropic has `anthropic.ts`. Both use `fetch` + hand-parsed SSE. Every feature uses the same active model.
- Keys are environment variables (`KEY_ENV` in `provider.ts`) and are never stored. One found in the database is wiped at start and after a restore.
- Models: "Auto" picks the newest model once and keeps it. The backup's "Auto" looks for the newest once a day, unless a model is pinned.
- Failover (`adapters.ts`): a call that fails for any reason, a missing key included, runs again on the backup. The chat hands over once per turn at most, and only while the current step has said nothing yet. When only the owner can fix the cause, they get a push, at most one a day and one more if the backup fails as well.
- Agent loop (`chat.ts`): system prompt (persona + today/tz + open-task digest + projects list + today's calendar + stats) → stream text; on tool_use pause, execute against repos, feed results back, continue; max 6 tool rounds. Leaving the page doesn't end a turn; Stop does.
- Tools: see `tools.ts`. Every mutation emits a `tool` SSE event with a human label.
- Voice mode: same loop; the system prompt adds that the reply is spoken aloud: short, plain words, no markdown, no lists.
- Briefing, weekly review, shared-list digest, week ahead, paste → tasks and inbox triage (`generate.ts`): single JSON-output calls (strict JSON prompt + robust parse, one retry). Triage sends its rules and the user's context ahead of the item, so the provider can serve them from its prompt cache.
- Each call's tokens are recorded (`usage.ts`) for Settings → Token usage.

## Scheduler (every 60s tick)

Reminders, timed jobs and inbox jobs run side by side, so slow AI or mail work never holds up a reminder.
A timed job goes out at its minute, or up to 2 hours late (`CATCH_UP_MINUTES`). It first claims its day or week with a key in the settings table, so a restart can't send it twice.
"Home" is the tz in Settings. What the owner gets in jobs 2, 4, 5 and 6 follows local time on a trip, and so does Bedtime.

1. Reminders: `tasksRepo.dueForReminder(now)` → push per task → `markNotified`. A shared task goes to both people.
2. Morning briefing: at `notifications.briefingTime` (KV `sched.lastBriefingDay`): generate briefing (if AI configured) + push.
3. Weekly review: at weekly day/time, home (KV `sched.lastReviewedWeek`, the week it is about): generate + push.
4. Shared-list digest: one per person at their own time, never on Sunday (KV `sched.lastJointDigest.<role>`).
5. Week ahead: one per person at their own time on Sunday (KV `sched.weekAheadWeek.<role>`).
6. Nudge: at `joint.nudgeTime`, to whoever was given a shared task that is late, once per deadline (KV `sched.lastNudge.<role>`).
7. Weekly backup: Sunday 21:00, home, + push (KV `sched.lastBackupWeek`). One that fails sends an alert and is tried again every half hour that evening.
8. Backup model: once a day, look for a newer one (KV `ai.fallbackModelCheckedOn`).
9. Inbox expiry: every tick; an item left for 7 days goes to History.
10. Gmail scan: hourly (KV `sched.lastGmailScan`) when connected & enabled, not during Bedtime: default search `in:inbox is:unread newer_than:7d -category:promotions -category:social` (`google/queries.ts`) → inbox items → auto-triage each.
11. Triage: 06:00, 14:00 and 20:00, home (KV `sched.lastTriageSlot`): fetch mail as in 10, then triage up to 30 items that have no suggestion; not during Bedtime.
12. Texts: forwarded texts are only saved on arrival; at most once an hour, those that came since the last triage run (KV `sched.lastTriageRun`) are triaged together, 30 at most; not during Bedtime.
    Handled check (`ai/handled.ts`), after 10–12: evidence from the last 14 days (`google/recent.ts`: sent and received mail, new events; ticks by either person; texts) is linked in code to waiting items by thread, person or topic (`lib/handled.ts`). Only items with evidence they weren't judged on yet are asked about, in one call: hourly for the user's own doings and the same thread (KV `sched.lastHandledCheck`), every 5.5 h for anything (KV `inbox.handledCheck`). A verdict must cite a shown line that is later than the item. Triage gets the same evidence.

Jobs 10 and 11 share two alerts a day (`src/lib/alertbudget.ts`).
All steps are wrapped in try/catch — the loop must never die.

Pushes (`src/lib/push.ts`): a device whose push service is down or too busy is tried again over the next 8 minutes, as long as the alert still holds (a reminder's task is still open and due). A 404 or 410 removes the device. What the service said about the last alert that failed is kept, and shown in Settings → Shared list for the partner's device.

## Offline

- Writes (`src/lib/offline.ts`, the outbox): a task added, ticked, edited or deleted without a connection, or while the host answers for the app (502–504), waits in localStorage and is sent once the server is back. An entry belongs to the role that made it, and only one tab sends at a time. Every other write needs the connection.
- Sending twice (`src/lib/once.ts`): an answer can get lost after the change was made, so every task write carries an id (`x-donex-op`) that stays the same when it is sent again, and `once()` makes each change only once. A new route that changes a task needs it too. New tasks and notes are named by the app, and deleting what is already gone is a success.
- Reads (`public/sw.js`, registered in production only): hashed build files and icons come from the cache first. Pages, and the lists named in `CACHEABLE_API`, come from the network, with a kept copy for when there is no connection. Pages and database-only lists (`QUICK_READ`) also use that copy when the answer takes too long or the host answers for the app. A page never opened before falls back to Today, then `/offline`. Every other `/api` answer is left alone. Personal data is dropped at sign-out and on a 401.

## Motion

There is no component library and no animation library. `src/components/ui/Presence.tsx` keeps a removed child on the page for a moment, marked `data-leaving`, and marks one that turns up later `data-entering`; `globals.css` has the animations, and skips them under `prefers-reduced-motion`. Each child must be a keyed DOM element. The class `leaves-row` lets the rows below slide up when a row goes; `folds` is for a panel that unfolds. Both need exactly one child.

## PWA

`public/manifest.webmanifest` (standalone, portrait, theme #0b0e13, icons 192/512/maskable + apple-touch). In `public/sw.js`, `push` → showNotification({title, body, data.url}) and `notificationclick` → focus/open url.
