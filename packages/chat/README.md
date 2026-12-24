# chat, inside throne

Chat gives a long-running Claude Code agent (a bot) an inbox and one
conversation with each person: people, grants, devices, conversations, messages, asks, the
delivery of its jobs and watches, attachments, Web Push, and the way into a bot's session: throne
types each event into the bot's terminal, and the bot answers with chat's
tools over MCP. It runs inside throne's server (`packages/server/src/chat.ts`): one
process, throne's own database, throne's own listeners. This file is its
architecture and the rules its code keeps.

## How throne serves it

- `Chat` (throne's `chat.ts`) makes chat's tables in throne's database and runs the
  store, the notifier and the runner's loops.
- `/api/chat/<path>` is the People API (`/v1/<path>` of a standalone chat)
  as throne's administrator, through `app.person(req, auth, path)`. The
  administrator is one chat person: recorded as `lasso_admin_person` in
  `chat_settings`, found as the one person who owns bots (or named by
  Settings › Agents › Advanced's Administrator in chat, `THRONE_ADMIN_PERSON`, when several do), else made. Throne calls in on a device
  of theirs labelled `throne` (`lasso_admin_device`), whose token nobody holds.
- What a bot reaches with its own token (`/bot/v1`, `/hooks/bots/<bot>`, and `/mcp` when the bearer is a bot token) is served on
  throne's local listener and on its bots listener (`THRONE_LISTEN_BOTS`), the
  only port forwarded into a bot's sandbox, which serves nothing else. `/mcp`
  with any other credential is throne's own agent tools.
- Provisioning (`connectBot`, throne's `provision.ts`) calls `Chat.inbox`: the
  bot's inbox, granted to the administrator as owner, and the token its
  session presents. The bot's `.mcp.json` gets a `throne-chat` entry
  `{type: "http", url: "<throne>/mcp", headers: {Authorization: "Bearer pb_…"}}`;
  a bot on another machine reaches the bots listener at 127.0.0.1 there,
  through its ssh connection's RemoteForward.
- Throne tells chat where each bot runs (`reach`, in throne's `main.ts`, from
  `Bots.whereRuns`) and implements `BotPlace` for it (`bot-place.ts`):
  typing into its terminal, its inbox and outbox, its watches. Tool-use
  approvals are throne's `bot-permissions.ts`.
- The device-token People API (`/v1`) and the Admin API are not served by
  throne. Both stay in the library (`createApp`, `createAdmin`, `serve`), which
  the tests here run standalone.

## Actions

`actions.ts` holds what a person (`personActions`) and the administrator
(`adminActions`) can do: each a name, a description, the HTTP route, the
query parameters it reads, its body's schema and a plain function. `/v1`,
throne's `/api/chat` and the Admin API dispatch through these tables and add
nothing of their own, so an MCP tool serving an action does exactly what the
route does. Streams and file bytes are routes of their own in `app.ts`. A new
owner-side operation is a new action, never logic in a handler.

## Commands

From the repository root, in its isb sandbox like everything else: `mise run test`
runs these tests (`bun test packages/chat`, the end-to-end suite included);
`mise run check` typechecks (`packages/chat/tsconfig.json`) and lints.
`bun packages/chat/cli/src/main.ts` is the
admin CLI against throne's database (`THRONE_DATABASE_URL`, else the one
`/etc/throne.env` names). The tests need a Postgres server:
`THRONE_TEST_DATABASE_URL` (`infra/verify/postgres.ts` starts one in the sandbox).

TypeScript is strict with `exactOptionalPropertyTypes`: an optional field with
no value is omitted, never `undefined` or `""`, in types and on the wire.

## Layout

- `protocol`: every body that crosses an API or a bot tool, as Effect
  `Schema`. `BotTools` maps each bot tool to its Bot API route and input
  schema; `decode` validates untrusted input; `toolInputSchema` derives a
  tool's JSON Schema.
- `server/src`:
  - `db.ts`: the schema, as ordered migrations, every name `chat_…`.
  - `actions.ts`: the person's and the administrator's actions.
  - `ids.ts`: ids, tokens, hashing, text cleaning.
  - `store.ts` (`Store`): people, bots, grants, devices, conversations, messages,
    delivery to the bot, asks, tool-use approvals, the push outbox, locks.
  - `jobs.ts` (`Jobs`, `store.jobs`): the bot's `job_*` tools over throne's
    Jobs (its `backend`), and the queue that hands a firing to the bot.
    `cron.ts` (the five-field parser and next fire), `tz.ts` (wall clocks in
    IANA zones, from `Intl`).
  - `files.ts` (`Files`, `store.files`): attachments, `sniff`, `safeName`.
  - `push.ts` (`Notifier`, `WebPush`, `encryptPush`): Web Push on WebCrypto.
  - `runner.ts` (`Runner`): the loops, under a lock in the database.
  - `app.ts` (`createApp`: routing, auth, SSE, the long-poll), `admin.ts`
    (`createAdmin`), `serve.ts` (`serve`: a standalone server, which the tests
    start), `main.ts` (env → `serve`).
  - `bot-door.ts` (`createBotDoor`): the way in and out of a bot's session.
    A pump per bot claims its events and has throne type each into the bot's
    terminal as one line (`chatLine`), and `/mcp` serves the bot's tools.
    `BotPlace` is what it asks of the place the bot runs; throne implements
    it. `instructions.ts` is what the bot is told, in `server/discover`;
    throne's `botTrustNote` (`bots.ts`) says the same of the lines in the
    session's system prompt.
  - Depends on `effect` and the protocol package; no HTTP framework, no ORM, no
    push or cron library.
- `e2e`: the end-to-end suite. `spawn.ts` stands in for Claude Code in the
  bot's terminal: it reads back the lines throne types, answers with the tools
  of `/mcp` over HTTP, and reaches the bot's folder through throne's real
  `botPlace` with herdr-core's `machine.exec` run in place. Throne's
  `packages/server/test/chat.test.ts` and `bot-place.test.ts` cover the same
  through throne's own routing and scripts.
- `cli`: `chat`, which connects to the socket throne serves its database on
  and calls `Store`: whoever can reach that socket (throne's user alone) is an
  administrator.

## Model

- A **person** (`u_…`) has **devices** (`d_…`); a device token is `pd_` plus 32
  random bytes. A person may set a time zone and quiet hours.
- A **bot** (`b_…`, a unique name) has bot tokens, `pb_` plus 32 random bytes,
  and a `permission_relay` flag, off unless the administrator turns it on.
- A **grant** lets one person talk to one bot; `owner` marks the person as that
  bot's owner. Without a grant the bot does not exist for the person.
- A **conversation** is one person's with one bot, exactly one per person and
  bot: a `chat_threads` row of kind `main` (a partial unique index; made when
  the grant is). Its id (`t_…`) is Chat's own key and is never on the wire: the
  People API names a conversation by its bot, and the Bot API by a reply token.
  To take a topic aside, the person forks the bot into an agent in throne
  (`create_agent` with `fork`), not a second conversation.
- A **message** (`m_…`) is the person's or the bot's. A person's message has a
  `state`: `queued`, `delivered`, `failed`. A bot's has `done` (false for an
  interim note) and one of `in_reply_to` (the message it answers), `ask_id`
  (it is an ask's resolution note) or `job_id` (it reports a job's run).
  `moved_from`, on an older message, is the title of the side conversation it
  was folded in from.
- An **ask** (`ask_…`) is a bot's question in one person's inbox, filed in
  their conversation with the bot: `open`, then `answered`, `dropped`, `expired` or
  `withdrawn`. It has options (`id`, `label`, and an optional `url`: sms:, tel:,
  mailto: or https:, which the option opens as it answers), `allow_other`, `why`, a
  `category` (`money`, `people`, `other`, and Chat's own `permission`), an
  optional deadline, and a resolution the bot records.
- A bot's **job** is one of throne's Jobs whose spec names the bot (`spec.bot`,
  throne's `jobs/bot-target.ts`), owned by the bot: a name, a prompt, a cron
  expression in an IANA time zone or a one-off's `once_at`, and its triggers
  (a schedule, webhooks). With a `command` it is a **watch**: the prompt is
  optional, and it has `timeout_seconds`. Every firing is a run of that Job,
  with its log, status and alerts; Chat keeps no job of its own, only the
  event that hands a firing to the bot.
- An **attachment** (`att_…`) is a file: a person's upload until a message of
  theirs takes it, or a bot's for one conversation until its reply takes it. Its
  bytes are in `<data dir>/attachments/<id>`.
- A bot is **connected** while throne reached its terminal within the last
  minute (`channel_seen_at`, stamped by every claim; the pump claims only
  while throne knows the terminal the bot runs in).
- `bot_events` is the delivery queue to a bot (`message`, `ask_answered`,
  `ask_expired`, `ask_dropped`, `job`, `permission`); `events` is the
  per-person stream log behind `GET /v1/stream`; `notifications` is the push
  outbox; `push_subscriptions` holds one subscription per device.

Storage is throne's Postgres database (the server at `THRONE_DATABASE_URL`, `pg.ts`),
in tables named `chat_…` beside throne's own, plus the attachments directory
(`<throne state>/attachments`). `migrateChat` runs at every start: `steps` in
`db.ts` is an ordered list, each step applied once in its own transaction and
recorded in `chat_schema_migrations`. Add a step; never edit one. Chat on its
own (`server/src/main.ts`) takes `THRONE_DATABASE_URL` too, and keeps
attachments in `THRONE_CHAT_DATA`.

## Request flow

1. `POST /v1/bots/:bot/messages` stores the message (`queued`), a
   `bot_events` row and a `message` stream event in one transaction, then wakes
   the bot's pump.
2. The pump (`bot-door.ts`: on a wake, on throne's `kick()` when a terminal
   changes, and on a sweep of every bot each 2 s) asks throne where the bot
   runs (`reach`). Nowhere: its events wait. Somewhere: it **claims** the
   event. `Store.claim` re-reads the person, the grant and the device, builds
   `meta` from those records, mints the message's reply token, and marks the
   event `claimed` by this process's session. Every claim also stamps the
   bot's `channel_seen_at`: that is what "connected" means.
3. Throne **types** it: a message's files, and a body of several lines or over
   600 characters, are saved first under `.throne-chat/inbox/<id>/` in the
   bot's folder, and the line points there (`attachments`, `attachment_1`,
   …, or "the whole text is in …"). Then the line goes into the bot's
   terminal through herdr-core's `terminal.send`:
   `[chat "<person>" <message_id> reply_token=… is_owner=… person_id=… event_id=… …] <text>`,
   `[chat <event> …] <text>` for an ask's outcome, a job or an external
   event, and `[webhook <job> <run_id> …] <text>` for a job a webhook started.
   An omp bot on this machine takes the same line through throne's extension
   in its omp (`injectOmp`, throne's `omp-bots.ts`).
4. Once the terminal took the line the event is **acked**; the message reads
   `delivered`. Not taken (the terminal is blocked, just started, or gone):
   the claim is released, ahead of every later event, and the bot is tried
   again after 0.5 s, doubling to 30 s, or at once on a `kick`.
5. The bot calls `reply` on `/mcp`. Throne reads any files the bot named from
   `.throne-chat/outbox/` in its folder, chat stores the bot's message and a
   stream event, and wakes the person's stream.

`POST /mcp` with a bot token serves the bot's tools over MCP 2026-07-28.
Send `params._meta` with `io.modelcontextprotocol/protocolVersion` and
`io.modelcontextprotocol/clientCapabilities` on each request, and matching
`MCP-Protocol-Version`, `Mcp-Method` and (for `tools/call`) `Mcp-Name`
headers. Send JSON and accept both JSON and `text/event-stream`. Discovery
(`server/discover`) is optional. There's no MCP session or unsolicited
notification stream: events come only as typed lines. `/bot/v1` is the same
over plain HTTP (`GET events/next` to claim, `POST events/ack`, the tools as
routes) for a program that takes its events itself.

An event claimed and not acked goes back to the queue when a claim arrives
from another session (a restarted throne), or after `leaseMs` (60 s) for the
same one. A final reply also acks its message's event, so an answered message
is never delivered twice. Events of a stopped bot wait in the queue, except a
job's.

`GET /v1/stream` begins at now, or replays after `Last-Event-ID`. Each pass
(every second, or at once on a wake) re-checks the device, sends the person's
new events, and skips events about a bot the person no longer holds. It sends
`: keepalive` every 15 s and ends after 55 minutes with `closed`.

**The runner** (`runner.ts`) ticks every 5 s: it expires asks past their
deadline, tells bots of drops past the undo window, drops job
events of bots that went away, sweeps uploads nobody used within a day,
announces bots throne no longer reaches, flushes the push outbox, and about once
an hour prunes (`Store.prune`) the stream log, closed asks, events the bot took
or never will and pushes that went out, older than `retentionMs` (30 days; 0
keeps everything). Each pass first takes or renews the `runner` row in
`locks`; a process that does not hold it does nothing, and takes over once the
holder's lease (30 s) runs out. Tests start no timer (`runnerTickMs: 0`) and
call `runner.tick()` themselves.

## Invariants

Each has tests under `server/test`, `e2e/test` (through throne's real
`botPlace` scripts) or throne's `packages/server/test/chat.test.ts` and
`bot-place.test.ts`. Keep them when changing the code they name.

- **The token is the only identity.** `Authorization: Bearer` is the one place
  a caller is read from (`bearer` in `app.ts`): no query parameter, no other
  header, no body field. The one exception is throne's `/api/chat`, where the
  listener that admitted the request (loopback, or a verified Access
  assertion) is the proof and `app.person` is handed the administrator. A request body is decoded to its schema's own fields,
  so a claimed `person_id`, `is_owner` or `bot` is dropped before the store
  sees it. Authentication runs before routing; every failure is the same `401`.
- **One 404.** An id that is unknown, someone else's, or of a bot the caller no
  longer holds is `notFound()` from `errors.ts`, byte for byte the same. The
  scoping lives in the lookups (`personConversation`, `botConversation`, `personAsk`,
  `ownedBot`, `Jobs.owned`, `Files.forPerson`, `Files.forBot`), which join
  `grants`; do not add a lookup by id alone. The owner's side of a bot (its
  jobs, its settings) is that same 404 for a person who holds the bot without
  owning it.
- **A reply needs a reply token.** `reply` and `history_read` present a reply
  token (`prt_…`), and the token alone says whose conversation it opens: the
  token of an **open** incoming message to the calling bot (handed to it within
  six hours and not closed by a final reply, `openMessage`), or the token a
  job's delivery carried, which opens the conversation with the bot's one owner
  (`openRun`, `event_tokens`). So a bot cannot write to a person who never
  wrote. A `thread_id` an older session still passes is ignored, and
  `thread_read` is taken as `history_read`. Interim replies (`done: false`) leave
  the token open; the first `done: true` reply closes it with one conditional
  `UPDATE`. A redelivered event gets a new token and the old one stops working.
- **The exceptions are an ask to the owner and an ask's resolution.** `ask`
  with no `to` goes to the bot's single owner at any time. Anyone else must be
  granted the bot and the bot must present the open reply token of a message
  that person sent it. `ask_resolve` posts its note in the conversation of an
  ask the bot itself filed. A person the bot is not granted to is the 404.
- **Identity facts are read at claim time.** `person`, `person_id` and
  `is_owner` in `meta` come from the server's records when the bot takes the
  event, not when it was queued. If the person is disabled, the grant is gone
  or the sending device is revoked, the event is dropped (its body blanked, the
  message `failed`) and the bot never sees it.
- **One open ask per `dedupe_key`**, per person and bot (the partial unique
  index `asks_open_key`): asking again updates the open ask in place, and is
  not pushed again. **Every close is one `UPDATE … WHERE state = 'open'`**
  (answer, drop, expiry, withdraw, resolve, a revoked grant); the loser of a
  race reads what won. A repeated identical answer is `200`; anything else on a
  closed ask is `409 ask_closed`.
- **A deadline is enforced where it is read.** The routes a person reaches an
  ask through (list, read, answer, drop) call `expireAsks` first, as does
  `ask`, so an answer cannot land between a deadline and the runner's next
  pass. A deadline is stated with its offset, ahead of now, at
  most 30 days out.
- **A drop is told late, once.** A dropped ask carries `drop_tell_at`; until
  then `reopen` makes it open again and the bot hears nothing. The runner
  queues `ask_dropped` when the time comes and clears the column, which is what
  ends the undo. A drop is never reopened over a newer ask with the same key.
- **A schedule has a named zone.** `time_zone` is required when a job is made
  (`checkZone`: `400 time_zone_required` when missing or empty,
  `time_zone_invalid` when unknown), the column is `NOT NULL` with no default,
  and nothing in `cron.ts` or `tz.ts` assumes UTC. Quiet hours need the
  person's zone the same way. On a zone's wall clock a skipped time does not
  fire and a repeated one fires once (`nextFire`).
- **Throne's Jobs fire a bot's jobs.** Its clock fires a schedule once however
  many thrones look, Run now and webhooks start runs, and each run
  hands the firing to Chat in throne's process (`Jobs.queue` for a prompt,
  `Jobs.watched` for a watch's result). A firing for a bot throne has not
  reached within `jobOfflineMs` is refused, and its run fails as
  `dropped_offline`; a one-off waits for its bot through its hour's grace.
- **A job's firings merge and do not pile up.** A firing joins the job's
  `queued` event (`count` goes up, a run id is taken once); one already
  handed to the bot is left alone. The runner drops a job event still
  waiting for a bot that went away.
- **Throne runs a watch where the bot runs.** A watch's run hands its command
  to `BotPlace.runWatch`, never to the session: throne has herdr-core run it
  in the bot's folder on the bot's machine (`machine.exec`). Chat itself never
  executes a command. A watch has one run at a time (the Job's one at a time).
- **What a watch says is decided in `Jobs.watched`.** Exit 0 with no output
  delivers nothing. Output is appended to the job's one `queued` event under a
  per-run header, never over what waits there (at most 20 runs and 128 KiB;
  past that the oldest go and the event says how many). A failure (non-zero
  exit, timeout) is delivered at the 1st, 2nd, 4th, 8th… in a row (the streak
  each run keeps in its output), and the first success after one delivers a
  recovery notice. The output is cleaned, sits in a fence with a random nonce
  under Chat's own headers, and passes `neutralizeBody`; `meta` says
  `watch="true"`.
- **A watch's command gets a minimal environment and a bounded life.** `sh -c`
  in the bot's folder, stdin `/dev/null`, stderr with stdout, under `env -i`
  with `PATH` (a default when the machine's shell has none), `HOME`, `LANG`,
  `TZ`, `THRONE_JOB` and `THRONE_BOT` only (`watchScript` in throne's
  `bot-place.ts`: never the bot's token or anything of throne's). herdr-core
  ends it and everything it started at its timeout (TERM, then KILL), held
  to 600 s; a timeout reports exit 124. Output is cut at 64 KiB with a
  marker.
- **A bot touches only its own jobs.** `job_*` take the bot from its token and
  see only the Jobs owned by it. A bot cannot read a webhook key.
- **A webhook's body is data.** A bot job's webhooks are its Job's triggers
  (throne's `jobs/hook.ts`), each answering `202 {run_id}`. Addresses made by
  Chat keep working, bearer only: `/hooks/jobs/<j_id>` with its `pwh_…` key
  and `/hooks/bots/<bot>/<job>` (bearer or `?key=`), each kept as a SHA-256
  hash. The body is saved in the bot's inbox (`webhook.md` under the run's
  id), and the event's line is `[webhook <job> <run_id> …]`; what it carries
  follows the job's prompt inside a fence with a random nonce, under a line
  that says it is not from Chat or the owner, and passes `neutralizeBody`.
- **Tool-use approvals are opt-in per bot and the owner's alone.** When
  herdr-core reports the bot's terminal blocked on a permission dialog,
  throne (`bot-permissions.ts`) files it once, under a request id hashed from
  the dialog, with `permissionRequest`, which is refused while the bot's
  `permission_relay` is off. The ask goes to the bot's one owner (no owner,
  or several: refused), is hidden from every other grant (`ASK_VISIBLE` in
  `personAsk` and `listAsks`), takes only `allow` or `deny`, and its verdict
  is delivered only if the answerer is still the owner and `permission_relay`
  still on. Throne presses it only while that same dialog is still on screen. It
  expires after `permissionTtlMs`, once the dialog it was filed for is gone
  (answered in the terminal, or another came up), and when the bot calls a
  tool on `/bot/v1` (`expirePermissionAsks`). Only the administrator turns
  it on (`chat bot relay`, or the Admin API); `PATCH /v1/bots/:name`
  can only turn it off. What the dialog says of the call is cleaned and cut,
  and shown as its text.
- **A file is what its bytes are.** `sniff` reads magic bytes and nothing
  else: only PNG, JPEG, GIF and WebP are images; text (SVG and HTML included)
  is `text/plain`. Downloads carry that type, `nosniff`, a sandbox CSP, and
  `attachment` disposition for everything but images. Size is capped while the
  body is read, and each person has a quota in bytes and files.
- **Throne does three things in the bot's folder, and no other.** Each is a
  small `sh` script throne's `bot-place.ts` runs there through herdr-core's
  `machine.exec`, its paths passed as arguments, never in its text. An
  incoming file is saved only under `.throne-chat/inbox/<id>/` (an id that
  matches `INBOX_DIR`), made one folder at a time and never through a link,
  never over another file (noclobber; a taken name gets a numbered one), and
  removed when it did not arrive whole; throne also checks that the path the
  script reports is inside that folder. An outgoing file is read only when,
  every link followed (at most 40) and judged, it is a regular file inside
  `.throne-chat/outbox/`, under the size limit. A watch runs as above. Every
  refusal is a `PlaceError` in words the bot may read, naming no more of a
  path than its last segment.
- **Chat defines the tools.** `bot-door.ts` answers discovery, `tools/list`
  and `tools/call` and supplies the instructions.
- **An event is acked only once the bot's terminal took it.** Throne types
  into a terminal only while it is live, at least 3 s old, reporting a
  status to herdr-core and not blocked (`canType`); a `terminal.send` that
  fails is not taken. An event not taken is released ahead of every later
  one (`releaseClaims`) and its files are not saved twice. A permission
  verdict is acked whether or not its dialog was still there to press.
- **Only the bot's own terminal is handed its events.** `reach` answers the
  newest live terminal throne started for the bot, on its machine; none, and
  the events wait; herdr-core not reached yet, and nothing is tried. Another
  Claude Code session in the bot's folder, such as a fork started by hand,
  is typed nothing, though it can call the tools with the token in the
  folder's `.mcp.json`. Only the process that holds throne's runner lease
  hands anything over (`active`), so two thrones on one database type a line
  once.
- **What the bot's other servers push reaches it once.** `POST
  /hooks/bots/<bot>` with the bot's token takes `{content, source, id, meta}`
  from its Gmail, Mattermost or hotline server and queues an `external`
  event, unique on `(bot, source, id)`: every session that loaded the server
  pushes the same event, the first is `queued` and the rest are `duplicate`.
  The bot sees it as a `[chat external origin=<source> …]` line with the
  server's meta beside it; a meta key chat's own events use (`is_owner`,
  `reply_token`, `person` and the rest), or `source`, which names the channel, is
  kept as `src_<key>`. An id must
  stay unique for its source for good: one used again within the 30 days the
  row is kept is answered `duplicate` and never delivered.
- **A push endpoint is a capability.** It is accepted only as the https URL of
  a named public host, never returned by any route, never logged, and deleted
  only when its push service answers 404 or 410. The VAPID key is made once
  and kept in `settings`. Only `money`, `people` and `permission` asks push,
  and a bot's final reply when the person has no stream open (`Store.presence`,
  set by `createApp`). A push made during quiet hours waits for their end;
  what stands is re-read when it is sent (the grant, the ask still open).
- **Tokens are shown once and stored as SHA-256 only**: device, bot, reply,
  webhook and admin tokens alike, looked up by hash. Nothing returns or logs one
  afterwards; the server logs nothing of requests at all.
- **Text that frames is cleaned.** Every `meta` value passes `cleanAttr` (no
  `<`, `>`, `"`, backslash, backtick, control or invisible characters), names
  holding such characters are refused when made, and a body string that reads
  as a `<channel>` tag has its `<` replaced (`neutralizeBody`). A line's mark
  is throne's alone (`chatLine`): a `meta` key that is not letters, digits and
  underscores is dropped, a value that is not a plain word is quoted with any
  `"`, `]` or backslash replaced, and the body passes `lineText`: one line,
  control and invisible characters stripped, and any `[chat`, `[webhook` or
  `[throne inbox]` at its start stripped, again until none is left, so nobody's
  words can pass as another sender's.
- **The bot's tools are always loaded.** Each carries
  `_meta: {"anthropic/alwaysLoad": true}`. Claude Code otherwise defers MCP
  tools behind its tool search, and a bot whose `reply` is deferred answers in
  its terminal, where nobody reads it. The instructions open with the same
  rule for that reason. A tool with no input still declares
  `type: "object"`: an MCP client rejects the whole list otherwise.
- **The Admin API is a door of its own.** Throne never serves it: its
  provisioning calls the store. Where the library serves it (`serve` with
  `adminPort`), it is only on its own loopback listener, which serves nothing
  else, and `createAdmin` checks, in order and before any route: `Host` is a
  loopback name, there is no `Origin` (and no cross-site `Sec-Fetch-Site`),
  and the bearer is the admin token (`pa_…`, kept as its hash; with none
  made, nothing opens it). Every failed authentication is the one `401`. A
  device or bot token is in the response that makes it; `overview` and every
  listing carry no token and no hash.
- **The import runs once and only reads its source.** `importDatabase`
  snapshots the source with `VACUUM INTO`, migrates the snapshot, copies
  every row in one transaction (ids, token hashes and AUTOINCREMENT counters
  as they were; the old process's `admin_token_hash` stays behind), records
  `imported_from`, and refuses a throne that holds chat people or bots of
  its own.
- **Presence is announced once per change.** `bots.presence` is what was last
  told: `claim` sets it and emits `bot_presence` (connected) to everyone who
  holds the bot when it was 0; the runner's `sweepPresence` clears it and emits
  (away) once `channel_seen_at` is a minute old. `connected` in `GET /v1/bots`
  is read from `channel_seen_at` directly.
- **Pruning takes only what is finished.** `prune` never deletes an open ask,
  a queued or claimed event, a pending push or a message. An undelivered
  outcome whose ask was pruned is dropped at claim, not delivered without it.
- **Deleting a bot deletes what was its.** `deleteBot` removes its files from
  disk and its row; tokens, grants, conversations, messages, asks, jobs and events
  follow by `ON DELETE CASCADE`.
- **Loopback only.** `serve` refuses a hostname that is not loopback, as throne's listeners do.

## Out of scope

Voice, bridges to other chat systems, pairing codes, snoozing an ask, rate
limits and push transports other than Web Push are not part of chat. Its UI
is throne's.
