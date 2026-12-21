# chat, inside lasso

Chat gives a long-running Claude Code agent (a bot) an inbox and one
conversation with each person: people, grants, devices, conversations, messages, asks, jobs and
watches, attachments, Web Push, and the channel a bot's session is reached
through. It runs inside lasso's server (`packages/server/src/chat.ts`): one
process, lasso's own database, lasso's own listeners. This file is its
architecture and the rules its code keeps.

## How lasso serves it

- `Chat` (lasso's `chat.ts`) makes chat's tables in lasso's database and runs the
  store, the notifier and the runner's loops.
- `/api/chat/<path>` is the People API (`/v1/<path>` of a standalone chat)
  as lasso's administrator, through `app.person(req, auth, path)`. The
  administrator is one chat person: recorded as `lasso_admin_person` in
  `chat_settings`, found as the one person who owns bots (or named by
  Settings › Server's Administrator in chat, `LASSO_ADMIN_PERSON`, when several do), else made. Lasso calls in on a device
  of theirs labelled `lasso` (`lasso_admin_device`), whose token nobody holds.
- What a bot reaches with its own token (`/relay/v1`, `/bot/v1`,
  `/hooks/jobs/<id>`, `/hooks/bots/<bot>`, and `/mcp` when the bearer is a bot token) is served on
  lasso's local listener and on its bots listener (`LASSO_LISTEN_BOTS`), the
  only port forwarded into a bot's sandbox, which serves nothing else. `/mcp`
  with any other credential is lasso's own agent tools.
- Provisioning (`connectBot`) calls `Chat.inbox`: the bot's inbox, granted to
  the administrator as owner, and a token for its relay.
- The device-token People API (`/v1`) and the Admin API are not served by
  lasso. Both stay in the library (`createApp`, `createAdmin`, `serve`), which
  the tests here run standalone.

## Actions

`actions.ts` holds what a person (`personActions`) and the administrator
(`adminActions`) can do: each a name, a description, the HTTP route, the
query parameters it reads, its body's schema and a plain function. `/v1`,
lasso's `/api/chat` and the Admin API dispatch through these tables and add
nothing of their own, so an MCP tool serving an action does exactly what the
route does. Streams and file bytes are routes of their own in `app.ts`. A new
owner-side operation is a new action, never logic in a handler.

## Commands

From the repository root, in its isb sandbox like everything else: `mise run test`
runs these tests (`bun test packages/chat`, the end-to-end suite building
and spawning the relay) and the relay's `go test`; `mise run check`
typechecks (`packages/chat/tsconfig.json`), lints, gofmts and vets the
relay; `mise run build` writes `dist/lasso-chat-relay-<os>-<arch>` and
`dist/lasso-chat-relay` (linux/amd64). `bun packages/chat/cli/src/main.ts` is the
admin CLI against lasso's database (`LASSO_DATABASE_URL`, else the one
`/etc/lasso.env` names). The tests need a Postgres server:
`LASSO_TEST_DATABASE_URL` (`scripts/sandbox-postgres.sh` starts one in the sandbox).

TypeScript is strict with `exactOptionalPropertyTypes`: an optional field with
no value is omitted, never `undefined` or `""`, in types and on the wire.

## Layout

- `protocol`: every body that crosses an API or a channel tool, as Effect
  `Schema`. `BotTools` maps each channel tool to its Bot API route and input
  schema; `decode` validates untrusted input; `toolInputSchema` derives a
  tool's JSON Schema.
- `server/src`:
  - `db.ts`: the schema, as ordered migrations, every name `chat_…`.
  - `actions.ts`: the person's and the administrator's actions.
  - `ids.ts`: ids, tokens, hashing, text cleaning.
  - `store.ts` (`Store`): people, bots, grants, devices, conversations, messages,
    delivery to the bot, asks, the permission relay, the push outbox, locks.
  - `jobs.ts` (`Jobs`, `store.jobs`), `cron.ts` (the five-field parser and next
    fire), `tz.ts` (wall clocks in IANA zones, from `Intl`).
  - `files.ts` (`Files`, `store.files`): attachments, `sniff`, `safeName`.
  - `push.ts` (`Notifier`, `WebPush`, `encryptPush`): Web Push on WebCrypto.
  - `runner.ts` (`Runner`): the loops, under a lock in the database.
  - `app.ts` (`createApp`: routing, auth, SSE, the long-poll), `admin.ts`
    (`createAdmin`), `serve.ts` (`serve`: a standalone server, which the tests
    start), `main.ts` (env → `serve`).
  - `relay.ts` (`createRelay`): the channel. It answers MCP for a bot's
    session, pumps its events, and asks the relay beside the bot for the three
    local operations; `instructions.ts` is what the bot is told.
  - Depends on `effect` and the protocol package; no HTTP framework, no ORM, no
    push or cron library.
- `../../relay/`: `lasso-chat-relay`, in Go with the standard library only (no
  module is ever added). `relay.go` (stdin to the server, the stream, the
  acks), `ops.go` (the three local operations), `main.go`. Its tests are
  beside it.
- `e2e`: the end-to-end suite. `spawn.ts` builds the relay and runs it with the
  MCP SDK's client standing in for Claude Code; the SDK is a test dependency
  only. Lasso's `packages/server/test/chat.test.ts` runs the same relay
  through lasso's own routing.
- `cli`: `chat`, which connects to the socket lasso serves its database on
  and calls `Store`: whoever can reach that socket (lasso's user alone) is an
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
  To take a topic aside, the person forks the bot into an agent in lasso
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
- A **job** (`j_…`) is a bot's: a name, a prompt, a cron expression, an IANA
  time zone, `enabled`, `next_run`, and optionally a webhook key (`pwh_…`,
  stored as its hash). With a `command` it is a **watch**: the prompt is
  optional, and it has `timeout_seconds`, the one run it may have at a time
  (`run_id`, `run_state` `queued` or `running`), `fail_streak`, and what its
  last run did (`last_status`, `last_exit`, `last_ms`).
- An **attachment** (`att_…`) is a file: a person's upload until a message of
  theirs takes it, or a bot's for one conversation until its reply takes it. Its
  bytes are in `<data dir>/attachments/<id>`.
- A bot is **connected** while its channel polled within the last minute
  (`channel_seen_at`, stamped by every claim).
- `bot_events` is the delivery queue to a bot (`message`, `ask_answered`,
  `ask_expired`, `ask_dropped`, `job`, `permission`); `events` is the
  per-person stream log behind `GET /v1/stream`; `notifications` is the push
  outbox; `push_subscriptions` holds one subscription per device.

Storage is lasso's Postgres database (the server at `LASSO_DATABASE_URL`, `pg.ts`),
in tables named `chat_…` beside lasso's own, plus the attachments directory
(`<lasso state>/attachments`). `migrateChat` runs at every start: `steps` in
`db.ts` is an ordered list, each step applied once in its own transaction and
recorded in `chat_schema_migrations`. Add a step; never edit one. Chat on its
own (`server/src/main.ts`) takes `LASSO_DATABASE_URL` too, and keeps
attachments in `LASSO_CHAT_DATA`.

## Request flow

1. `POST /v1/bots/:bot/messages` stores the message (`queued`), a
   `bot_events` row and a `message` stream event in one transaction, then wakes
   the bot's session.
2. The session's pump (`relay.ts`) **claims** the event. `Store.claim`
   re-reads the person, the grant and the device, builds `meta` from those
   records, mints the message's reply token, and marks the event `claimed` by
   that session (the relay's random id). Every claim also stamps the bot's
   `channel_seen_at`: that is what "connected" means.
3. The server **notifies**: it pushes `notifications/claude/channel` with
   `content` and `meta` down the relay's stream, and the relay writes it to
   Claude Code, which shows the bot a `<channel>` tag. A message's files go
   first: one `write` operation each, whose reported paths are added to `meta`
   (`attachments`, `attachment_1`, …).
4. The relay **acks** the frame (`POST /relay/v1/ack`, naming the event); the
   message reads `delivered`.
5. The bot calls `reply`: Claude Code's `tools/call` goes through the relay to
   `/relay/v1/rpc`. The server has the relay read any files the bot named from
   `.lasso-chat/outbox/` (`read` operations), stores the bot's message and a
   stream event, and wakes the person's stream.

**The relay's wire** (`/relay/v1`, bearer the bot's token,
`Lasso-Chat-Relay-Protocol: 1.0`, `Lasso-Chat-Relay-Session: <id>`):

- `POST /rpc`: one JSON-RPC message from Claude Code. `200` with the JSON-RPC
  answer, or `204` for a notification.
- `GET /stream` (`Last-Event-ID`, and `?ready_ms=` since the first
  `tools/list`): Server-Sent Events. `hello` `{epoch, protocol}`; `message`
  `{rpc, event_id?}`; `op` `{op_id, kind, …}`; `closed` `{reason}`; a comment
  every 15 s.
- `POST /ack` `{id, event_id?}`.
- `GET /ops/<op_id>/data`: the bytes of a file to save. `POST /ops/<op_id>`
  with `Lasso-Chat-Op-Status: ok|error`: a watch's `{run_id, exit_code,
  timed_out, output, ms}`, a write's `{path}`, a read's bytes (and
  `X-Filename`), or `{error}`.

`POST /mcp` with a bot token serves the bot's tools over MCP 2026-07-28.
Send `params._meta` with `io.modelcontextprotocol/protocolVersion` and
`io.modelcontextprotocol/clientCapabilities` on each request, and matching
`MCP-Protocol-Version`, `Mcp-Method` and (for `tools/call`) `Mcp-Name`
headers. Send JSON and accept both JSON and `text/event-stream`. Discovery
(`server/discover`) is optional. There's no MCP session or unsolicited
notification stream. Without a relay, use `/bot/v1` to claim and acknowledge
events; local files and watches need the relay.

The relay carries the same MCP requests on stdio, without HTTP headers.
An omp bot gets its events directly through its extension. The one exception
is Claude Code's stdio channel: Claude Code refuses channel notifications on
modern connections, so that link uses `initialize` and MCP 2025-11-25.
The bot's running harness determines which link it gets.

An event claimed and not acked goes back to the queue when a claim arrives from
another `session` (the relay restarted), or after `leaseMs` (60 s) for the
same one. A final reply also acks its message's event, so an answered message
is never delivered twice. Events of a stopped bot wait in the queue, except a
job's.

`GET /v1/stream` begins at now, or replays after `Last-Event-ID`. Each pass
(every second, or at once on a wake) re-checks the device, sends the person's
new events, and skips events about a bot the person no longer holds. It sends
`: keepalive` every 15 s and ends after 55 minutes with `closed`.

**The runner** (`runner.ts`) ticks every 5 s: it expires asks past their
deadline, tells bots of drops past the undo window, fires due jobs (a watch's as a run for its relay), drops job
events and queued runs of bots that went away, counts a run its relay never
reported on as lost, sweeps uploads nobody used within a day,
announces bots whose channel has gone, flushes the push outbox, and about once
an hour prunes (`Store.prune`) the stream log, closed asks, events the bot took
or never will and pushes that went out, older than `retentionMs` (30 days; 0
keeps everything). Each pass first takes or renews the `runner` row in
`locks`; a process that does not hold it does nothing, and takes over once the
holder's lease (30 s) runs out. Tests start no timer (`runnerTickMs: 0`) and
call `runner.tick()` themselves.

## Invariants

Each has tests under `server/test`, `e2e/test` (through the relay binary),
`relay/*_test.go` or lasso's `packages/server/test/chat.test.ts`. Keep
them when changing the code they name.

- **The token is the only identity.** `Authorization: Bearer` is the one place
  a caller is read from (`bearer` in `app.ts`): no query parameter, no other
  header, no body field. The one exception is lasso's `/api/chat`, where the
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
- **One process runs the loops.** Only the holder of the `runner` lock fires
  jobs; a job is also claimed by the conditional update that moves its
  `next_run`, in the same transaction as the firing (`Jobs.carryOut`), so a
  firing is done whole or not at all. A time found more than ten minutes late
  is skipped (`missed`).
- **A firing goes through `Jobs.dispatch`, under a key that names it**
  (`job-<id>-<next_run>` for a due time). By itself Chat carries it out at
  once; lasso runs it as a durable workflow (`packages/server/src/durable.ts`)
  and sets `Jobs.watcher`, which then sees each watch run to its end in place
  of `sweepRuns`.
- **A job's firings merge and do not pile up.** A firing joins the job's
  `queued` event (`count` goes up); one already handed to the bot is left
  alone. A firing for a bot whose channel has not polled within `jobOfflineMs`
  is refused (`bot_offline`, `last_status: dropped_offline`), and the runner
  drops a job event still waiting for such a bot.
- **The server schedules a watch; the relay runs it.** A due watch gets a
  run (`queueRun`); the session's pump claims it (`claimRun`) and pushes it to
  the bot's relay as a `watch` operation, never as something for the session.
  The relay runs the command and posts the result, which `Jobs.report` settles;
  only the bot whose run it is can, once. Nothing in the server ever executes
  a command, and a bot connected over `/mcp`, with no relay, is handed no run.
- **A watch has one run at a time.** While `run_state` is set, a due time or
  a run-now is refused (`run_in_progress`). A queued run is dropped when the
  bot's channel has been away for `jobOfflineMs`; a run taken and not reported
  within its timeout plus a minute is settled as `lost`, a failure
  (`sweepRuns`, or the watcher's `runDeadline` and `endRun`).
- **What a watch says is decided in `settle`.** Exit 0 with no output delivers
  nothing. Output is appended to the job's one `queued` event under a per-run
  header, never over what waits there (at most 20 runs and 128 KiB; past that
  the oldest go and the event says how many). A failure (non-zero exit,
  timeout, lost) is delivered at the 1st, 2nd, 4th, 8th… in a row
  (`fail_streak`), and the first success after one delivers a recovery notice.
  The output is cleaned, sits in a fence with a random nonce under Chat's
  own headers, and passes `neutralizeBody`; `meta` says `watch="true"`.
- **A watch's command gets a minimal environment and a bounded life.** `sh -c`
  in the bot's folder, stdin closed, `PATH`, `HOME`, `LANG`, `TZ`,
  `LASSO_JOB` and `LASSO_BOT` only (`commandEnv` in `relay/ops.go`: never the
  bot's token or anything else the relay holds), its own process group, killed
  as a group at the timeout (TERM, then KILL a second later), output cut at
  64 KiB with a marker. A child it leaves running does not hold the run open.
- **A bot touches only its own jobs.** `job_*` take the bot from its token; a
  job is looked up by `bot_id` and id or name. A bot cannot read a webhook key.
- **A webhook's body is data.** `/hooks/jobs/<id>` is authenticated by the
  job's own key alone (`pwh_…`, stored as SHA-256); a wrong key, an unknown job
  and a webhook that is off are one `401`. The body follows the job's prompt
  inside a fence with a random nonce, under a line that says it is not from
  Chat or the owner, and passes `neutralizeBody`.
- **The permission relay is opt-in per bot and its asks are the owner's
  alone.** A session's `initialize` declares `claude/channel/permission` only when
  the bot's relay is on at that moment; the server refuses
  `permission_request` when it is off. The ask goes to the bot's one owner (no
  owner, or several: refused), is hidden from every other grant (`ASK_VISIBLE`
  in `personAsk` and `listAsks`), takes only `allow` or `deny`, and its verdict
  is delivered only if the answerer is still the owner and the relay still on.
  It expires after `permissionTtlMs` and when the bot calls any tool
  (`expirePermissionAsks`). Only the administrator turns the relay on
  (`chat bot relay`, or the Admin API); `PATCH /v1/bots/:name` can only turn
  it off. What
  Claude Code says of the call is cleaned and cut, and shown as its text.
- **A file is what its bytes are.** `sniff` reads magic bytes and nothing
  else: only PNG, JPEG, GIF and WebP are images; text (SVG and HTML included)
  is `text/plain`. Downloads carry that type, `nosniff`, a sandbox CSP, and
  `attachment` disposition for everything but images. Size is capped while the
  body is read, and each person has a quota in bytes and files.
- **The relay does three things where the bot lives, and no other.**
  `operate` in `relay/relay.go` knows `watch`, `write` and `read`; any other
  kind is answered with an error and nothing is done. `write` saves only under
  `.lasso-chat/inbox/<message_id>/` (`inboxFile`) and `read` opens only inside
  `.lasso-chat/outbox/` (`outboxFile`): both resolve every symlink and refuse a
  path that lands elsewhere, a message id that is not one, and a folder that
  is a link; an incoming file never overwrites (`O_EXCL`) and one that did not
  arrive whole is removed. The server also checks that the path a `write`
  reports is inside that message's folder before it tells the bot.
- **The server defines the tools.** `relay.ts` answers discovery, `tools/list`
  and `tools/call` and supplies the instructions. The relay passes messages,
  runs the three operations and caches discovery and the tool list while
  the server is away.
- **Frames are numbered, acknowledged and never repeated.** Each thing pushed
  to a relay has an id, `<epoch>:<seq>`: the epoch names the server process,
  the sequence the session's frames. The relay passes over a frame at or
  below the last it handled, sends its cursor (`Last-Event-ID`) when it
  reconnects, and acknowledges each frame after handling it: a message after
  writing it to Claude Code. An event's ack names the event (`event_id`), so
  it holds across a server restart, and an ack that did not get through is
  sent before the stream is opened again. An event is `acked` in the store
  only by that ack. A session the server process has not seen before has its
  unconfirmed claims put back (`releaseClaims`) when its stream opens.
- **One session per bot is handed its events.** The newest stream for a bot
  takes over (`holders`); the session it replaced is told (`closed`,
  `replaced`), its unconfirmed events are queued again by the next claim, and
  it asks again only after 30 s. Any session with the bot's token may still
  call tools.
- **Only the bot's own terminal holds its events.** The relay names its
  terminal (`Lasso-Chat-Relay-Terminal`, its `$HC_TERMINAL_ID`), and lasso
  says which terminal the bot runs in (`botTerminal`). A relay in another
  terminal, or in none (a session started over ssh), is a second Claude Code
  session in the bot's folder, such as a fork started by hand: it loaded the
  bot's .mcp.json, relay and all, but not its channel, so what it was handed
  would be acked and never seen. Its stream is closed with `not_bot_session`
  before it can take over. While lasso cannot tell where the bot runs
  (herdr-core not reached yet) it is closed with `terminal_unknown` and the
  relay asks again in 3 s. A relay older than protocol 1.1 names no terminal
  and is let through, as is any relay of a bot that runs in no terminal lasso
  knows. A `claude -p` the bot runs inside its own terminal shares its
  terminal and is not told apart. The check is on the relay's stream only,
  not the Bot API's claim.
- **What the bot's other servers push reaches it once.** `POST
  /hooks/bots/<bot>` with the bot's token takes `{content, source, id, meta}`
  from its Gmail, Mattermost or hotline server and queues an `external`
  event, unique on `(bot, source, id)`: every session that loaded the server
  pushes the same event, the first is `queued` and the rest are `duplicate`.
  The session sees it as `event="external" origin="<source>"` with the
  server's meta beside it; a meta key chat's own events use (`is_owner`,
  `reply_token`, `person` and the rest), or `source`, which names the channel, is
  kept as `src_<key>`. An id must
  stay unique for its source for good: one used again within the 30 days the
  row is kept is answered `duplicate` and never delivered.
- **A relay of another major protocol is refused where the bot can read it.**
  `Lasso-Chat-Relay-Protocol` is `major.minor` (`RELAY_PROTOCOL` in `relay.ts`,
  `protocol` in `relay/relay.go`). The same major is accepted whatever the
  minor. Another major still gets discovery and the tool list, every
  `tools/call` answers that the relay (or the server) needs updating, and its
  stream is closed with `too_old`: it is handed nothing.
- **The relay keeps the session alive when the server is away.** `handle`
  answers `server/discover` (`initialize` for Claude channels) and `tools/list`
  from its cache, a `tools/call` with an
  `isError` result saying Chat is not reachable (tried once, never retried:
  a reply must not be sent twice), and anything else with a JSON-RPC error.
  The stream reconnects after 0.5 s, doubling to 10 s. It exits when stdin
  closes. It logs to stderr only, never a token or a body.
- **A push endpoint is a capability.** It is accepted only as the https URL of
  a named public host, never returned by any route, never logged, and deleted
  only when its push service answers 404 or 410. The VAPID key is made once
  and kept in `settings`. Only `money`, `people` and `permission` asks push,
  and a bot's final reply when the person has no stream open (`Store.presence`,
  set by `createApp`). A push made during quiet hours waits for their end;
  what stands is re-read when it is sent (the grant, the ask still open).
- **Tokens are shown once and stored as SHA-256 only**: device, bot, reply,
  webhook and admin tokens alike, looked up by hash. Nothing returns or logs one
  afterwards; the server logs nothing of requests at all, and the relay
  writes only to stderr and never the token.
- **Text that frames is cleaned.** Every `meta` value passes `cleanAttr` (no
  `<`, `>`, `"`, backslash, backtick, control or invisible characters), names
  holding such characters are refused when made, and a body string that reads
  as a `<channel>` tag has its `<` replaced (`neutralizeBody`). The channel
  also drops any `meta` key that is not letters, digits and underscores.
- **The channel's tools are always loaded.** Each carries
  `_meta: {"anthropic/alwaysLoad": true}`. Claude Code otherwise defers MCP
  tools behind its tool search, and a bot whose `reply` is deferred answers in
  its terminal, where nobody reads it. The instructions open with the same
  rule for that reason. A tool with no input still declares
  `type: "object"`: an MCP client rejects the whole list otherwise.
- **A session's first event waits.** Claude Code shows nothing of a channel
  event that reaches it in the first moments of a session and gives no
  receipt, so the pump starts `settleMs` (`settleMs`, 3 s) after
  the session's first `tools/list` (the relay tells a restarted server how
  long ago that was). A bot is connected from the moment its stream opens.
- **The Admin API is a door of its own.** Lasso never serves it: its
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
  `imported_from`, and refuses a lasso that holds chat people or bots of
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
- **Loopback only.** `serve` refuses a hostname that is not loopback, as lasso's listeners do.

## Out of scope

Voice, bridges to other chat systems, pairing codes, snoozing an ask, rate
limits and push transports other than Web Push are not part of chat. Its UI
is lasso's.
