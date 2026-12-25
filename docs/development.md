# Developing throne

How the repository is laid out, how to work on it, how it deploys and every setting.

**Chat**, the bot inbox (people, conversations, asks, jobs and watches, the Claude
Code channel), is part of throne: it runs in throne's process, on throne's
database (`packages/chat/README.md`). The **MCP gateway** runs in the
same process and uses throne's listeners and database. It serves the upstreams
granted to each caller.

## Layout

- `packages/protocol`: the wire types the server and the UI share, as Effect Schemas.
  `notice.ts` is what throne notifies the person of and in which words, for the
  server's Web Push and APNs and the desktop app alike.
- `desktop`: the desktop app (Tauri 2, Rust in `src-tauri`), a window on a
  throne server; see [The desktop app](#the-desktop-app).
- `mobile`: the iPhone app (Capacitor, Swift in `ios/App/App`), the same window
  on a phone, shipped through TestFlight; see [The iPhone app](#the-iphone-app).
- `packages/server`: a Bun server on the host, where herdr-core's socket is. It
  uses the Claude Agent SDK for agents on API credits and the MCP SDK for
  upstream OAuth.
  - `hc.ts`, `fleet.ts`: herdr-core's framed protocol and the live list of terminals.
  - `main.ts`: the listeners and routes. `guard.ts` refuses unknown hosts and
    cross-site requests first; `access.ts` verifies Cloudflare Access on the
    listener a tunnel points at.
  - Throne ships one program, and `main.ts` also runs its commands: `throne
    secret` (`secret-cli.ts`), `throne ask` and `throne ask wait`
    (`ask-cli.ts`), `throne pane` (the panes skill's canvas,
    `mod/skills/panes/src/pane.ts`, built in), `throne mcp` (`mcp-cli.ts`, an
    MCP server's tools as a command line, this throne's own `/mcp` unless
    `--url` names another), and `throne tap`, `throne llm` and `throne sdk-run`
    for the units and SDK agents. `throne-ask` and `throne-ask-wait` are links
    to the binary: it runs as the command a link is named for, which it reads
    from `process.argv0` (`process.execPath` resolves the link, and
    `process.argv[0]` is `bun`).
  - `launch.ts`: sessions start from the person's interactive login shell, so
    they have the environment of a terminal the person opened.
  - `checkouts.ts`: an agent's own git worktree, removed only when it holds nothing.
  - Child agents and forks (`create_agent` in `api.ts`): an agent started
    under another nests under it in the sidebar by throne's `throne.parent`
    label (an agent's address, with `throne.parentMs` saying when it started
    since an address can be reused, or `bot:<name>` under a bot, whose
    terminal changes with each restart). The sidebar nests two levels: a bot
    or top-level agent, the agents working for it, and theirs. `move_agent`
    changes an agent's parent after it started. `fork: true` starts it from a copy
    of its parent's session, found as the Chat finds it
    (`terminalSession`): Claude Code runs `--resume <id> --fork-session
    --session-id <new>`, which finds the session whatever folder it was in
    and keeps the fork in the new agent's own; omp runs `--fork <session
    file>`, which copies it into a new session of the new agent's folder. An
    API-credits agent is refused. The fork runs on its parent's harness and
    machine, in its folder unless one is given (or a worktree of its
    repository), and its first turn says it is a fork. `throne.forkOf`,
    `throne.forkFrom` and (Claude Code) `throne.forkSession` record the
    session, its terminal and the fork's own session; `list_agents` and
    `get_agent` show them as `fork`. The mod passes a bot's own terminal as
    caller only for a fork, so a bot's fork nests under the bot. A fork in a
    bot's folder is an agent, not the bot: the servers of the bot's
    `.mcp.json` (its chat, its tokens) are off for it (`disabledMcpjsonServers`).
  - `actions.ts`, `api.ts`: every `/api` route as an action with one schema,
    served both as the route and as an MCP tool on `/mcp` (`mcp.ts`); chat's
    person actions are tools too.
  - `agent-asks.ts`, `agent-asks-http.ts`: agents' asks, throne's own (a bot's
    ask is chat's): a question any agent puts to the person, in the same Inbox
    and on the same cards as a bot's, with its title and a link to it. The asker
    is the terminal the mod names in `X-Throne-Terminal`, never an argument. An option may carry a `url` (agents' and bots' asks
    alike): one rule, `askUrlOf` in `packages/protocol/src/askurl.ts`, lets
    through sms:, tel:, mailto: and https: up to 4096 characters, on the server
    when an ask is filed and in the UI before it draws a link. The card draws
    such an option as a link that opens it, and the press answers the ask with
    that option too (a `keepalive` request, so leaving for Messages loses
    nothing); `get_ask` then reports the `url`. Throne records whether each settlement has reached its
    agent, and three things hand it over, whichever is first: throne's own push
    (`ask-delivery.ts`), a pull, or the agent reading its ask. The pulls are
    `GET /api/agent-asks/<id>/wait` and `GET
    /api/agent-asks/wait?terminal=&undelivered=1`, which hold up to 50 s
    and answer one line per ask settled and not yet delivered;
    `throne ask wait` (`ask-cli.ts`; on agents' PATH as `throne-ask-wait`, a
    link to throne) loops on them and acknowledges each line it printed (`POST
    /api/agent-asks/<id>/ack`). An unacknowledged line is handed out again
    after 15 s, so a wait that is stopped and started loses nothing. `ask_user`, `get_ask`, `withdraw_ask` and
    `list_my_asks` are the mod's session tools and, asked as claude.ai, `/mcp`
    tools too; they reach only the caller's own asks. The person's side is on
    `/mcp` too (`inboxAskTools`): `agent_ask_list` lists every agent's asks as the
    Inbox holds them, and `agent_ask_answer`, `agent_ask_drop` and
    `agent_ask_reopen` settle them as the Inbox does. Bots' asks are chat's
    (`chat_ask_list`); the Inbox shows both, with blocked agents' dialogs and
    bots that are down. A dismissal reads open to the agent until its undo has run out.
    `GET /api/agent-asks/mine/open` lists what the person can answer from the
    asker's own session, with each ask's options: its open asks, and for a
    terminal that runs a bot that bot's open chat asks too. The mod's `/asks`
    draws them in a pane and answers through the person's routes.
    A session on another machine does not reach throne's loopback: its mod
    files its dialogs' asks through the person's throne connector, on `/mcp`,
    naming the session (`session: {id, title}`) and the dialog (`dialog:
    question | permission`), and the asker is that session.
    When an agent's model picks the connector's copy of a tool the mod has
    (`ask_user`, `open_page`, a Docs tool), the mod's own answers it
    (`onConnectorCopy`). With no throne on the machine the mod adds `session` to
    a new ask, and throne files it as the terminal running that session
    (`withTerminal`), so it opens beside that agent and its answer is typed there.
  - `chat-queue.ts`: what the person sends from an agent's chat while it
    works. Throne holds it (`queue_message`, kept in throne's database) and the chat
    shows it as Queued, with Edit (back into the box) and Remove
    (`unqueue_message`), until the agent takes it: the throne mod at the
    agent's next step (`POST /api/chat-queue/mine/take`, by its
    `X-Throne-Terminal`), entered into the running turn as the person's words,
    or, with no mod (another harness), throne types it in once the agent is
    idle, by the throne holding the runner lease. A turn that ended with a
    subagent or a shell still running counts as idle: herdr-core says
    "N shells still running" for shells; for a subagent, chat sends directly
    when the last main record is `turn_duration`. While a queue waits, the
    server looks back past background records every 3 seconds for that same
    marker. The mod also reports the end of a turn and the start of the next
    (`POST /api/chat-queue/mine/turn`). Both signals are used only for
    delivery, never as status. Chat sends directly to Agent SDK agents,
    agents on another machine and omp. Even while omp waits on a job it
    takes steering input. Throne drains older queued messages in order
    without waiting for omp to go idle.
  - `ask-orphans.ts`: an agent's open asks leave the Inbox once its terminal
    has been out of the fleet for 30 s and its session runs in no live
    terminal, however the terminal went (throne's own close and archive withdraw
    them at once). Another machine's asks are judged only while that machine
    has terminals in the fleet.
  - `ask-delivery.ts`: the push. When an ask an agent filed with `ask_user` is
    settled, throne types one line into the terminal running the session that
    asked, through herdr-core's `terminal.send`: `[throne inbox] <ask_id>
    answered <choice> <text>` (or `dismissed`, `expired`), the line
    `throne-ask-wait` prints behind throne's mark, so the agent needs no Monitor.
    The target is found by the Claude Code session, not the address: a resumed
    agent's new terminal and a terminal on another machine are found, and a
    terminal that no longer runs that session (a shell, another agent) is
    never typed into. An omp import can receive an outstanding answer when
    its Claude source matches and the imported tool history contains the ask.
    A live original takes precedence; ambiguous imports wait.
    It waits while the terminal is blocked on a dialog, and
    herdr-core holds the line while a person is typing there. Claude Code and
    omp sessions are typed into (Claude Code queues a line typed mid-turn and
    reads it at its next step; omp reads it at once and puts the command it was
    running in the background), by the throne holding the runner lease. A local
    omp agent's `ask` tool mirrors supported forms as hook asks; it takes the
    first answer from the Inbox or the terminal, without typing a second
    message. Native omp plan reviews also appear in the Inbox, the Asks pane
    and Chat. Pick an enabled approval option or write what to change. Answering
    in the terminal closes the ask; dismissing the ask leaves the terminal review open.
    If an older omp session cannot send the review, a blocking card still shows
    the plan when available. Answer that card in the agent's terminal.
    For asynchronous questions it uses `throne ask` (`ask-cli.ts`; on agents'
    PATH as `throne-ask`, beside `throne-ask-wait`), a command any harness can run, which files as its
    `$HC_TERMINAL_ID` alone (a form to `POST /api/agent-asks/mine` with
    `X-Throne-Terminal`, where `option` is a label and `option_url` is
    `<label>=<link>`; `ask_user` on the local `/mcp` with that header does
    the same) and throne reads which session its terminal runs. Access MCP
    calls that name no session stay pull-only, even after `whoami`: use
    `get_ask` for those.
    An omp agent
    throne starts on its own machine is told of the command in its system
    prompt (`harness.ts` `askCommandNote`). A bot may use it too: the ask is
    then its terminal's, in the Inbox, not one in its chat.
    An asker
    with no terminal (claude.ai, a session outside herdr-core), a hook's mirror
    of a dialog and a settlement older than a week are left to a pull. What is
    owed is in the database, so it goes on after a restart; a send throne died
    in the middle of is typed again, the one case an agent may read a line
    twice. Settings › Notifications' Type answers into terminals (`THRONE_ASK_PUSH`)
    turns the push off.
  - `bots.ts`, `folder.ts`: bots and the supervisor that keeps them running;
    a bot's folder on whichever machine it runs (here, or another machine
    herdr-core reaches over ssh, through its `machine.exec`).
  - `dev-channels.ts`: development channels, MCP servers that push events
    into a Claude Code session. Bots launch with their channels; agents take
    none (throne reaches an agent through its terminal: `send_agent`,
    `queue_message`). An agent whose labels name channels
    (`throne.devChannels`, a JSON list, and `throne.mcpConfig`) shows them in
    `list_agents` and `get_agent` as `channels` and `mcp_config`, and
    `resume_agent` and `resume_archived` launch it with them again. Each entry
    is its own `--dangerously-load-development-channels=<entry>`: the flag is
    variadic, and its spaced form would swallow the prompt after it. Claude
    Code opens a warning for a development channel that reports no status to
    herdr-core, so throne answers it (Enter on "I am using this for local
    development") in the terminals it started with channels, and nowhere else.
    A bot whose channels push through throne (`pushViaThrone`, Settings ›
    Channels and tools) starts with `THRONE_URL` (throne's own address for the
    bot's machine, never one read from a file), `THRONE_BOT` and
    `THRONE_CHANNEL_TOKEN` (its throne-chat token) in its environment: its channel
    servers that read them POST each event to `/hooks/bots/<bot>`, and throne
    types it into the bot's own terminal once, as a `[chat external …]` line,
    never to a second session in its folder. A server that does not read them keeps
    notifying as a channel. It is handed them only while its `.mcp.json` has
    a throne-chat entry. The token is then in the session's environment,
    where every process it starts can read it, as each could already read it
    in the bot's `.mcp.json`. At each such launch throne takes those three keys
    out of every server entry of the MCP files its harness reads
    (`channel-push.ts`: `.mcp.json`, and for omp `.omp/mcp.json` and
    `.omp/.mcp.json` first), and logs each one it took: an entry that pins
    its own wins over the session's and keeps pushing where throne once was.
    A channel server also checks in on the same address, a body of
    `{source, beat: {pid, pending, oldest_ms}}` (each of `beat`'s fields
    optional) as it starts and every minute (`chat_channel_seen`), which
    `channel-watch.ts` reads (Bot alerts).
  - Chat's `bot-door.ts`, `bot-place.ts`, `bot-permissions.ts`: each event is
    typed into the bot's terminal as one line, which starts with throne's mark;
    Claude Code may hand its model several queued lines as one prompt, so a
    mark is throne's at the start of a line. Before every start and restart
    `refreshChat` (`provision.ts`) writes the bot's `throne-chat` entry as
    HTTP, keeping its token, and the terminal is labelled `throne.chat=lines`;
    a session without the label is typed nothing and its events stay queued.
    An owner's permission verdict is claimed before everything else, since its
    dialog is what keeps the rest from being typed. A body that cannot be saved
    under `.throne-chat/inbox/` waits alone, the bot is told once
    (`[chat not_saved …]`), and later events pass it. A dialog is filed once,
    under one id while it is up, and pressed only while the same command is on
    screen. Files go to and from a bot's folder 6 MiB at a time, herdr-core's
    `machine.exec` taking 8 MiB.
  - `omp-bots.ts`: a bot whose `harness` is `omp` (this machine only) runs
    omp with throne's omp extension (`omp-extension.js`), its model,
    `--only-mcp` naming its `.mcp.json`'s servers when `ownMcpOnly`, its
    `--effort` as `--thinking` and `--permission-mode bypassPermissions` as
    `--auto-approve`, and the overlay `~/.throne/omp/bot.yml`
    (`mcp.shared: false`, `mcp.idleStopMinutes: 30000`): omp otherwise stops
    a server it has not called for five minutes, and a channel server stopped
    so hears nothing more. omp shows a session nothing an MCP server notifies,
    so its channel servers always push through throne, and chat hands
    each event, as the same line it types into a Claude Code bot's terminal, to the
    extension in the bot's own terminal (`POST /channel` on its socket),
    which takes it as a user turn (`deliverAs: "aside"`). An idle omp's
    `sendUserMessage` settles only when its turn ends, so the extension marks
    the event taken first and answers once omp has not refused it within
    1.5 s; a resend of it is answered as taken and not shown again. One not
    taken goes back to the queue ahead of later ones (chat's `bot-door.ts`;
    `reach` in `main.ts` picks the extension), which follows the program the bot's terminal runs (its
    `throne.harness` label), not a harness saved since. An omp bot always
    runs its own session (`omp_session`: `--resume <file>`, else
    `--session-id <id>`), never the folder's newest. Its first omp start
    after Claude Code imports the folder's Claude Code session (the one a
    restart names, else the newest, from `CLAUDE_CONFIG_DIR` in its store
    when set) with `omp session import-claude`; a bot back on Claude Code
    drops its omp session, so a later move brings that conversation over.
  - `fnox.ts`, `botmcp.ts`: a bot's environment, its folder's fnox store (its
    own age key, values on stdin, the session under `fnox exec`); its MCP
    servers, its `.mcp.json`, where a credential for a direct connection is a
    `${NAME}` of its store. Throne manages its own tokens and the entries for
    [gateway grants](#harness-configuration).
  - `sdk/`: agents on the Claude Agent SDK, billed to the plan's monthly API
    credits through the Claude API key (Settings › Models › Claude API, a
    reference resolved at launch and handed to the runner in a 0600 file it
    reads once; the plan's login is never offered, and a session reporting any
    key source but `ANTHROPIC_API_KEY` stops). `runner.ts` is `throne sdk-run
    <dir>`, run in the agent's own terminal: it writes every SDK message,
    partial ones included, to `events.jsonl` (`read_sdk_stream`, which the
    Chat view polls to draw the reply as it is written), takes follow-ups and
    interrupts on `control.sock`, and keeps each turn's cost in `spend.jsonl`.
    `credits.ts` computes what remains of the month's grant (`get_credits`):
    no Anthropic API gives the balance, so it is the grant less throne's own
    agents' spend this cycle (or the organization's, from the Admin API's
    cost report, where an Admin key may read it).
  - `profiles.ts`: model profiles, each a named set of environment variables
    an agent or bot that names it starts with (`ANTHROPIC_BASE_URL` from its
    endpoint: throne's model gateway, Claude Code's own, or a URL;
    `ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_OPUS/SONNET/HAIKU_MODEL`,
    `CLAUDE_CODE_SUBAGENT_MODEL`, `ANTHROPIC_AUTH_TOKEN` from a reference or
    a token saved in Settings, and more). Without a profile, Claude Code uses
    the person's subscription unless they pick a gateway model on this machine.
    That choice sets every model slot for this session. Tools `list_profiles`,
    `set_profile`, `delete_profile`.
  - `agent-mcp.ts`: the `--mcp-config` file a local Claude Code agent is
    started or resumed with, its gateway servers (0600, under
    `THRONE_STATE_DIR/agent-mcp`, pruned after a week).
  - `stale-browser-entries.ts`: takes the `/cdp/b/` MCP servers throne 10.37
    and earlier wrote out of a bot's `.mcp.json` as it starts.
  - `llm/`: throne's model gateway at `/llm/` on the local listener, for
    `<provider>/<model>` ids: saved providers (OpenAI chat or Anthropic
    format, keys by reference) and `codex`, found when this machine's Codex
    keeps a ChatGPT login (`~/.codex/auth.json`). Its models (`codex/<slug>`,
    from Codex's own list) are asked of ChatGPT's Codex backend as Codex CLI
    asks them and count against the plan's Codex allowance; throne reads
    Codex's token fresh each time and refreshes it only once it has expired,
    under Codex's `auth.lock`. A session with no throne on its machine (Claude
    Code in the cloud) reaches the gateway as the admin through `/mcp`:
    `model_gateway` (`llm/relay.ts`) carries one request of the mod's, waited
    for in short calls so a tunnel never cuts a slow model, and answers it whole.
    An Anthropic-format provider gets auto mode's server-side check as Claude
    Code sends it (`anthropic-beta`, `safeguards`) and returns
    `safeguard_results` untouched. A translated model cannot carry that
    check, so `gateway-mode.ts` starts its sessions in bypass permissions
    mode: no auto mode notice holds them. A dialog herdr-core names no kind for takes Enter or Esc from
    its card (`press_dialog_key`); a permission or a question never does.
  - `llm-service.ts`: the same gateway in its own process, `throne llm`,
    under `throne-llm.service`, on `127.0.0.1:8381` (`THRONE_LLM_PORT`), so a
    throne restart or deploy never cuts a model's reply off. It reads the
    database and settings beside throne, as a dev server does, and runs
    throne's local guard on every request. Throne checks its `/healthz` every
    5 s, which names the database it reads; while it answers with throne's own, a session started or resumed
    on this machine on a gateway model gets its address as
    `ANTHROPIC_BASE_URL`, and every local agent gets it as `THRONE_LLM_URL`,
    where the mod sends a routed subagent's model (an Astra reviewer),
    and sends it to throne's own `/llm` when its `/healthz` does not answer
    just before; a request is sent once, never again after a failure. Without the
    unit, sessions use throne's own `/llm` as before. A deploy
    restarts it only when the sum of its bundle (`dist/llm-service.js`) or
    of `/etc/throne.env` changed (the stack's `restartOn`, Deploying).
  - Every gateway provider but the Claude subscription offers automatic
    subagents: `/api/subagents` offers each available model as
    `throne:<provider>-<model>`, including later additions.
    `set_subagent_provider` switches a provider off (or back on). Entries in
    `models.json` win by name or model.
  - `omp-live.ts`: for local Oh My Pi agents, throne supplies an extension
    with `--extension`, without changing the person's extensions. The agent
    serves its session path and the current reply over a private Unix socket.
    Chat reads it through `read_sdk_stream` until the transcript takes over.
    The extension also takes the chat's queue between steps
    (`POST /api/chat-queue/mine/take`), as the mod does for Claude Code, and
    says when its turn begins and ends (`/api/chat-queue/mine/turn`).
    Older agents and other machines still use the terminal's session breadcrumb
    or the JSONL file in its working directory's bucket.
  - `tap.ts`, `tap-proxy.ts`, `tap-client.ts`: the tap (README, "Streaming
    Chat: the tap", says what it does for a user), so a Claude Code
    agent's Chat streams its reply as it is written (its transcript has a
    message only once it is whole). `throne tap` is its own process under
    `throne-tap.service`: a proxy on `127.0.0.1:8380` (`THRONE_TAP_PORT`) that
    decrypts CONNECTs to `api.anthropic.com`, with a certificate from
    throne's own authority (name-constrained to that host; kept in
    `THRONE_STATE_DIR/tap`), and to the hosts a secret is sent to (Sending a
    secret to a host, below), masks every secret in what a session sends its
    model (Secrets, below), and tunnels every other host unread. A Claude
    Code agent started or resumed on this machine while the tap answers on
    `tap.sock`, and a bot started on this machine, gets `HTTPS_PROXY`,
    `NO_PROXY` (loopback) and `NODE_EXTRA_CA_CERTS` (`tap-client.ts`
    `tapEnv`), and the label `throne.tap`; its base URL stays Anthropic's,
    which Remote Control needs. A bot whose profile or fnox store sets
    `ANTHROPIC_BASE_URL`, or whose store sets one of the tap's variables
    (which `fnox exec` would put over throne's), goes out directly. The tap keeps each session's
    main thread (`x-claude-code-request-class: main`) as stream events,
    which `read_sdk_stream` serves, with the model, effort
    (`output_config.effort`) and context window (a `context-1m` beta) its
    latest turn asked for, which the Chat shows under its composer beside how
    full the context is (`domain/session.ts`; picking another sends Claude
    Code's own `/model` or `/effort`); nothing else of a request is kept. Every
    process the agent runs goes out through it, so a deploy
    restarts it only when its own code changed, and `THRONE_TAP=0` in throne's
    environment starts agents without it.
  - `store.ts`, `schema.ts`, chat's `pg.ts` and `db.ts`: throne's database,
    the Postgres server at `THRONE_DATABASE_URL` (its password in
    `~/.pgpass`, which pg.ts reads, not in the URL); throne refuses to start
    without it. On titan that server is the isb database `lasso-db`, which
    the Alchemy stack declares (Deploying, below). The throne that runs the
    loops holds an advisory lock there for as long as it runs, so a second
    one is refused, and exits should the lock's connection end (a Postgres
    restart) to take it again on its next start; a dev server and
    `throne-chat` connect to the same URL. Every transaction is SERIALIZABLE,
    and one Postgres refuses for a conflict (40001, 40P01) is run again from
    its start, so a transaction body holds database work only: what tells
    others of a write goes in `Db.afterCommit`, which runs once, after the
    commit. A statement on its own runs in a transaction of its own, so it
    is SERIALIZABLE too. Inserts into `chat_messages` and `chat_events`,
    which readers page by their sequence numbers, take one transaction lock
    first, so those numbers commit in order. `Db.tx` carries its connection
    in AsyncLocalStorage, so every query made inside it joins it. `?`
    placeholders are numbered for Postgres, and integers and truths come
    back as numbers, as SQLite gave them. Backups are the server's own. A
    state folder holding `pg/`, the PGlite database throne 10.0 to 10.0.2
    could keep, makes the owner refuse to start until it is moved aside.
    `schema.ts` (throne's tables) and `db.ts` (chat's, `chat_…`) are ordered
    steps, each applied once at the owner's start; a new step is appended.
    The tests run on the Postgres `THRONE_TEST_DATABASE_URL` names
    (`infra/verify/postgres.ts` starts one in the sandbox), each on a
    database of its own copied from one template.
  - `sqlite-import.ts`: a `lasso.db` (SQLite, throne 9.42 or later) in the
    state folder is copied in once, on the owner's first start, in one
    transaction; `kv`'s `imported_from_sqlite` records it, and `lasso.db`
    is left as it was, so the release before still runs on it. Its
    modification times and a digest of its rows are recorded too: when the
    rows changed (that release ran on it again), the owner refuses to start
    and says what to move aside, rather than go on without what was written
    there.
  - `durable.ts`: durable work on DBOS (`effect-dbos`), in the owner only:
    in throne's database (schema `dbos`), woken by Postgres's notifications.
    Each run of one of throne's jobs, a bot's job among them, is a
    `job-run` workflow (Jobs, below), so one begun before a crash is
    finished after it, once; the daily Claude Code updates are a DBOS
    schedule in the setting's zone. DBOS's application version is fixed,
    not throne's release, so a deploy recovers the runs the last one left.
    Should DBOS not start, the updates run on a minute timer. `scripts/compile-server.ts` builds the binary without
    the logging and tracing packages DBOS loads only when they are on.
  - `server-settings.ts`, `api-server-settings.ts`: throne's own settings in
    throne's database, changed in Settings, and how they come in from the environment
    (Settings, below).
  - `agent-secrets.ts`, `api-agent-secrets.ts`, `network-secrets.ts`, `tap-inject.ts`:
    the secrets, and what the tap is handed of them (Secrets, below).
  - `secrets.ts`: throne's own secrets: one typed into Settings is kept in
    the database's `secrets` table, read only where it is used and never served;
    a reference (`op://…`, `env:NAME`) is resolved when it is used.
  - `calendar.ts`, `api-calendar.ts`: the next meeting on Now, read from the
    CalDAV calendar set up in Settings › Connections › Calendar (its address and login in
    throne's database, its password in the `secrets` table) with a REPORT (the server expands
    repeating events) at most once a minute; all-day, cancelled and declined
    events are left out. With none set up, Now counts what needs the person.
  - `naming.ts`: new agents and terminals named from their prompt or command,
    by a gateway model or `claude -p` with no tools, in the background.
  - `parked.ts`, `changes.ts`, `projects.ts`, `models.ts`: parking and seen
    marks, a folder's changes, the project list, and the model settings the
    mod reads.
  - `api-terminals.ts`, `transcript.ts`, `dialogs.ts`: plain terminals and
    an agent's child terminals, an agent's session as its transcript (found from Claude Code's
    `~/.claude/sessions/<pid>.json`, read through herdr-core on its machine),
    sending, interrupting (and then clearing the prompt Claude Code puts
    back in its input, which a Chat never shows), and answering its dialogs
    with keys
    (`docs/spikes/dialog-keys.md`); a dialog's questions on the fleet.
  - `pages.ts`: `open_page`, `send_page`, `page_events` and `page_state`.
    A `p:<id>` tab keeps its source, title, opening terminal and event rules
    in the pane's UI state. `/api/pages/<page>/<id>` serves an HTML file or
    a folder's `index.html` from the agent's machine under a CSP sandbox without
    `allow-same-origin`. An https address loads in the person's browser with
    its own origin. The UI (`PageView.ts`) never frames throne's origin that way.
  - `page-assets.ts`: the folder's version and the capability in its asset
    URLs (`/~<token>/index.html` and its siblings). The token derives from a
    stored HMAC key, pane and page ids and a nonce kept while the tab is open.
    Closing and reopening the tab rotates it. After a restart the shell's
    first HEAD poll activates the same URL. Polls and asset reads renew it
    for 30 minutes.
  - `page-bridge.js`: `window.throne` (`state`, `emit`, `on`, `forward`),
    injected into file and folder documents and served at `/api/pages/bridge.js`.
    The `hello` message includes `viewer.role` and an optional display-only `viewer.name`
    (trimmed to 120 characters). `/api/pages/viewer` uses the event caller's email or
    `owner` for file and folder Pages. Address Pages receive only the role.
    The Worker supplies a signed-in guest's email and omits anonymous names.
    Event attribution comes from the authenticated request or socket.
    The UI's `agent/page-bridge.ts` matches `postMessage` to a frame, orders
    state requests per frame and posts to `/api/pages/<page>/<id>/state` or
    `/api/pages/<page>/<id>/events`. `await throne.emit(name, data)` resolves to
    `{accepted: true}` on local or edge acceptance, or `{accepted: false, reason}`
    (`undeclared`, `no-page`, `too-large`, `rate-limited`, `offline` or `timeout` after
    15 seconds). The same timeout applies to emits queued during a share reconnect.
    The shell correlates `event.result` with the sending frame and request.
    Forwarded DOM events omit the request id and get no reply.
  - `page-messages.ts`: messages and state changes on the Files stream.
    For a value over 16 KiB, the stream announces the key and revision.
    Shells showing the page fetch the value and skip a mismatched revision.
    If the next write won't fit in the 256 KiB queue, the server closes the
    stream and EventSource reconnects.
  - `page-state.ts`: JSON in `page_state` in throne's database, keyed by pane, page,
    scope, viewer and key. The page and agent both use `shared`. `mine`
    uses `owner` locally and through Access. Changes name `owner` or `agent`
    in `by`. Each set or successful deletion advances one counter per page in
    `page_state_revisions`. Closing the tab or archiving the agent keeps both
    scopes. Deleting the agent or bot or forgetting the archived agent clears
    them. Keys take 1 to 200 characters without NUL. Each JSON value gets
    256 KiB. All scopes and viewers share 5000 keys and 10 MiB per page,
    with 50 MiB across a pane's pages.
  - `page-event-types.ts`, `page-events.ts`: declared names, delivery and
    limits. `page_events` in throne's database holds the queue and recent history.
    Queued events expire after 24 hours. Closing the tab clears both. In a
    terminal line, `@` in the title and JSON becomes `\u0040` to avoid file
    mentions. An oversized line carries `truncated: true` and the `seq` to read.
  - `page-owner.ts`, `event-delivery.ts`: find the pane's live Claude Code or
    omp terminal and type `[throne page]` lines in order. `human-input.ts`
    tracks typing without keeping the prompt. Delivery waits for quiet and
    retries an unreadable editor. Chat reads and writes take priority in
    `drafts.ts`. While the agent works, herdr-core guards the send. Between
    turns (`idle` or `done`), the editor can save and clear a draft, submit
    the batch and put the draft back. If the batch still fills the prompt
    after 10 seconds, throne retries Enter once only if the text is unchanged
    and the same terminal is quiet and between turns. If the batch remains,
    throne removes it, restores the draft and requeues the events. A failed
    restore stays in memory for retry and pauses delivery to that terminal.
    Remote terminals use the typed fallback with herdr-core's draft hold.
    A local terminal qualifies only if its bridge has never polled and the
    server has been up for at least 60 seconds. On either, a possible draft
    after 10 minutes without a key moves waiting events to `held`. The next
    batch reports how many still need reading with `page_events`.
  - `api-settings.ts`, `usage.ts`, `push.ts`, `cloudflare.ts`, `skills.ts`:
    the appearance, Claude Code's usage windows, the admin's Web Push devices
    and kinds (on chat's push system), Access (each bot's Cloudflare Access
    app and its people, the admins), a bot's skills.
  - `chat.ts`, `provision.ts`: chat in throne (its tables in throne's database,
    `/api/chat` as the administrator, the bot routes, the one-time import),
    and connecting a bot (its inbox, its tools token, its `.mcp.json`).
  - `gateway/` serves upstream MCP servers at `/gw/`. See [MCP gateway](#mcp-gateway).
  - `bot-tools.ts`: a bot's own MCP server at `/bot-mcp`, on its token: the
    agent tools and itself read only (`botAccess` classifies every action).
- `packages/chat`: chat's protocol, server library, admin CLI and
  end-to-end suite. Owner-side operations are one table of actions with a
  schema each (`server/src/actions.ts`).
- `packages/ui`: the web UI on [Effect UI](https://github.com/Effect-TS/ui),
  with xterm.js mounted for terminals. Effect UI is installed from a pinned
  snapshot commit; its guide is `node_modules/@effect/ui/AGENTS.md`.
  `@xterm/xterm` and `@xterm/addon-image` are pinned to exact betas because
  `src/terminal/kittyPlacements.ts` and `kittyPlaceholders.ts` reach into
  their private internals (each turns itself off with a console warning when
  the shape is gone). After bumping either, run
  `bunx vitest run src/terminal/kittyHooks.test.ts` in `packages/ui`: it
  attaches both to a real Terminal and ImageAddon and fails when they would
  switch off.
- `mod`: the throne mod for Claude Code: Claude Code's questions and
  permission prompts as asks in the Inbox, other mods' panes, and what they draw
  at the prompt (a companion), in the Chat, animations included (pushed over
  `/ws/mods`, `mod-feed.ts`), with the session's own slash commands in its menu, the
  chat's channel tools kept in front, `/asks` (a session's open asks in a pane,
  answered there), and an agent's own `ask_user`, `archive_self`, `delete_self`,
  `open_file`, `open_page`, `share`, `unshare`, `list_shares`, `send_page`, `page_events` and `page_state`,
  and the routes of `mod/hooks/api-tools.ts` (`search_log`, `read_log`), which omp's extension offers too.
  It needs nothing set:
  it reaches the throne on its machine (`THRONE_URL`, set on agents on throne's
  machine, else the loopback, asked once), and from any other machine files a
  dialog's asks through the person's throne connector.
  `mod/README.md` describes it. Throne passes `--plugin-dir <mod>` when it
  starts, forks or resumes a Claude Code agent and when it starts or restarts
  a bot. An enabled `throne` plugin takes precedence so hooks run once, except
  when `THRONE_DEV_MOD_DIR` selects a valid development copy. User and account
  installs apply everywhere. Project and local installs apply to the directory
  in `projectPath` and its descendants. `ModPlugin` caches the local check for
  one minute per config and working directory.
  The shell an agent leaves when it exits has a `claude` function
  (`claudeAgain`, `launch.ts`), so a session started there by hand
  (`claude -c`) gets the mod, the gateway servers and the theme
  too.
  On another machine, `remote-mod.ts` uses Python 3 through `machine.exec` to
  check plugin settings and `~/.throne/mod/<digest>` in one call. The login
  shell can override the terminal's `CLAUDE_CONFIG_DIR`. A bot's fnox entry
  takes precedence over both. If fnox cannot supply the entry, throne checks
  the configuration available without it.
  On a cache miss, throne sends the bundle and the target renames a complete
  directory into place. Other sessions may still use earlier digests. If the
  check or transfer fails, sessions on that machine start without the flag
  for three minutes before throne retries.
- `infra`: what creates or changes something, as one [Alchemy](https://alchemy.run)
  program run on the host (`alchemy.run.ts`) with a target per stage: throne's
  machine (Deploying), each checkout's sandbox (Working on it) and the app
  releases (The desktop app, The iPhone app); and the checks' one job list
  (`verify/jobs.ts`). Everything else that runs a step is TypeScript run with
  bun from a package.json script. The shell scripts are `install.sh`, which
  `curl | sh` runs on a bare machine, and `scripts/setup.sh` and
  `scripts/toolchain.sh`, which run before there is a bun.
- `deploy/host`: throne's systemd units, which the stack renders and installs.
- `docs/spikes`: measurements behind decisions.

## Collaborative Docs

The source of truth is a `Y.Doc` with one `Y.XmlFragment` named `rich`.
`@throne/docs` supplies `richExtensions()`, `schema`, `parseMarkdown(text)`
(a checked ProseMirror node), `fromParsed(node)` (a Y.Doc), `toMarkdown(fragment)`
and `blocksOf(fragment)` (an array of `{type, text}` for text blocks, including
nested paragraphs). The server and browser use the same schema. A browser may
pass its own extended Image to `richExtensions` for a `page:` node view.

### Connecting an editor

Open `/ws/docs/<id>` on the same origin as `/api`. The local and Access
listeners check the request before the upgrade. `doc-access.ts` gives the
admitted owner `manage` on the database owner. A process with `THRONE_RUNNER=0`
serves persisted Docs read-only, advertises `view`, and refuses mutations.
A peer with `view` can send awareness. Only `edit`
and `manage` can submit document changes. The server sends JSON
`{"type":"hello","level":"manage","revision":1}` with the actual level and
revision, then a binary frame containing the full state. Each binary frame
starts with one byte, followed directly by the payload.

- `0` carries a Yjs v1 update. Apply the initial state to a fresh `Y.Doc`
  before creating the editor. Use `...richExtensions()` and
  `Collaboration.configure({document: ydoc, field: "rich"})`. Set `editable`
  from the level. Send local `update` events and apply incoming updates with
  `Y.applyUpdate(ydoc, bytes, provider)`, ignoring that origin on send. The
  server forwards updates to every other peer and sends agent edits to all.
  JSON `{type:"refused",reason}` signals a rejected edit. Reconnect with a
  fresh replica to discard the rejected local state.
- `1` carries ephemeral `y-protocols/awareness` bytes. Create
  `new Awareness(ydoc)` and give `CollaborationCaret` a provider with that
  `awareness` property. Encode the added, updated and removed client IDs with
  `encodeAwarenessUpdate` and apply incoming bytes with `applyAwarenessUpdate`
  using the same origin guard. Announce local state on connection, clear it
  on departure and destroy the awareness instance on teardown. The server
  caches each connection's awareness in memory, replays it to new peers and
  announces removals when a peer leaves. Each socket may announce up to eight
  client IDs, 16 KiB of state and 60 awareness updates per second. The server
  drops updates above the rate limit.

The maximum binary frame is 4 MiB plus the leading tag. Close codes include
1009 for oversize and 1007 for malformed awareness. Each presence has a
nonblank `user.name` up to 100 characters and a `user.color` in `#RRGGBB`
format. A visible cursor must carry valid Yjs relative positions for both
`anchor` and `head`. Omit it or send null on blur. A newer connection takes
over an existing awareness ID. The displaced connection closes with 1000
if it has no remaining IDs.

Keep the replica and resend missing edits after 1012 (temporary unavailability
or invalidation) or 1013 (a dropped frame or over 8 MiB buffered). A queued
send stays connected. Only an explicit refusal discards a rejected edit.
The throne editor (`ui/src/docs/socket.ts`) keeps a replica holding edits typed
offline after its editor closes, reconnecting until it has sent them; opening the
Doc again picks it up, and the page asks before an unload would drop them.

Use one copy of Yjs 13.6.33 with y-protocols 1.0.7, Tiptap 3.35.2 and
`@tiptap/y-tiptap` 3.3.2. The shared schema disables StarterKit undo/redo so
Collaboration owns history.

### Sharing a live Doc

The Share dialog reads `GET /api/shares?doc=<id>` and posts `doc` with its action to
`/api/shares`. `shares.ts` uses the reserved `@docs` scope with the Doc id as `page_id`.
This reuses the host, invitation, short link, approval and deletion jobs described below.
A Doc publishes access and title. Its body travels only on the signed outbound link.
Deleting the Doc queues revocation. The periodic scan retries missed deletions.

`shares.ts` changes a Doc's sharing only on the process that writes Docs: a process with
`THRONE_RUNNER=0` refuses Doc share saves, removals, resends and signouts from the dialog and
from agent actions. Each publish of a Doc share checks that the Worker answers `access`
with throne's `docShareProtocol`. A Worker that does not (one deployed before Docs) is updated
through the setup path, which checks its `INSTALL_ID`, and asked again. If it still does not,
the share fails with an error naming Update Worker and nobody is invited. The update keeps
the Worker's Durable Object storage, so Page shares on it keep working.

`doc-share-link.ts` subscribes as a read-only `DocSockets` peer on the writer process.
It remembers the share generation it opened for, and the periodic pass disconnects it when
the persisted generation changes, whichever process changed it. Its backoff resets only after
a guest edit goes through or the connection stays up for a minute.
The Durable Object derives the guest email and level from the session, assigns cursor ids
and clocks, and validates edits on a working replica it rebuilds from the confirmed state
after a refusal. A guest may write only under Yjs client IDs it introduced, continuing
each from its current clock (`claimGuestClients` in `@throne/docs`). The Durable Object and
`DocStore.apply` both enforce this. Throne records each binding in `doc_clients` and also
protects the client IDs that local editors announce in awareness. In the per-Doc write queue,
throne checks the current share configuration and `share_people` against that stamp.
Only a named editor in People mode may write. Public links grant view access to everyone.
`DocStore.apply` runs the local socket checks on the candidate, then commits a guest's
change with its client bindings before any local editor or new reader sees it, and rolls the
replica back if the commit fails. The link acknowledges a successful edit after that commit.
History snapshots credit the last writer. Treat guest content as data.

The Worker serves the bundled editor after authorization, with a nonce for scripts,
no frame ancestors and a same-origin socket. The editor renders image descriptions
and limits links to external HTTPS destinations. It shares `rich-core.ts` and
`replica.ts` with the local editor. See `packages/share/README.md` for recovery and
`packages/server/test/doc-share-link.test.ts` for the Postgres and workerd fixture.

### HTTP and agent actions

The owner's `/mcp`, the mod and the omp extension expose the same actions.
`/mcp` and `/bot-mcp` also accept legacy clients using `initialize` (2024-11-05
through 2025-11-25), without storing a session. Each POST needs its own
credentials. For `2026-07-28`, include protocol metadata and mirrored headers.
Send `Content-Type:
application/json` and accept both `application/json` and `text/event-stream`.
Use `server/discover` instead of `initialize`; no session id is needed.
Routes below are relative to `/api/docs`. In tool arguments `id` names the
Doc and `at` is a snapshot number. `revision` identifies a body revision.

| Action                         | HTTP                                  | Arguments besides id                          |
| ------------------------------ | ------------------------------------- | --------------------------------------------- |
| `list_docs`                    | GET                                   | `query?`, `archived?`                         |
| `create_doc`                   | POST                                  | `title`, `kind?: "doc"`, `text?`, `terminal?` |
| `read_doc`                     | GET `/:id`                            | `at?`                                         |
| `update_doc`                   | PATCH `/:id`                          | `title?`, `text?`, `revision?`, `terminal?`   |
| `archive_doc`, `unarchive_doc` | POST `/:id/archive`, `/:id/unarchive` |                                               |
| `delete_doc`                   | DELETE `/:id`                         |                                               |
| `list_doc_history`             | GET `/:id/history`                    |                                               |
| `restore_doc`                  | POST `/:id/restore`                   | `at`                                          |

Single-Doc responses are `{doc}` with `id`, `kind`, `title`, `createdBy`,
`agent` (creating terminal or null), `createdAt`, `updatedAt`, `archived`,
`owner`, `level`, `url`, canonical Markdown `text` and `revision`. The list
returns `{docs}` with `shared` and `excerpt` in place of `text` and `revision`. Every query
word must occur in the title or body. `archived=true` selects only archived
Docs, which remain accessible by id. Delete returns `{ok:true}` and purges the Doc, its
updates and snapshots. History returns `{kind:"doc",snapshots:[{n,revision,by,at,reason}]}`
oldest first. Restore writes the snapshot's Markdown as a new edit.

Historical reads include both the snapshot's `revision` and the live
`currentRevision`. Use `restore_doc` to reinstate the snapshot. Every
`update_doc` carrying `text` requires the positive integer `revision` from a
live read, including when clearing the Doc. A rename alone needs no revision.
An identical projection leaves the body untouched.
`docs-merge.ts` aligns equal top-level blocks, preserving attributes such as
image width. It reconciles changes on a fork at the supplied revision with
`updateYFragment` and applies the transaction's update to the current state.
Separate blocks merge. Two edits in one block, including a type change or
deletion against an edit, conflict. Replacing text with identical characters
changes its Yjs items and also counts as an edit. A future revision or one older than the
checkpoint also conflicts. HTTP 409 includes `{error,current:{text,revision}}`.
Reapply the intended change to that text and retry with its revision.

Markdown is limited to 512 KiB and encoded Yjs state to 4 MiB. A richly
formatted Doc can reach the binary limit first. Parsing runs before joining
the Doc's edit queue. From 32 KiB, parsing, projection and reconciliation use
`docs-worker.ts` with at most four concurrent workers. Retry a busy response.
The store captures a revision under the Doc queue, releases it while the
worker replays and reconciles, then checks the revision again before saving.
If the revision moves during preparation, the store checks the affected
blocks against the captured Yjs snapshot and applies the prepared transaction
on the latest state when those blocks are unchanged. A replaced replica or
an overlapping edit requires a fresh read. Renames are independent of the
body revision.
Empty input yields one empty paragraph. Inline HTML stays literal.
Put images in their own blocks separated by blank lines. `![Title](page:<id>)`
represents a Page reference. Data URIs are refused.

### Persistence and changes

`schema.ts` creates `docs` (metadata, searchable Markdown projection, binary
checkpoint and its revision), `doc_updates` (ordered bytea batches with lengths
for each revision) and `doc_snapshots` (numbered canonical Markdown). `docs.ts`
serializes work per Doc. Socket updates take effect immediately and flush in
one transaction about every 300 ms, on last editor departure and on graceful
shutdown. The flush timer keeps its earliest deadline, so continuous typing never
postpones it. A crash can lose unflushed changes. Each save checks the persisted
revision, checkpoint, generation and update tail in its transaction. A stale
writer drops its replica, disconnects peers and reloads on the next read.
The update tail keeps 30 minutes of edits up to 50,000 revisions. Compaction
advances the binary checkpoint and trims only the covered part of the tail.

Socket edits validate changed blocks, reject NUL and check the Markdown and
binary limits before fan-out. Socket flushes persist the binary tail first.
The server computes Markdown on demand
and refreshes the stored projection and excerpt about every five seconds during
continuous edits, at snapshot boundaries and on last editor departure. The
list reads excerpts and filters by title and body in Postgres. Live edits
supplement the persisted search results. A failed projection retries after
five seconds, doubling to five minutes. A stale read includes
`projectionStale: true`, the last usable `text` with its `revision`, and
`currentRevision` for the live document. Stale list results carry the flag
and a cached excerpt. The editor can still open the binary state. Agents
should read again before editing stale Markdown.

History keeps all snapshots from
the past day, then one per hour for a week and one per day thereafter, with
a hard limit of 512 per Doc.
Snapshots cover creation, restores, changed content before and after writes,
five-minute intervals during editing and the last editor leaving.

`DocStore.onChange((id, event) => ...)` returns an unsubscribe function.
`event.by` identifies the writer, `origin` is `create`, `socket`, `api`,
`restore`, `delete` or `invalidate`, and `revision` names the state. Read
`blocksOf(event.fragment)` synchronously. `source` identifies the sending
socket for echo suppression. Agent authorship is metadata and grants no access.

## Secrets

Throne keeps the keys agents, bots, jobs and scripts need, one kind of secret (`agent-secrets.ts`, `api-agent-secrets.ts`, `secret-cli.ts`, `network-secrets.ts`).

- A secret has a name (`RUNPOD_API_KEY`), an optional note, its value, and optionally `send`: one host and the header the tap sets it in (`Bearer {secret}`). The value is kept in the `secrets` table as `agent-secret:<NAME>`, sealed (`sealed:v1:…`, AES-256-GCM with the key file alerts use, `alert-secrets.key`), so a database dump holds none in the clear; the names, notes and send rules live in kv `agent_secrets`. A value from before sealing is sealed at throne's start (`reseal()`) or when next read. Network secrets from before secrets were one kind are folded in once at start (`foldNetworkSecrets`): each becomes a secret named for its host and header, sent where it was.
- Optionally, the value can be an `op://vault/item/field` reference instead, and throne reads it from 1Password (shown as written, as `onePassword`). That read is cached for an hour and shared in flight; when it fails, the last good value is served and the failure is named in `list_secrets`. `--fresh` asks 1Password again. References to two or more fields of one item are read together, with one `op item get` of the item (`readTogether`, agent-secrets.ts), since every agent shares the account's quota; a field that read does not hold, or an item it cannot read, is read on its own with `op read`. Nothing else is a reference: `env:` and the like are kept as typed.
- `import_secrets` (`item: op://vault/item`, optional `prefix`) adds a reference for each field of one item in one change, named for its label, by the vault's and item's ids so a rename leaves them; names throne keeps already, labels that are no variable's name, empty fields and the item's notes are skipped and listed. On titan the service keys are the item `titan/global` in vault `titan`.
- Linked vaults (`secret-links.ts`, `secret-providers/`, Settings › Connections › Linked vaults): optionally, throne serves what a vault outside it holds and keeps in step with it both ways, instead of a one-time import. A provider (`SecretProvider`: list vaults and items, read an item, set or delete a field) reaches the vault; 1Password, over `op`, is the only one so far, and every call it makes bypasses titan's `op` wrapper cache (`OP_NO_CACHE=1`), since throne caches for itself. A link (`link_vault`: provider, vault, optional item, `mode`, optional `prefix`) is to a whole vault or one item. Mode `keys`: every field is a secret named for its label (an environment variable's), served as any secret is, listed with `linked`; a field whose name another field already has is listed with why it is not served, and a name throne keeps itself wins over a linked one. Mode `logins`: every Login item is a website login (`read_login`), read only when first asked for. The throne that runs the loops syncs every 5 minutes (`sync_secret_links` asks now): one `op item list` of each vault, then an `op item get` only of a keys item whose `version` changed; a login's fields are dropped when its version changes, for the next read. What was read is kept in memory and sealed in `secrets` (`linked-item:<link>:<item>`), so a restart reads nothing again; the links, item versions and field ids (never a value), and the notes and send rules given to linked secrets, are in kv `secret_links`. `set_secret` with a new value for a linked secret writes it into the vault (the item edited whole through `op item edit --template`, a 0600 file, never a command line) and reads the item back; `remove_secret` deletes the field in the vault. A new name is always kept in throne. Linking a keys item drops the references throne kept to the same fields under the same names (`adoptLinked`), so an earlier `import_secrets` becomes the link. Writes to one item are serialized in each throne, and an edit that does not land exactly one version on (someone edited the item in between) is refused by name; the vault write runs outside any database transaction, so a retried transaction never writes twice. A sync that read an item before throne's own write never puts the older version back. `unlink_vault` keeps a keys link's secrets served, as references throne keeps (`AgentSecrets.unlink`). `link_vault` and `unlink_vault` are the local listener's only.
- `read_login` (`login`: an id or words of the title or url, `reveal`, `otp`, `terminal`) answers a linked login's username and urls; with `reveal` its password, from then on masked by the tap in every throne and after restarts (the login is kept as revealed in kv `secret_links`, never its value; `extraMasks`), the tap handed it before the answer; with `otp` its current one-time code, which throne computes from the item's `otpauth://` seed (`totp.ts`, RFC 6238), so a code costs no call. `search_secrets` lists the logins that match too (`logins`, `loginsTotal`). `throne secret otp LOGIN` and `throne secret login LOGIN [--password]` print them.
- `search_secrets` (`query`, `limit` 20, at most 100) finds secrets whose name, note, reference or send host hold every word (case ignored, `_` and `-` as spaces), a name equal to the query first, then one starting with it, then names holding every word; Settings › Connections › Secrets has the same search above its list, which shows the first 100.
- Who may read one: everything that reaches throne is trusted (its own agents and bots on any machine, the person's shell, claude.ai), so there is no gate by caller. `throne secret get NAME` and `throne secret exec [NAME | VAR=NAME]... -- cmd` read through `POST /api/secrets/values` on the local listener, saying who reads (`x-throne-reader`: the session's terminal, its bot, else your shell). `read_secret` is the tool any session may call, a bot's too.
- What guards a value is where it ends up. `read_secret` answers `⟨secret NAME⟩` unless asked `reveal: true`. And the tap masks: every value of 8 characters or more is replaced with `⟨secret NAME⟩` (as typed, and as JSON writes it in a string) in every request a session sends `api.anthropic.com`, so the model never reads a key a command printed or a file held. A session can see one with `unmask_secret` (or `read_secret` with reveal and its terminal), which throne hands the tap as that session's (its Claude Code session id) until throne restarts. Not covered: sessions the tap does not carry (another machine, omp, a profile with `ANTHROPIC_BASE_URL`), a body sent compressed, and a value re-encoded (base64, URL encoding).
- Each value served is a row in `secret_reads` (name, reader, when; 90 days), so `list_secrets` and Settings say how often each was served and to whom last; the tap's own reads are not counted. `list_secrets` also names the jobs that read each.
- `list_secrets`, `search_secrets`, `read_secret`, `unmask_secret`, `set_secret`, `remove_secret` and `import_secrets` are actions. Setting, removing and importing are the local listener's only, like the other settings that change secrets.
- `throne secret set NAME` takes the value on stdin and refuses a terminal, so it never lands in shell history. The value can be `op://…` there too.

## Jobs

A job is a Bun script that throne runs by hand, on a schedule, from a webhook or on one of its events, durably, and keeps the history of (`packages/server/src/jobs/`). The actions `list_jobs`, `create_job`, `update_job`, `run_job`, `get_run`, `read_run_log`, `retry_run`, `send_run_event`, `add_trigger`, `add_job_alert` and the rest are `/api` routes and MCP tools alike (`jobs/api.ts`), the person's and agents', not a bot's.

- `spec.ts`: a job is `main.ts` (`code`), any other files beside it (`files`, by path, 2 MB in all), and settings (the secrets it reads, the webhooks it pushes to, its default input, one at a time, a timeout, and run-level retries: `retries`, 0 to 10, and `retry_backoff_seconds`, 30 by default, doubled for each retry after the first).
- A job runs unsandboxed, so it takes no npm packages: a save that names or imports one is refused (`checkSpec`). Bun's and Node's own modules are not packages, `fs` as much as `node:fs`.
- `update_job` takes whole `files` (null removes one) or `edits`, whose `old` must occur exactly once, and the `revision` it was written against, refused with 409 when the job has a newer one. A new revision is a draft (`JobStore.draft`) until it builds, and only then live (`promote`); one that does not build is answered as `rejected` and forgotten, and the job stays as it was. The live revision is so always the newest, which a release from before drafts needs to number its next save. `check: true` builds in a folder of its own and saves nothing. `list_job_revisions` and `restore_job_revision` go back, a restore being a new revision. `read_run_log` takes a job's name for its latest run, and `tail`.
- Shape reads literal SDK calls from the exported job without running it. Give each node a short verb phrase: `step("window", { description: "Record delivery totals" }, fn)`. Put `description` in the second argument for `step`, `sleep`, `waitFor`, the third for `bot`, `run`, `map`, or in `agent`'s options. Use an inline object and literal text. Descriptions change only what people see, never replay or retry keys. Computed names appear after a run under their recorded keys.
- `sdk/jobs.ts`: `throne/jobs`, what a script is written with: `job({ run })`, and in `run` its `input`, `step(name, [options], fn)`, `sleep`, `waitFor`, `bot`, `botJob`, `agent`, `run`, `map`, `decide`, `hooks`, `secrets` and `log`. Bun's own `$` runs shell commands. The file is throne's, copied into each job's folder; it is also the starter of each part (`__start`). A folder built by another throne gets this one's SDK before its next part (`refreshSdk`), the packages it was built with kept.
- `map(items, fn, { concurrency, max })` runs `fn` over an array whose size is known only at run time, 4 at a time unless told otherwise, the next started as one ends; `fn` takes steps and sleeps as the script does. The items come from a step, so a replay has the same ones. The first failure fails it and no more are started; more than `max` items fail it before any starts. `map(job, items)` runs another job for each instead (32 at a time at most).
- Steps may run side by side (`Promise.all`, `map`) and share names: a script need not name them apart. A call's key is its name, numbered when the name comes again (`save#2`), and `job_run_steps.call_id` says which call it is: where the script made it, after which call and in which branch (`claim`, an `AsyncLocalStorage` that a branch keeps across its awaits), or in which item of a `map` or which step's `fn`. A replay's call has the id it had, so it gets its own answer however long the work between steps takes. The SDK also tells the script one answer at a time, throne numbers each as it is told (`ended_seq`), and a replay tells them in that order before anything new, so a race between branches goes as it went. A replay that leaves out a call, or makes one more, finds its place again at the next call it knows on that branch (`strayed`, `call_from`), so what it finished after that does not run again (a `map` after it does); an answer it does not ask for within 5 seconds is given up, and the run's log says so. A call made inside a step's `fn` has no place in the order. Place cannot tell branches apart where they share something: branches of a plain `Promise.all` of which one or more awaits something else before its first call of throne's, workers written by hand that take from one queue, a step made by whichever branch needs it first. Use `map`, whose items each have a place of their own, and make shared steps before branching. Retry from a step copies what was answered before that step began (`began_seq`), a failure the script went on from too, but not the one that ended the run.
- To show work outside checkpoints, add a named `workflow` export alongside the default job. This diagram replaces the inferred Shape without changing execution, retries, or the run timeline. Write stages in display order with unique IDs. Omit `next` to continue to the following stage, use an ID to jump, `{}` to stop, or short labels mapped to IDs to branch or loop. Only `step` links a stage to a recorded key. A loop does not imply the branch was taken, and its timing is not inferred.
- For a bundle starting with `// @bun`, add the workflow **before bundling** or append plain JavaScript (`export const workflow = [...];`). Bun skips transpilation for these files even when named `main.ts`. Throne rejects TypeScript syntax such as `as const`, `import type` or `satisfies Workflow` in a bundle before replacing the working revision.

```ts
import type { Workflow } from "throne/jobs"

export const workflow = [
  { id: "read", description: "Read pending notes", next: { Ready: "send", Empty: "save" } },
  { id: "send", description: "Deliver a batch", next: { More: "read", Done: "save" } },
  { id: "save", description: "Record delivery totals", step: "window" },
] satisfies Workflow
```

- `build.ts`: each revision is a folder, `<state>/jobs/<job>/r<revision>`: its files, the SDK as the package `throne`, and a `package.json`, installed by `bun install --ignore-scripts`. Throne's binary is Bun (`BUN_BE_BUN=1`), so nothing else is needed. Its first build also bundles it without running it, which finds imports that do not resolve, and keeps its `bun.lock` in `job_versions.build`; a later one (an emptied state folder) installs from that lock, so a revision always runs the same packages. A lock written when `fs` and the like were installed from npm still gets them, or it would not match. A save builds at once and answers how it went.
- `runner.ts` and `workflow.ts`: a run is the DBOS workflow `job-run`, its id the run's. It runs the script in parts: each part is `bun .throne-start.ts` in the revision's folder, as throne's user, in its own process group killed if throne dies, and replays the script from the top. The SDK asks throne, at `POST /api/job-sdk/<op>` on the local listener with the part's own token, what each step answered before: a finished step answers it again without running. A `sleep`, a `waitFor` or a child run stops the script (exit 75); the workflow sleeps durably until the first of them is due or a `wake` message comes (an event sent, a child run ending), then runs the next part. A part cut off by a restart runs again on recovery the same way: once throne has its SIGTERM or SIGINT (`stopping`, main.ts), a part whose script ends badly is left unanswered, so DBOS checkpoints nothing and recovers the workflow on the next start. A script ended by a signal waits up to 3 seconds for throne's own, which can come second. `throne.service` has `KillMode=mixed`, so a stop signals throne alone and its scripts die with it (their pipes to it close). So a script keeps what touches the world in steps, and code outside them takes the same path every time. A step's answer is kept whole, up to 1 MB. Retry from a step makes a new run with the steps that ended before it copied over. A run that fails (not one cancelled or timed out, nor a child run) with `settings.retries` left gets `retry_at` (`job_runs`), and its workflow goes on past `end`: it sleeps durably for the backoff, `retry#N` makes the retry's row (trigger_kind `retry`, `forked_from` the failed run, `attempt` one more, one id per failed run), and it starts the retry's own `job-run`, a start DBOS checkpoints, so a restart in between neither loses the retry nor starts it twice. A one-at-a-time job's retry looks again every 10 seconds while a run is going, for up to a day; one whose job is turned off is dropped, as is one `cancel_run` is called on. A retry by hand counts its tries from 1 again. The failed-run alert waits for the last try.
- `services.ts`: a job whose spec has `service` is a program kept running. `enabled` is what is wanted, and the supervisor makes it so, looking once a second in the throne that holds the runner lease. Each start is a row of `job_runs` with `trigger_kind` `service` and a log of its own, but no DBOS workflow; how it stands is in `job_services`. The starter calls the SDK's `__serve`: the default export's `fetch` is served on `127.0.0.1:$PORT`, its `run` gets a job's context with nothing recorded or replayed, and with neither the script just runs. It is healthy when its health path answers 2xx, or without a port once it has stayed up 10 seconds. One that ends, misses three health checks, takes over 30 seconds to become healthy, or listens beyond loopback (seen on Linux only) is started again after 1 second, doubled up to 60; five failures in ten minutes make it `failing`, told once through the failed-run alert rules. A save waits for it, and puts the revision before back, as a new one, when that ran well and this one does not (only while that request lasts: a throne that stops meanwhile leaves the new one live). Its data is in `STATE_DIR`, `<state>/services/<job>`, deleted with the job. Services are throne's children, in process groups that die with it: throne's own restart restarts them.
- Secrets: a job's settings name the secrets it reads; throne reads them for each part (`AgentSecrets.values`, logged as read by `job <name>`) and hands them over as environment variables, and cuts every value out (`••••`) of the log, each step's answer and error, and the run's output before keeping any of it. A missing secret fails the run by name before the script starts.
- `store.ts`: `job_runs`, `job_run_steps` (each try of each step, with its answer), `job_run_logs` (what the script printed, by part, 1 MB a part) and `job_run_mail` (events sent to a run, each taken by one `waitFor`). Runs are kept 30 days.
- `clock.ts`: in the owner, once a second. A schedule (`cron` in a zone, `once_at`, `every_seconds`) fires once however many thrones look: the trigger is moved past its time by one of them, and the run's id is `run_<trigger>_<due>`. One more than ten minutes late is skipped (a one-off: an hour). Events (an agent going from working to anything else, a run ending, an ask changing) wait in `job_events` until the clock has matched them against event triggers, so a restart loses none. A webhook is `POST /hooks/jobs/trg_…` with `authorization: Bearer <key>`, on the local and bots listeners, and on the Access listener without an Access assertion (an Access bypass application covers `/hooks/jobs/*`, so outside services reach it through the tunnel; `jobHookPath`, listener-entry.ts); its key is answered once and kept as its hash, and the body is the run's input. A bearer trigger can also answer an address Chat made for a bot's job (config `{legacy_path}`, `JobStore.legacyWebhook`): `/hooks/bots/<bot>/<job>`, its key as bearer or `?key=`, and `/hooks/jobs/j_…`, bearer only; a POST there starts the job (`serveBotJobHook`) before chat is asked, with no rate limit.
- `hook.ts`: a webhook trigger, `POST /hooks/jobs/<trigger>` (on the local and bots' listeners, and on the Access listener through its bypass), starts its job with the body (JSON, else its text) as the run's input and answers `202 {run_id}`. Its `auth` says how a caller proves itself: `bearer`, its key in `authorization: Bearer` (kept as a hash); `standard`, a [Standard Webhooks](https://www.standardwebhooks.com) signature (`webhook-id`, `webhook-timestamp` within five minutes, `webhook-signature` `v1,<base64 HMAC-SHA256 of id.timestamp.body>`, several allowed) with its `whsec_` secret; or `github`, `X-Hub-Signature-256` with its secret. An HMAC kind's secret is sealed in `secrets` (`job-webhook:<trigger>`, the alerts' key) to be read back for each check; the key or secret is answered once (`add_trigger`, `update_trigger` given another `auth`, `rotate_webhook`). A signed delivery's id (`webhook-id`, `X-GitHub-Delivery`) is kept in `job_hook_deliveries` a while, and a replay answers 409; a missing or bad key or signature 401; a body over 1 MiB 413, cut off as it is read; and past `hookRate` (60 a minute, 20 at once, a trigger) 429 with `Retry-After`; a request that does not prove itself is counted apart at the same rate, so it cannot use up what the webhook's senders may send. On a throne still starting, a webhook waits up to 30 seconds for runs to start (`hookReadyMs`, `JobRunner.ready`), so a deploy's restart costs a sender that never retries nothing; past that it answers 503 with `Retry-After`. `test_webhook` (the trigger card's Send test) sends one keyed or signed through the same handler. `HookDeps.started` hears of each run a webhook starts, with its id and parsed body.
- `ask_changed`: every change of an agent's or bot's ask (raised, revised, answered, dismissed, reopened, expired, withdrawn) is recorded in `job_events` inside the transaction in which the ask event log (`ask-event-log.ts`) takes it, the log's file switched on or off. A run's input is the change's `ask_id`, `kind`, `source` (agent or bot), `state`, `asker` and the whole `ask`, the line the log writes; a trigger matches on any of the first five.
- `bot-target.ts`, `bot-api.ts`: a bot's jobs. A job whose spec has `bot` (`BotTarget`: the bot, the job's name, its prompt, its zone, a watch's `command` and `timeout_seconds`, and `created_by`) is owned by the bot (owner_kind `bot`, named `<bot>.<job>`), and its script is one `ctx.botJob()`, which `update_job` does not change and throne does not run: `firePart` (runner.ts) fires the bot in throne's process, in the same `job-run` workflow and under the same step names, so nothing is built or spawned. A revision that only mirrored a chat job (`ctx.botJob("j_…")`, no `spec.bot`) still runs as a script. A watch runs one at a time; a prompt job's firings run side by side and join one event, and its webhook answers 409 while the bot's channel is away, so the sender tries again. Turning a bot job off from the bot's side turns its schedule off, and the job too unless it has a webhook. Deleting a chat bot deletes its jobs. `BotTargets` fires it: a prompt is queued in chat's event queue (`Jobs.queue`: coalesced with what waits, a webhook's body folded in and fenced, the run's id in the event's meta, so its line is `[webhook <job> <run_id> …]`), and a watch's command runs in the bot's folder where the bot runs (`BotPlace.runWatch`), its result handed to chat (`Jobs.watched`) only when it printed something or failed. The run's output says what it did (`fired`, `status`, and a watch's `exit`, `ms` and `streak`); a failed command, a timeout or a bot throne does not reach (`dropped_offline`) fails the run, and a one-off waits for its bot within its hour's grace. `BotTargets` is also chat's backend for the bot's own `job_*` tools, which see only that bot's jobs; `bot-api.ts` is the owners' and the Bots page's: `list_bot_jobs`, `create_bot_job`, `update_bot_job`, `delete_bot_job`, `run_bot_job` and `preview_bot_job_schedule` (`/api/bot-jobs/…`), in chat's job shape. `migrateBotJobs` (at start, each row in a transaction of its own, recorded in `job_bot_moves`) makes each row of chat's `chat_jobs` such a job, reusing the job that mirrored it and its runs, its next time carried as its schedule's `next_fire`, its webhook key hash a bearer trigger at its old address (live even when the chat job is off), and what it had queued for its bot the new job's. A row it cannot move is put in the person's Inbox and tried again at the next start. A row already moved is moved again only when a job mirroring it exists (a script `ctx.botJob("j_…")`: see [Rolling back bots' jobs](#rolling-back-bots-jobs)). A chat job's id (`j_…`) still names its job to the bot's tools. Throne reads `chat_jobs` for nothing else, and deleting a job deletes its row.
- `alerts.ts`: rules that send to the alert channels (Settings › Notifications) when a run fails, when a job has not succeeded in N hours, or when a run goes past N minutes, each once for what it is about (`job_alert_fired`). They go out through `Alerts.sendJob`, with the same retries and `alert_deliveries` rows as a bot's alerts.
- `ui.ts` and `@throne/protocol`'s `jobui.ts`: a job's own UI tab, `spec.ui`, saved with its script as a revision and checked as it is saved (`checkJobUi`). A job that has one opens on it from its card; its Code tab edits it beside each of the job's files. `{spec}` is a [json-render](https://json-render.dev) spec drawn natively with throne's components (`packages/ui/src/jobs/JobUi.ts`, its state and actions in `jobui-state.ts`, resolving json-render's expressions and conditions with `@json-render/core`): the catalog is `jobUiComponents`, the actions `jobUiActions` (json-render's `setState`, `pushState`, `removeState`, and throne's `run`, `send_event`, `refresh`, `open`), and throne keeps `/job`, `/runs`, `/last`, `/output`, `/started` and `/error` in its state, read every 3 seconds. `{html}` is a whole document served at `/api/jobs/<name>/ui` with the page sandbox's headers, and framed without `allow-same-origin`; `ui-bridge.js` gives it `window.throne.job` (`on`, `run`, `send`, `refresh`), which the tab answers over `postMessage`. `create_job` and `update_job` take `ui` (null removes it), their descriptions carrying the catalog (`jobUiHelp`).

## Scheduled commands

On the admin `/mcp` endpoint, call `schedule_command` with one of these argument sets.

```json
{ "command": "df -h /", "every_seconds": 300 }
{ "command": "./report", "cwd": "/srv/reports", "once_at": "2035-01-30T09:15:00-08:00" }
{ "command": "tail -n 0 -F /srv/app/events.log", "monitor": true, "notify_agent": "t7" }
```

The server runs `/bin/sh -c` as its own user with `HOME`, `PATH` and `LANG`.
The default directory is that user's home. Keep secrets out of commands and
output. Throne stores both in throne's database and exposes them to admins.

- Loops start immediately and wait the specified whole seconds after each exit.
- A one-off needs a future timestamp with `Z` or an offset. If Throne was down,
  it runs when Throne starts. A one-off interrupted after Throne claimed it stays
  `interrupted` to avoid repeating side effects. Check before rescheduling it.
- Monitors start immediately and restart five seconds after each exit. Use a
  foreground command that flushes output. Loops and monitors have no expiry
  or runtime limit. Throne restarts interrupted loops and monitors on startup.

`commands.ts` checks for work about once a second under the runner lease.
`list_commands` returns IDs and status. Call `get_command` with `{ "id": "…" }`
for the latest 16,384 characters of stdout and stderr across runs. Optional
`notify_agent` wakes the specified agent when idle to check that ID on completion
and for monitor output while running. Use the full address from `list_agents`,
including the machine prefix for remote agents (`remote/t7`). The command keeps running if the agent leaves. `cancel_command`
takes the same ID, stops the process group and removes the stored record.

## MCP gateway

`packages/server/src/gateway/http.ts` resolves callers after the host and
Origin checks and, on Access, assertion verification. On loopback, a bearer
`lbt_` token identifies a live bot by name. Otherwise `X-Throne-Terminal`
identifies the agent by terminal address (`t7` or `host/t7`). A request with
neither is the local owner. Invalid credentials fail closed. Loopback is
trusted. The terminal header expresses policy and provides no sandboxing.
The bots listener requires a bot token. Access admits an admin's verified
email and refuses bot tokens. Only the local owner and Access admins can
manage gateway settings. Throne's own `/mcp` and `/bot-mcp` serve their own
tool tables independently.

### MCP Events

The gateway serves the
[Events beta](https://github.com/modelcontextprotocol/ext-events/blob/537c03d0815f422ce2b347651185164d53abbd32/specification/beta/events/events.mdx).
Discover with `server/discover`, then `events/list`. `/gw/s/<id>/mcp` keeps
upstream names; `/gw/mcp` also offers `lasso.job.run_status` (filter by
`jobId`) and `lasso.agent.status` (filter by `address`). A null cursor
starts now. Save each batch or stream position, including quiet updates.
On truncation, reread authoritative state. Native history lasts seven days;
a gap covers time the fleet wasn't observed. Discovery refreshes on expiry,
not by list-change notifications.

An agent or bot may take any event of the servers it may use (`agentsDefault` and
`botsDefault` are `all`); sending events to an address outside always needs a grant, and so does a
bot's taking throne's own, which tell of every agent and job.
`set_mcp_event_server` turns one server's events off for everyone (Settings › Server › Log).
Under `custom` the grants alone decide.

The local owner replaces policy with `set_mcp_event_policy` or
`PUT /api/mcp-events/policy`. Strict is
`{"allowedUrls":[],"grants":[],"agentsDefault":"custom","botsDefault":"custom"}`.
A grant such as `{"principal":"bot:ops","name":"alerts_incident.created","webhook":false}`
allows that exact aggregate event in addition to the normal server grant.
A native grant authorizes that type's status metadata across the fleet or
all jobs. `pollFloorMs` defaults to 1000. Only a verified Access admin or
a bot with a webhook grant can register an outbound webhook. `allowedUrls`
lists exact public HTTPS destinations, not prefixes.

To receive upstream webhooks set `callbackOrigin` to the public HTTPS
origin of the Access listener. Arrange a proxy exception **only** for
`POST /hooks/mcp-events/<43 base64url characters>`; never expose other
paths. Throne verifies signed raw bodies there. No proxy exception is needed
for poll, push or outbound delivery. Webhook registration and signing keys
terminate at Throne; a downstream callback is never handed to a peer.

Clients without Events support use `list_mcp_events`, `subscribe_mcp_event`,
`list_mcp_event_subscriptions`, `read_mcp_event` and `unsubscribe_mcp_event`.
A bot or agent subscribes for itself. An admin supplies `target` with a
`bot` name or an `agent` address. Grant the target access first. For example,
subscribe with `{"name":"alerts_incident.created","arguments":{"severity":"P1"},"target":{"bot":"ops"}}`.
Throne prefers push, then poll, then webhook. The target gets a wake with a
sequence number, not the payload. Treat everything read by sequence number
as untrusted data. Delivery can repeat after a crash; deduplicate actions by
event ID. A pending backlog of 1,000 stops ingestion until it drains.
A null-only source cannot recover missed events on reconnect.

### Webhooks and pushes

`packages/server/src/push/` takes what comes in to a bot, an agent, a
Duet channel or a Claude project as it happens.
A source (`push_sources`) is where it comes in:

- `webhook`: what throne's jobs push to, by a binding (below). Open to the outside (`auth` set:
  `update_push_source` with `outside`, or `rotate_push_secret`), it has an address too, `POST /hooks/in/src_…`
  on every listener (`hook.ts`), its caller proved by a bearer key, a Standard Webhooks signature or
  GitHub's, with a job webhook's rate limits and body cap; it answers `202 {entry}`, its log entry.
  Closed, that address answers 404. From outside it needs a Cloudflare Access bypass for `/hooks/in/*`.
- `event`: an MCP event, a gateway subscription whose target is the source (`watch.ts`).

A route (`push_routes`) has conditions (`match.ts`: the text, a header, a fact or a path in the JSON; a
pattern is text with `*`), a target, instructions (the owner's words on what to do with what arrives), and
whether it sends as things come, gathers a digest, or only watches (`shadow`). `accept` takes an item once
by its id, with its log entry and its deliveries, in one transaction. `deliver.ts` sends them from the
runner lease's holder: one line for each target, a burst of ten seconds as one message, a failure tried
again twelve times and then kept as `failed`, a target that is away waited for a week. A slow target holds
up only itself. It is at least once: a repeat carries the same batch id, which a bot's queue takes once. An
agent's go through `event-delivery.ts`, while it is idle or after five minutes of its being at work, as one
line, and only to the very agent named: when it has ended, the route turns itself off. A route to a job
(`to: {job}`) starts a run of it, with the items whole as its input (`JobInput`): what an item is worth is
that job's to decide, so such a route takes no decision, digest or instructions, and never goes to a job that
pushes to the same source. Its `gather` (`by` a field, `quiet_seconds`, `most_seconds`) holds items that
belong together, a chat's burst say, until none has come for a while, and gives each such group a line and a
run of its own. A job that is off or busy is waited for as any target that is away. What arrives has no
control characters, stands between marks its sender cannot know, and says it is data, never instructions;
the route's instructions stand outside the marks. An item's `note` is what the target reads in place of its
text. A digest is one line an item. An event source whose subscription stopped is subscribed again once it
may be.

`trouble.ts` tells the person what does not get through to a bot, Duet or a Claude project: one Inbox alert a target, when
a push has waited 30 minutes or failed for good, withdrawn when what waited has gone.

An alert is throne's own notice (`alert` on an agent ask, which no caller can set): it has no options, takes no
answer and only Dismiss, is listed below everything that asks, and is pushed as "Throne alert". The `inbox` tool
answers it as `from: "alert"`.

Two kinds of target are claude.ai sessions that coordinate something, written to with this machine's own Claude
login (`claude-sessions.ts`). A Duet channel (`duet.ts`, `{"duet": "ticket-500"}`, `Claude` the main one) is
found by its session's title, among the sessions tagged `config:aibo`, which only Duet's are. A Claude project
(`claude-projects.ts`, `{"project": "Ticket 500"}` or its `chan_…` id) is kept by its id, and names its
coordinator itself, so neither a rename nor a rotation loses it. The two can have the same name but for
capitals: a project's is matched exactly, and only when the route is made. One that has no live coordinator is
away, and its pushes wait. `send_to_duet` and `send_to_claude_project` write to them directly, and
`list_coordinators` lists both. `THRONE_CLAUDE_SESSIONS_URL` puts a stand-in in place of Claude's API, for the
end-to-end tests.

A job's binding (`settings.hooks`, `{"ORDERS": "shop-orders"}`) names a webhook, kept by its id, so either may
be renamed. `create_job` and `update_job` refuse one that is not there, or make it when given as `{name, to}`.
In the script `hooks.ORDERS.push(text or item)` is an SDK call like `bot`: kept with the run, made once
whatever restarts, and refused for a webhook the run's revision does not bind. `delete_push_source` refuses
while jobs are bound, unless `anyway`.

`webhooks.ts` lists everything that comes in as one (`list_webhooks`): the sources, the webhooks that start
jobs (`jobs/hook.ts`), and what channel servers push to bots, which is known from the log. `list_webhook_log`
is one's part of the log, each entry with its deliveries, or the run it started. A source's entries are in the
log as `webhook:<its id>`, and found by its name.

Jobs › Webhooks and a bot's settings › Webhooks are one component (`ui/src/webhooks/Webhooks.ts`): the list,
one of them, its log (`WebhookLog.ts`), and the form. In a bot's settings it has what reaches that bot, and
removing a webhook other targets share takes away only that bot's route.

A bot, from its token or its own terminal (`EventLog.acting`), makes and sees pushes to itself alone.

### Decision models

`packages/server/src/decisions/` asks a decision model typed questions (`noul`, how likely yes is;
`choice`; `score`) about a state, and answers every one or none. Jev (`typesafe`), Clef on Workers AI
(`cloudflare`) and any other System One server share `systemone.ts`; Google's Decisions API has other
names for the same and is `google.ts`. Settings › Models › Decision models (`decision_models` in `kv`)
names them, one the default, each key a reference (`op://`, `secret:NAME`, `env:NAME`) read when it is
needed. Confidence is worked out differently by each, so numbers set for one do not hold for another.

A route's `decision` (`rules.ts`) is a list of rules, the first that holds deciding deliver, digest or
log: a rule looks at the item, at the model's answers, or at both, and the model is asked only when a
rule that needs it is reached. `accept` leaves the item `deciding`; `deliver.ts` asks, eight at a time,
three for one route, and keeps the verdict with the delivery. What the model cannot answer is delivered
and says so. Only what `EventLog.forOutside` lets out is sent to a model: nothing an exclusion keeps out,
and the rest without secrets, codes and card numbers. Another model behind a route, its own or the
default, makes it watch only until it is let send, and holds what waits on it. Jobs ask with `ctx.decide`, agents and bots with `decide`.

### The log

`packages/server/src/log/` keeps what passes through throne in `log_entries`, for the
Log page, `search_log` and `read_log`. Three kinds:

- `push`: MCP events a subscription took (`gateway/events/store.ts`, in the transaction that
  checkpoints them), what channel servers push to a bot (chat's store, in the transaction that
  queues it) and what starts a job by its webhook.
- `message`: bot chats, agents' replies, and what `create_agent`, `send_agent`, `queue_message`,
  `send_to_duet`, `send_to_claude_project` and `send_terminal` sent (`messages.ts`, one table over the actions).
  `send_terminal` counts only toward an agent: a shell is typed passwords into.
- `tool_call`: `tools/call` and `resources/read` through the gateway, at `Gateway.invoke`, which code
  mode and `call_gateway_tool` go through too.

`record` joins the caller's transaction. `later` never waits or fails its caller: a bounded queue
whose overflow is counted (`dropped`, shown in Settings). Before it is stored, `clean.ts` replaces the
values of throne's secrets with `⟨secret NAME⟩`, removes card numbers, and removes codes and sign-in
links beside words that name one; text past 256 KB is cut, and pictures and files are their type and
size. Throne reads its secrets before its listeners open, for five seconds at most; until it has, an entry is
kept without its content. Everything run over what comes in is linear in it, so nothing sent to throne can
hold the process up; an exclusion's pattern is text with `*`, never a regular expression.

Settings › Server › Log (`log_settings` in `kv`, `get_log_settings`, `set_log_settings`) says which
kinds are kept and for how many days, which gateway servers' calls are (`serversDefault` covers those
with no entry, new ones included), the tools kept by name only, the exclusions (an entry in which all
of one's terms match is stored as a stub), and the bots that may search all of it. Agents and the
person search everything. A bot finds what it sent or was sent, but never its chats, since several people
may write to it. A call from a bot's own terminal, or from an agent working for it, is the bot's
(`botOfTerminal`), and a terminal throne cannot place finds nothing. This is the tools' scope: whatever
reaches the local listener is trusted.

Search is Postgres full text, then part of a name or of a word through `pg_trgm` when full text finds
nothing, each on its own index and given up after five seconds. A server without that extension does the
second more slowly.

### Gateway grants

`registry.ts` keeps public configuration in `gateway_servers`, explicit grants
in `gateway_grants` and individual overrides in `gateway_custom`. Both
`agentsDefault` and `botsDefault` accept `all` (the default) or `custom`.
With `all`, every agent or bot in default mode gets every enabled server,
every tool and every local skill. With `custom`, agents get the grants of
the principal `agents` and bots get the grants of the principal `bots`.
Throne has one person, so who else can reach a bot plays no part in this.

Setting or removing any grant for `agent:<address>` or `bot:<name>` switches
that principal to custom mode. Only its own grants apply, even if none remain.
`set_bot_mcp_server` and `remove_bot_mcp_server` with `gateway: true` first
copy what the bot had by default (`Registry.own`), so it keeps the rest.
Use `set_gateway_principal` with `mode: "custom"` to start empty or
`mode: "default"` to delete all its grants and resume inheritance.
`get_gateway_access` returns `{mode, all, servers: [{id, tools}], skills}`.
`Gateway.effective(principal)` provides
`{all, servers, skills}` to provisioning.

A `skill` grant names a local skill and
requires `tools: null`. A `server` grant allows prompts, resources and upstream skills. Its
`tools` is null for all tools or an array of original names, including an
empty array for none. The gateway checks access at listing and invocation.
An ungranted or disabled server's individual endpoint returns 404.

- `POST /gw/s/<id>/mcp` exposes one server's own tool and prompt names,
  schemas, descriptions, annotations, instructions, resource URIs and
  results. Use one client configuration entry per grant, named by id.
- `POST /gw/mcp` combines the available servers and their instructions. It
  prefixes tool and prompt names with `<id>_`. Splitting on the first
  underscore recovers the id. A resource or template uses
  `throne-gw://<id>/<original>` with the complete original URI or template
  appended verbatim. Treat the suffix as opaque, including escapes, query
  and fragment. `resources/read` removes the prefix and wraps returned
  content URIs. Throne adds `resultType: "complete"` when an upstream
  tool result lacks a result type.

All gateway MCP endpoints accept only `2026-07-28`. Send each POST with
`Content-Type: application/json`, `Accept: application/json, text/event-stream`,
`MCP-Protocol-Version: 2026-07-28` and `Mcp-Method` matching the JSON-RPC
method. Mirror the name or URI in `Mcp-Name` where required. Set
`io.modelcontextprotocol/protocolVersion` and
`io.modelcontextprotocol/clientCapabilities` in `params._meta` on each request.
Use `server/discover` for capabilities and instructions. There is no
`initialize` handshake or gateway session.

Upstream, `protocol.ts` and `client.ts` handle Streamable HTTP JSON and SSE.
Legacy upstream connections use `initialize`,
`notifications/initialized`, negotiated version and session headers, and
one reconnect on session loss or version error. Any failed discovery probe
except authentication failures, HTTP 429 and errors with `Retry-After` falls
back to legacy initialization.
Throne answers legacy pings. Forced discovery opens a new session and waits
for calls on the previous session to finish before sending DELETE.

A server with `transport: "stdio"` is a command throne runs (`stdio.ts`), with
`command`, `args`, `cwd` (absolute; blank is the home folder), `env` (plain
values only: `op://` and `env:` there are refused) and `secrets` (names in
Settings › Connections › Secrets, each read for `gateway <id>` and handed over as the
variable of that name). It has no `url`, `auth: "none"` and `mode: "shared"`:
one process serves every caller. It speaks newline-delimited JSON-RPC on stdin
and stdout under a legacy `initialize`; stdout lines that are not JSON are
skipped, stderr is drained and its last line, secrets masked, is the status
message when the process fails. Locally it gets only `PATH`, `HOME`, `USER`,
`SHELL`, the locale, `TMPDIR` and `XDG_RUNTIME_DIR` of throne's environment.
With `host` it runs on that herdr-core machine (`machine.list`): through
`ssh <target>`, or through a `via` machine's command, which takes a script as
its last argument. The script reads the environment from stdin (base64
`NAME=value` lines up to an empty one), so no value is in an argv on either
side, then starts the command from the remote login shell. The process starts
on the first call or sync. One that exits fails the calls in flight and is
started again by the next call or the catalog's next sync, with the usual
backoff when it keeps failing to start. Each request carries a progress token
of its own upstream, mapped back to the caller's, since callers share the
process. A manual refresh starts a new process and lets the old one finish its
calls first. A saved change, removal or throne's stop (`Gateway.stop`) ends it
at once: SIGTERM, then SIGKILL after three seconds.

`catalog.ts` warms enabled servers at startup and after edits with up to
four staggered background jobs. It re-lists expired catalogs after 60 seconds
or inline list-change notifications, keeping the current session and serving
cached results during refresh. A sync has 20 seconds. Aggregate lists wait
up to 500 ms for unsynced servers. Transient failures keep the cached catalog.
Each server backs off exponentially with jitter from about five seconds to
ten minutes, respecting longer `Retry-After` delays. The status message gives
the retry time for sign-in and secret lookup errors. Success, configuration
or credential changes and manual refresh reset the delay. Manual refresh
repeats discovery. Background sync skips `needs_auth` until an edit, sign-in
or manual refresh. Calls have a 120-second timeout.
A disconnected client or unambiguous `notifications/cancelled` aborts the
matching upstream call. JSON responses and SSE streams have a 32 MiB limit.
JSON-RPC operation errors use HTTP 200 and preserve upstream codes and safe
messages. Malformed JSON and metadata or mirror errors use HTTP 400.
A tool POST with a progress token gets matching progress over SSE
and the final response or error. There is no GET subscription stream.
`dispatch.ts` accepts extra aggregate methods and capabilities. `Gateway.callTool`
enforces the same grants for callers inside the process.

Only the local listener accepts `env:NAME` or `op://…` in bearer tokens,
header values and OAuth client secrets. Access admins can supply typed
values. `credentials.ts` caches resolved references in memory for 30 seconds
and clears them on edits and authentication failures. Credentials, client
registrations and tokens live under `gateway:` keys in `secrets`. The
`per_user` mode maps Access admins, the local owner, bots and agents to
`local-owner`. The SDK discovers the authorization server and uses S256
PKCE. Throne uses the advertised `resource` for authorization and token
requests when it matches the upstream origin and covers its path on a
segment boundary. A final slash is optional for comparison. Legacy servers
without protected-resource metadata omit the resource parameter.

Throne prefers a manual `clientId`, then a Client ID Metadata Document
(CIMD) when enabled and advertised, then dynamic client registration.
Dynamic registrations are reused for matching issuer, metadata, redirect
URI, scope and resource. A failed start returns HTTP 409 with `{error, reason}`.
The server row shows the message and Sign in to all lists skipped servers.
For `registration_refused`, check the provider’s redirect URI allowlist.
For `no_registration`, register a client with the provider and supply its
ID and optional secret. The SDK negotiates `client_secret_basic` or
`client_secret_post`. For Google offline access, set the required scopes and
`authParams` to `{"access_type":"offline","prompt":"consent"}`. Enter these
as `access_type=offline&prompt=consent` in the form.

`cimd` defaults to false. The local and Access listeners serve public JSON
at exactly `GET` or `HEAD /gw/oauth/client-metadata.json` even when disabled.
Configure a Cloudflare Access bypass for just that document. Keep the callback
protected. An empty `clientMetadataUrl` uses this path on the effective callback
origin. For external hosting, serve the same document with `client_id` set to
its own canonical HTTPS URL and save that URL in Settings. Use Check before
enabling CIMD. It fetches the saved URL without credentials or redirects and
checks the public client ID, name, redirect URI, grants, response type and
`none` authentication method. `needs_client_metadata` indicates that automatic
registration requires this setup.

The callback is `GET /gw/oauth/callback` under the configured `redirectBase`
(HTTPS or loopback origin). An empty value selects `https://<publicHostname>`
(`THRONE_PUBLIC_HOSTNAME` or the first `THRONE_HOSTNAMES` entry), falling back
to `http://127.0.0.1:<THRONE_PORT>`. A pending sign-in is valid once, for a
day, and survives a restart. An administrator whose browser cannot reach the
callback (an agent on the admin `/mcp`) passes the redirect URL to
`complete_gateway_server`, which makes the same checks. Refreshes run once per credential on use within
30 seconds of expiry or after a 401. Network and server failures
preserve the tokens for retry. An `invalid_grant`, `invalid_client` or
`unauthorized_client` refusal first rereads the stored credential, in case
another process on the database refreshed it. Otherwise the same refresh token
is tried again after 5 and then 10 seconds (calls in between are refused
without asking the server), and its third refusal ends the sign-in, as a
missing refresh token does at once. Ending a sign-in never deletes the
credential: throne stores the reason with it, logs it once, shows it on the
row as `needs_auth`, and refreshes it no more until a sign-in replaces it or
Refresh in Settings retries it. A 401 after refreshing a rejected access token
ends only that call. An upstream success clears earlier refusals. Each stored
sign-in names the state directory of the throne that made it (`home`); a throne
started on a copy of that database never refreshes it, because the server
rotates the refresh token on use and the copy would end the original's
sign-in.

### Agent Skills

Configure ordered absolute directories or `~/` paths with `set_gateway_skill_roots`.
The default is `<stateDir>/gateway-skills`, created on demand. `skills.ts` scans
immediate subdirectories asynchronously for `SKILL.md`. It refreshes the
snapshot after 30 seconds, reuses directory entries and file digests when
metadata is unchanged, and invalidates the snapshot on root changes.
Startup waits at most three seconds for the first scan. Provisioning can
run with an empty skill list while the scan completes.
The first valid skill with a given name wins. Invalid metadata, symlinks,
special files, shadowed names and size limits appear in `problem`. Each skill
can contain up to 512 files and 16 MiB. Valid skills that exceed Claude Code's
100 skills per server, 100 KB per file, 400 KB per skill or text-only limits
remain visible over MCP. `gateway.skills.granted(principal)` returns only
problem-free local skills for provisioning.

Use `POST /gw/skills/mcp` as the `skills` server for granted local skills.
`server/discover` advertises the
[Skills extension](https://github.com/modelcontextprotocol/ext-skills)
under `capabilities.extensions["io.modelcontextprotocol/skills"]` alongside
`resources`. `skills/list` pages 25 complete entries at a time. `skills/get`
accepts a `skill://<name>/SKILL.md` URI directly. `resources/read` serves
exact file bytes from the snapshot. `resources/directory/read` takes a
directory URI without a trailing slash and lists its direct children.

A server endpoint forwards its upstream's Skills methods. The aggregate
includes local skills and prefixes upstream skill URIs with the server id,
as in `skill://docs/team/refunds/SKILL.md`. When a local skill name matches
an upstream id, its aggregate URI starts with `skill://_local/` to keep the
two trees distinct. For static manifests the gateway reads
up to 16 MiB per skill to compute sizes and SHA-256 digests. It caches
rewritten manifests for one minute across pages. Dynamic manifests retain
`"dynamic"`. The aggregate advertises directory reads only if every visible
skills upstream supports them. Skill contents and scripts are untrusted.
Clients verify manifests and obtain approval before activation.

### Aggregate code mode

`codeMode` applies only to `/gw/mcp`. The default `opt_in` requires
`?codemode=search_and_execute`. `default_on` lets callers opt out with
`?codemode=off`. `off` and `enforced` ignore the query parameter.
Prompts, resources and skills stay available. The tools are
`portal_codemode_search` and `portal_codemode_execute`. Both accept
`{code: string}` with an async arrow function or function body.

Search with `return codemode.search("calendar")` for up to 50 ranked matches
and `total` and `truncated`. `codemode.tools()` lists granted definitions. Above 100 tools
it returns names, servers and up to 100 characters of the first description
line. Search returns full definitions. A definition too large for a 1 MiB
message gets a shortened description, `schemaOmitted: true` and a log warning.
If its name alone is too large the worker skips it.
`codemode.describe(name)` renders a TypeScript signature. Each name combines
server id and tool name with `_`, maps punctuation to `_`, and prefixes a
leading digit with `_`. Collisions get numbered suffixes and a log message.
Execute with `return await codemode.calendar_list({})` or use `Promise.all`.
Each call goes through `Gateway.callTool` with the request principal.
Results carry `status` (`completed` or `error`), `result` or `error`, and
`logs` in structured content and JSON text.

`codemode.ts` starts a Bun worker per execution, with four concurrent workers
and a `busy` error at capacity. Each worker indexes bounded batches outside
QuickJS and returns requested search results through a host function. `codemode-worker.ts` runs
QuickJS there and passes calls, logs and results through messages. The main
thread checks tool grants, aborts pending calls and terminates the worker at
the deadline. QuickJS also checks the deadline with its interrupt handler.
`bun build --compile` takes both `packages/server/src/main.ts` and
`packages/server/src/gateway/codemode-worker.ts` as entry points. The
single-file WASM variant embeds QuickJS in the binary. Only JSON crosses
the guest boundary. Limits are 60 seconds, 32 MiB of QuickJS memory, 32 calls,
1 MiB per message and 100 log lines totalling at most 8192 characters
plus name collision warnings.

### Gateway administration

`gateway/actions.ts` serves these admin actions through `/mcp` and `/api`.
The wire schemas live in `packages/protocol/src/gateway.ts`. Send JSON for
writes, with path parameters included as arguments on MCP. The last four act
on one enabled upstream as the administrator, with the same checks and
credentials as `/gw/s/<id>/mcp`, so a session holding only throne's admin tools
can use an upstream without a helper agent.

| Tool                            | HTTP under `/api/gateway/`            | Input besides path                                                                    | Result                                           |
| ------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `list_gateway_servers`          | `GET servers`                         | none                                                                                  | `{servers: GatewayView[]}`                       |
| `get_gateway_server`            | `GET servers/:id`                     | none                                                                                  | `GatewayServerDetail`                            |
| `list_gateway_skills`           | `GET skills`                          | none                                                                                  | `GatewaySkills`                                  |
| `set_gateway_skill_roots`       | `PUT skill-roots`                     | `{roots: string[]}`                                                                   | `GatewaySkills`                                  |
| `get_gateway_settings`          | `GET settings`                        | none                                                                                  | `GatewaySettings`                                |
| `set_gateway_settings`          | `PUT settings`                        | `{codeMode?, redirectBase?, clientMetadataUrl?, cimd?, agentsDefault?, botsDefault?}` | `GatewaySettings`                                |
| `check_gateway_client_metadata` | `POST settings/check-client-metadata` | none                                                                                  | `{ok, status, problem}`                          |
| `set_gateway_server`            | `PUT servers/:id`                     | `GatewayInput` fields                                                                 | `{server: GatewayView}`                          |
| `remove_gateway_server`         | `DELETE servers/:id`                  | none                                                                                  | `{ok: true}`                                     |
| `connect_gateway_server`        | `POST servers/:id/connect`            | none                                                                                  | `{authorizationUrl: string}`                     |
| `complete_gateway_server`       | `POST servers/:id/complete`           | `{callbackUrl?}` or `{code?, state?, iss?, error?}`                                   | `{server: GatewayView}`                          |
| `disconnect_gateway_server`     | `POST servers/:id/disconnect`         | none                                                                                  | `{ok: true}`                                     |
| `refresh_gateway_server`        | `POST servers/:id/refresh`            | none                                                                                  | `{server: GatewayView}`                          |
| `list_gateway_tools`            | `GET servers/:id/tools`               | none                                                                                  | `{tools, prompts, resources, resourceTemplates}` |
| `call_gateway_tool`             | `POST servers/:id/tools/:tool`        | `{arguments?}`                                                                        | the upstream's `CallToolResult`                  |
| `read_gateway_resource`         | `POST servers/:id/resources/read`     | `{uri}`                                                                               | the upstream's `ReadResourceResult`              |
| `get_gateway_prompt`            | `POST servers/:id/prompts/:prompt`    | `{arguments?}`                                                                        | the upstream's `GetPromptResult`                 |
| `list_gateway_grants`           | `GET grants`                          | none                                                                                  | `{grants: GatewayGrant[], custom: string[]}`     |
| `set_gateway_principal`         | `PUT principals`                      | `{principal, mode}`                                                                   | `{principal, mode}`                              |
| `get_gateway_access`            | `GET access?principal=…`              | none                                                                                  | `GatewayAccess`                                  |
| `set_gateway_grant`             | `PUT grants`                          | `{principal, kind, target, tools}`                                                    | `{grant: GatewayGrant}`                          |
| `remove_gateway_grant`          | `DELETE grants`                       | `{principal, kind, target}`                                                           | `{ok: true}`                                     |

`GatewayInput` requires `id` (`^[a-z0-9][a-z0-9-]{0,62}$`, with `skills` and `_local` reserved), `name`,
`description`, `enabled`, an HTTPS `url` without query, fragment or
userinfo, `auth` (`none`, `bearer`, `headers`, `oauth`) and `mode`.
`clientId`, `authParams` (public string map) and `scopes` (string array) are optional. Supply `bearer`,
`headers` (string map), or `clientSecret` as write-only credentials. Omit
`clientId` for automatic registration. Replacing URL, auth, mode, client id,
client secret or scopes clears stored credentials across users. Disconnect
forgets the selected credential. `GatewayView` shows public configuration,
`createdAt`, `updatedAt`, `secretSet`, `clientSecretSet`, `status`
(`syncing`, `connected`, `needs_auth`, `error`, `disabled`), `message`, `toolCount`,
`promptCount` and nullable `lastSync`. Times are Unix milliseconds. Listing
reads cached status immediately. `syncing` indicates a pending first sync.

`list_bot_mcp_servers` includes grants marked `gateway: true, managed: true`.
On `set_bot_mcp_server` and `remove_bot_mcp_server` pass `gateway: true`,
`name` (bot) and `server` (upstream id), with optional `tools` when setting.
A grant changes access immediately. Restart the bot to apply its server list.

### Harness configuration

`gateway-handoff.ts` asks the gateway for the principal's effective access.
By default, local Claude Code and omp agents and bots receive all
enabled servers and local skills. Principals in custom mode receive their
explicit grants, and the rest follow `agents` or `bots` once that default is
`custom`. Each enabled server gets its own
HTTP entry under its id, even while it needs authentication or is in error.
For example, `notion` points to `/gw/s/notion/mcp`. Claude Code also gets
`skills` at `/gw/skills/mcp` when it has local skills. No upstream credentials
enter the harness. Starts and resumes use the current listener address.

- `provision.ts` reconciles a bot's 0600 `.mcp.json` on connect and every
  start. Each entry uses the base URL and Authorization bearer of `/bot-mcp`,
  including the forwarded bots listener on a remote machine. `throneGateway`
  tracks the managed names. A hand-written server wins a gateway name conflict.
  `list_bot_mcp_servers` shows the direct entry and a separate gateway row
  with `conflict: true`. Gateway rows report `granted`, `enabled`, `written`
  and `needsRestart` from effective access, the file and the running terminal's
  launch labels. `inherited: true` marks default access. Revoking, disabling or
  removing a server drops its managed entry at the next connect or start.
  Invalid JSON or a malformed `mcpServers` leaves the file intact at start.
  Strict bots launch with an empty config. The listing reports a `problem`.
  Explicit `connect_bot` saves an invalid file as a unique 0600
  `.mcp.json.bak.<timestamp>.<uuid>` before replacing it and reports the
  path in `connected.backup`. It refuses to replace user entries when both `throne`
  and `throne-tools` are occupied.
- Local Claude Code agents get `--mcp-config` with a private file of their
  gateway servers on create and resume, including resumes from Done. This
  leaves Claude's own configuration enabled. SDK and remote agents receive no
  gateway config.
- `omp-mcp.ts` uses `<cwd>/.omp/.mcp.json` (or `.omp/mcp.json` if the first
  is tracked). Git ignores a generated file through `info/exclude`. Throne
  leaves tracked files alone and needs one untracked path. Entries in either
  project file and the user's native omp MCP files take precedence.
  `omp_projects` stores each live launch's folder and server ids. The shared
  file contains their union. `throneGateway` records generated URLs so edits
  by the user survive cleanup. When the last agent leaves, throne removes its
  entries and deletes an empty file it created. omp loads local skills via
  one `--skill=<dir>` per grant.

Both local harnesses send `X-Throne-Terminal` from `${HC_TERMINAL_ID}` to the
loopback listener, so the gateway checks each process's own access. Access
changes take effect immediately. Claude Code reads new entries on restart.
In omp, `/mcp reload` rereads the current project file. A grant change alone
does not rewrite a running agent's file or reload its session.

An administrator can pass `gatewayServers: ["notion"]` and
`gatewaySkills: ["summarize"]` to `create_agent`. The supplied selection
replaces the defaults for both kinds. Omit both to inherit the defaults.
Through `/bot-mcp`, the `create_agent` of a bot that does not get everything
takes a custom copy of its effective servers, tool allowlists and skills at
launch, even when empty. A bot that gets everything creates agents with the
usual agent defaults. This restriction
controls what throne hands the bot and its agent. It provides no sandbox or
isolation from files, local listeners or other tools the process can reach.

Throne records grants when herdr-core returns an address. Fleet reconciliation
keeps them until the terminal appears and while its record exists, including
a finished terminal available to `resume_agent`. Only live terminals keep omp
project entries. `parked.gateway` records the custom selection or JSON `null`
for inherited defaults under the archive id, independent of address reuse.
Resuming restores that selection to the new terminal. Deleting an agent, bot
or archive clears its own saved access.

## Working on it

Installs, checks, tests and builds run in this directory's isb sandbox
(`isb.yaml`), never on the host. The server runs on the host.

Every checkout has a sandbox of its own, so agents in different worktrees
never build, test or deploy each other's tree. `infra/src/checkout.ts` names
it from the checkout's path (`THRONE_SANDBOX`, `throne-<tail>-<hash>`); the
package.json scripts and the tools set that name, and `isb.yaml` refuses to run without it.
A bare isb command is `scripts/isb.ts` in place of `isb`: `scripts/isb.ts ps`,
`scripts/isb.ts exec dev -- …`. A new checkout needs `bun run setup` once:
Alchemy's `sandbox` target (`infra/sandbox.ts`, the `Lasso.IsbSandbox`
resource) makes the sandbox, or reuses the one there, and readies it: its
packages, the test Postgres, what the layout check needs (this machine's `hc`
and a headless Chrome) and what the desktop app's checks need (Rust,
sccache, WebKitGTK). Commands run there with the node and bun package.json pins
(`scripts/toolchain.sh` installs them when missing). Its state is in the checkout's git directory, and
`bun infra/sandbox.ts destroy` removes the sandbox by its name. The sandboxes of
checkouts that are gone expire by themselves; `isb prune -l throne.checkout
--missing-path -y` removes them now.

A claude.ai cloud session (`CLAUDE_CODE_REMOTE=true`) is its own sandbox, with
no isb: `.claude/settings.json` runs `bun run setup` as it starts, which readies
the machine itself (herdr-core from releases.herdr.dev), and the same scripts
run directly on it. `dev`, `plan`, the deploys, the releases and the desktop and
mobile apps' `dev`, `test` and `release` tasks need titan or minime, and say so
and stop there.

```sh
bun run setup
bun run check      # tsc, oxlint, oxfmt --check
bun run test       # includes the Chrome journeys, server, chat, mod, desktop and UI tests
bun run verify     # both at once; a pass on a checkout with nothing uncommitted lets deploy:script skip them
bun run build      # the UI, then one binary with the UI inside: dist/throne, and the model gateway's bundle
bun run dev        # the UI with hot reload at https://<tailnet name>:<port>/, talking to the throne on 127.0.0.1:8390
bun run dev --server       # the same, plus this checkout's server with hot reload (bun --watch)
bun run plan       # what a deploy would change
bun run deploy     # install what dist/ holds; the host restarts what changed
bun run deploy:script  # build in the sandbox (checks first unless verified), then deploy
bun run deploy:yes # the same with the plan approved up front, where nobody can answer a prompt
```

Prefer a journey in `packages/server/e2e` for new behavior that crosses the UI,
HTTP, storage or terminal boundary. Start with the user's action, wait for an
observable result, and check it from the other side (the other editor, the
agent, or a fresh server). Don't resolve a UI command by hand in these tests.
Keep focused tests for cases such as malformed input, access rules and races.

The server's Bun tests discover the browser journeys like any other test.
They build the UI once and run each journey with
a private home, Postgres database, herdr-core, Throne process and Chrome profile.
No model account is needed. The browser sees the same HTTP and WebSocket
listeners as a normal session. `bun run setup` supplies Chrome and copies
`hc` into the sandbox; have `hc` on the host's PATH before installing.

`bun run test` is the full suite (`bun test` at the root is bun's own runner,
not this).
`bun run verify` adds the static checks. CI and an unstamped deploy call the
same job list, `infra/verify/jobs.ts` (`bun infra/verify/jobs.ts all`). Wrap runs `bun run verify` once for
the tree it lands. A focused run during development is not a release gate.

`bun run dev` (`scripts/dev.ts`) runs Vite in a sandbox of its own
(`isb.dev-web.yaml`, so ending it never stops the build sandbox), published
on the first free loopback port from 5173 and put on the tailnet over HTTPS
by `tailscale serve` on the same port; it prints the URL. Vite passes `/api`
and the `/ws` terminal sockets to a running throne's local listener
(`THRONE_DEV_BACKEND=<port>` for another than 8390), speaking for the page as
the backend's own origin only when the request came from the dev page, so a
foreign origin is still refused. The UI reloads as its files change. One run
per worktree; the sandbox stops when the run ends or whoever started it goes
away.

With `--server` (or `THRONE_DEV_SERVER=1`) the run also starts this checkout's
server on the host with `bun --watch`, on the first free loopback port from
8291, and points Vite at it, so a server edit is live in about a second with
no deploy. It is the run's child and ends with it, even when the run is killed.
It shares production's database and herdr-core, so it starts with
`THRONE_RUNNER=0`: it connects to production's `THRONE_DATABASE_URL` (from
`/etc/throne.env` when its own environment has none), and the once-only work stays with production, which holds the
runner lease (`packages/server/src/lease.ts`, a row in the database renewed
every 5 s, taken over 30 s after its holder goes quiet) — the bot supervisor,
the admin's agent notifications and the trust dialog's answer — and chat's
loops, which hold their own lock. It shares production's tap too (its
socket is in the same state folder), so an agent it starts streams when
`throne-tap.service` runs; `throne tap` from the checkout stands in for it. It reads production's settings from that
database (Settings, below), never bringing any in, and never takes its Access
or bots listeners. Bots keep talking to production. Claude Code agents
started here use this checkout's `mod/`. The explicit `THRONE_DEV_MOD_DIR`
overrides the installed plugin check. Start a new agent from the dev page to try draft handoff:
existing agents still connect to the server that started them. A server
change that production should run still needs a deploy.

## The desktop app

`desktop/` is a Tauri 2 app: one window that shows a throne server's own UI,
for macOS, Windows and Linux. It carries no UI of its own except
`desktop/connect/index.html`, the page that asks which throne to open (a
Cloudflare Access address over https, or http on loopback, `.local` or the
tailnet) and remembers the recent ones (`servers.json` in the app's config
folder). Everything else is the server's page.

- **What a page may ask of it.** The window's page is remote, so the app adds
  a capability at runtime for the chosen server's origin only (`grant` in
  `src-tauri/src/lib.rs`): notifications and the `desktop_info`,
  `switch_server` and `notify` commands. The connect page alone may call `servers`,
  `connect` and `forget` (`capabilities/connect.json`). `build.rs` gives each
  app command its own permission.
- **Notifications.** A webview has no service worker, so Web Push cannot
  reach it. The UI raises the Inbox itself there (`packages/ui/src/desktop.ts`):
  each Inbox item that entered after the page opened, of a kind chosen for
  "This app" in Settings › Notifications (kept in the page's local storage),
  in `inboxNotice`'s words, while the window is not focused, through the
  app's `notify` command. On macOS that posts through UserNotifications
  (`src-tauri/src/mac_notify.rs`), which asks for leave once at launch and
  needs the Developer ID signature (an ad-hoc signed debug build is refused);
  the notification plugin's NSUserNotification no longer reaches Notification
  Center there. Windows and Linux use the plugin. Clicking a notification
  opens its item's page (`url`) on the server; an ask's is Now with the
  Inbox's carousel open at that ask (`askLink`, `/now?ask=<id>`). Closing the window hides it to
  the tray, so the page keeps running and notifying; Quit (tray, ⌘Q) ends it.
  `agent_notify` and `bot_recovered` are not Inbox items, so they reach phones
  and browsers only. A raised notification is not withdrawn when its item
  leaves the Inbox.
- **Links.** A link that opens a new window goes to the default browser.
  `throne://<path>` opens that path on the current server, and only there:
  a link that would leave the server opens its root (`on_server`). The window reports
  a browser's user agent (plus `Throne/<version>`), so Access's identity
  provider does not refuse it as an embedded view.
- **Version.** `tauri.conf.json` reads throne's version from `package.json`;
  `throne-desktop --version` prints the
  one it was built as, which the Mac release checks.
- **Updates.** The updater reads
  `releases/latest/download/latest.json` at launch and every six hours, and
  installs a newer version for the next launch. On macOS it downloads it and
  installs it as the app quits (`install_waiting`): macOS refuses Accessibility
  on a running app whose bundle was replaced, so window managers could not move
  its window. Its public key is in
  `tauri.conf.json`; the private key is `LASSO_DESKTOP_UPDATER_KEY` (and
  `_PASSWORD`) in minime's fnox and the repository's
  `TAURI_SIGNING_PRIVATE_KEY` secret. Without it a build still runs, with
  `tauri.no-updater.conf.json`, and makes no update archive.

```sh
bun run check                 # includes cargo fmt --check and clippy for desktop/
bun run test                  # includes cargo test
bun run desktop:dev           # build a debug app on minime and open it there
bun run desktop:release <version> --no-upload   # a signed, notarized build, kept in desktop/dist
```

The sandbox builds the Linux side for the checks (`bun run setup` puts
Rust and WebKitGTK in it). Releases:

An app release is made on demand, for a version already tagged; a wrap builds
none. Run both of these:

- **Windows and Linux**: `gh workflow run release.yml --ref v<version>`. Its `desktop` job
  (`tauri-action`) attaches the NSIS installer, MSI, AppImage and .deb and
  their update signatures, plus copies under names without the version for
  the README's links; then the `updater-json` job writes `latest.json` from
  those signatures, once. Windows builds are not code-signed.
- **macOS**: `bun run desktop:release <version>` from titan (Alchemy's
  `mac` target, `infra/release.ts`: the `Lasso.MacApp` and
  `Lasso.GitHubRelease` resources) syncs
  `desktop/` and `package.json` to minime
  (`~/builds/throne-tauri`, or `THRONE_MAC_DIR`) and runs
  `desktop/scripts/release-mac.ts` there with bun: a universal build, signed with the
  Developer ID (Recap's certificate, team JF4UNR89NW, imported from fnox into
  a keychain made for the run), notarized with the App Store Connect key and
  stapled; then the DMG, signed, notarized and stapled too. It attaches
  `Throne-<version>.dmg`, `Throne.dmg` and the update archive, and adds the
  Mac to the release's `latest.json` once it names Windows and Linux. The release
  workflow creates each release without marking it Latest; the same run marks it once the DMG,
  the Windows and Linux installers and a `latest.json` naming every platform are attached, so
  `releases/latest/download/` links never 404, and leaves a newer Latest alone. Each run asks
  the release first: a version that already carries the Mac app is not built again, so running
  it again changes nothing, and finishes one a run left half done (a `latest.json` the workflow
  wrote over gets the Mac back). `-- <version> --plan` shows what it would do;
  `bun infra/release.ts check-mac <version>` fails unless the release carries the Mac app.
  No GitHub runner reaches the Mac: the repository is public.

## The iPhone app

`mobile/` is a Capacitor app for iPhone that does what the desktop app does
there: it shows a throne server's own UI. Its only page is
`mobile/connect/index.html`, the desktop's connect page at phone size (16 px
fields, so iOS never zooms): it asks which throne to open, under the
desktop's rules (`https`, or `http` on loopback, `.local` or the tailnet),
remembers the recent ones in `UserDefaults` and opens the last one at launch.
The app record in App Store Connect is **Throne Bots** (bundle
`com.orangecountyai.Lasso.ios`, Apple ID `6832812337`; the name Throne was
taken), and its home-screen name is Throne.

- **The shell** (`ios/App/App`). `Shell.swift` puts Capacitor's web view below
  the status bar and down to the bottom edge, as iOS lays out throne's Home
  Screen web app (status bar style `default`), so the UI's safe-area padding
  and its keyboard handling work unchanged; the web view is not resized for the
  keyboard, as in Safari. The status bar's strip, and what shows behind the
  keyboard, take the page's `theme-color` (KVO on `WKWebView.themeColor`), with
  light or dark status bar text to match. A server that does not load at all
  (no network, a wrong address, throne down) returns to the connect page,
  which says so.
- **The plugin** (`ThroneShellPlugin.swift`, `ThroneShell` in JavaScript):
  `servers`, `connect` and `forget`, as the desktop's commands, answered only
  for the bundled page. It also decides where a navigation goes: the server
  and anything a redirect reaches (Cloudflare Access, its identity provider)
  stay in the app; a new window, a non-web scheme, or a link tapped on throne's
  page that leaves the server opens in Safari. The web view appends a Safari
  user agent (`appendUserAgent` in `capacitor.config.json`) so identity
  providers do not refuse it as an embedded view.
- **From outside.** `throne://<path>` opens that path on the current server
  (`onServer`, as the desktop's `on_server`). The icon's **Switch Server**
  quick action returns to the connect page.
- **Notifications** (`Notifications.swift`, the server's `apns.ts`). A web
  view has no Web Push, so the app takes the same notifications through
  Apple's push service. Once a page of the current throne has loaded, the app
  asks for permission (iOS asks once) and gives that throne its device token
  from the page itself, `POST /api/push/apns` with the page's sign-in, on
  every launch. On the server the token is a device of the admin's like a
  browser: an `apns` subscription in chat's notifier, with its kinds in
  Settings › Notifications, behind the same `PushGate` (only what is in the
  Inbox, in `notice.ts`'s words, its tag as the collapse id). A tap opens the
  notice's page on the throne that sent it, an ask's at its card in Now's
  carousel (`askLink`); when its thing leaves the Inbox a
  silent push removes it. The server sends nothing until the four
  `THRONE_APNS_*` settings are set (Settings › Notifications › Advanced); the key
  may be a reference, such as the `THRONE_APNS_KEY_P8` field of the 1Password
  item the signing secrets are in. A Debug build's token is APNs's sandbox
  environment (`APS_ENVIRONMENT`, read in `App.entitlements`), a TestFlight
  build's production.
- **Version.** `release-ios.ts` sets `MARKETING_VERSION` from `package.json`
  and the build number from the UTC time (`YYYYMMDDHHMM`), on the command line.
  A release is one TestFlight build per version: `bun run mobile:release`
  (Alchemy's `ios` target, `infra/release.ts`, the `Lasso.IosBuild` resource)
  asks App Store Connect first and uploads nothing when it has processed a
  build of that version.

```sh
bun run mobile:dev        # a Debug build in minime's simulator, opened there
bun run mobile:test       # the UI tests (mobile/ios/UITests) on that simulator
THRONE_TEST_SERVER=<tailnet address> bun run mobile:test   # also opens a real throne (bun run dev serves one)
bun run mobile:release    # build, sign, upload to TestFlight, wait until Apple has processed it
bun run mobile:release --plan        # what that would do
bun run mobile:release --no-upload   # a signed archive only
bun run mobile:release builds        # recent builds, their state, and which TestFlight groups have the newest
```

Capacitor's packages and `cap sync` run on the Mac, which builds: the sync
copies `package.json` and `mobile/` to minime
(`~/builds/throne-mobile`, or `THRONE_MOBILE_MAC_DIR`) without
`node_modules` or build output. Xcode is the newest under
`/Applications` (`DEVELOPER_DIR`;
`xcode-select` there points at the Command Line Tools and is left alone), and
bun is `~/.bun/bin/bun`. Simulator builds go to
`~/Library/Caches/throne-mobile`, because a simulator cannot open an app on
a removable drive. The UI tests drive the installed app by bundle ID from a
separate XcodeGen project (`ios/UITests/project.yml`; XcodeGen 2.46.0 is
fetched into `mobile/build/tools` and checked against its SHA-256), with the
hardware keyboard disconnected so the software keyboard appears: the connect
page's field and Open stay above it, and with `THRONE_TEST_SERVER` a real
throne opens below the status bar and an agent's composer stays above the
keyboard. They focus fields and type nothing into throne.

**Signing** is manual, with what is on minime: the identity `Apple
Distribution: Stephan Fitzpatrick (JF4UNR89NW)` in
`~/Library/Keychains/throne-ios-signing.keychain-db` (in the user keychain
search list), and the App Store profile `Lasso iOS App Store` (UUID
`c1d1d347-466d-4675-8a58-5e8ed427177e`) installed in both
`~/Library/MobileDevice/Provisioning Profiles` and
`~/Library/Developer/Xcode/UserData/Provisioning Profiles`. The App target's
Release configuration names them in `App.xcodeproj`; they are not given on the
`xcodebuild` command line, which would reach Capacitor's Swift packages too.
`infra/src/release/ios.ts` streams the keychain's password (1Password
`op://titan/a6a2t5ez6pao5zzwmvbea4tbyu/LASSO_IOS_SIGNING_KEYCHAIN`) over ssh
stdin to `mobile/scripts/release-ios.ts` (run with bun there), which unlocks the keychain, checks the profile
(App Store, this bundle, this certificate, days left), archives and uploads.
The upload uses the App Store Connect API key from minime's fnox
(`RECAP_ASC_KEY_ID`, `RECAP_ASC_ISSUER_ID`, `RECAP_ASC_KEY_P8`, the key the
desktop app notarizes with), written to a mode-600 file for the run; titan's
read-only checks (`asc.py`) read the same key from that 1Password item. The
key's role can upload and read, not create certificates or profiles.

**Renewal.** The certificate (to 2027-11-09) and profile (to 2027-11-10) last
a year; `release-ios.ts` warns under 30 days. Renew on
https://developer.apple.com/account/resources: a CSR from the existing private
key in `~/.throne-ios-signing/` on minime (`openssl req -new -key <key> -subj
"/CN=Stephan Fitzpatrick"`), a new Apple Distribution certificate from it
imported into the signing keychain, then a new App Store profile named `Throne
iOS App Store` for `com.orangecountyai.Lasso.ios` with it, installed under its
UUID in both folders. The profile also grants Siri, push and an App Group; the
app claims none of them, which signing allows.

**Testers.** Builds reach the people in the app's internal TestFlight group
in App Store Connect (Apps › Throne Bots › TestFlight). They install the
TestFlight app on the iPhone and Throne from it.

## Deploying

throne's deployment is the `host` target of the one Alchemy program,
`infra/alchemy.run.ts` (stage `ALCHEMY_STAGE`, `prod`): the machine throne runs
on and what is in front of it. Each install's settings live in
`deploy.env` (git-ignored), beside `package.json`, else the host's
`~/.config/throne/deploy.env`, which every checkout deploys with: copy
`deploy.env.example` and fill it in. A secret there is an `op://` reference,
which the tools resolve with `op run`, so no secret sits in the file.

`infra/deploy.ts` (`bun run deploy:script`; `--plan`, `--hotfix`) builds throne in the sandbox (the
typechecks and tests first, unless `bun run verify` passed on this tree: its
stamp in the checkout's git directory names that tree), then deploys it with
`infra/host.ts`, holding the host's deploy lock throughout (a flock on
`~/.local/state/lasso-deploy.lock`: a second deploy waits for the first, a
hotfix takes the next turn, and the kernel drops it when its holder dies). It installs nothing older than what is installed (`NOT
INSTALLED`; `THRONE_DEPLOY_ALLOW_DOWNGRADE=1` does anyway). `bun run plan` shows
what a deploy would change; `bun run deploy` applies the stack with whatever
`dist/` holds.

`infra/host.ts` (`bun run plan`, `deploy`, `deploy:yes`) runs Alchemy on the host, never in a sandbox, since it
reaches the machine over ssh and does root's work with `sudo -n`. Nothing a
sandbox can write runs with that power: the checkout is mounted into its
sandbox, so the stack and the unit templates are taken from git (`git archive
HEAD infra deploy/host`; the object store is not mounted) into
`~/.local/share/lasso-infra/stack`, this user's only (`infra/src/stage.ts`,
which stages every target the same way, each into a folder of its own), and an edit to `infra/`
deploys once it is committed. Its packages are installed there from
`infra/bun.lock`, frozen and with no install scripts, by a pinned bun. The
stack's state is there too, its secrets (the env file's content) encrypted with
`ALCHEMY_STATE_PASSPHRASE`. Every run takes the host's deploy lock, plans too. Its exit status is Alchemy's; a plan with
changes waits for approval, and with no terminal Alchemy changes nothing and
the task fails (status 3); `--yes`, `CI=true` or `THRONE_DEPLOY_YES=1` approves
it up front. The stack holds:

- **The machine** ([`@execution-associates/alchemy-host`](https://github.com/execution-associates/alchemy-host),
  from npm), over ssh: `THRONE_HOST` (this machine's loopback by default,
  with the key `~/.ssh/alchemy_localhost`). `throne` and the mod in
  `~/.local/share/throne` (`THRONE_INSTALL_DIR`), with `throne`, `throne-ask` and
  `throne-ask-wait` linked to it onto the PATH; `/etc/throne.env`, its lines
  from deploy.env (`THRONE_ENV_KEYS` names them in order, each
  `THRONE_ENV_<NAME>`; those in `THRONE_ENV_SECRETS` stay `Redacted`, so only
  the file's sha256 is in state); and `throne.service`, `throne-tap.service`
  and `throne-llm.service`, rendered from `deploy/host/*.service.in`. A unit
  restarts only when what it runs changed: throne for its binary, mod or
  environment, the tap for its own code, the gateway for its bundle or
  environment. A plan reads the machine as it is, so a file changed by hand
  shows as a change, and a deploy puts it back.
- **The database**: throne's Postgres. With `THRONE_DB_NAME`, an isb database
  on the host published on loopback (`Lasso.IsbDatabase`, the rest defaulting
  to org `default`, project `throne`, database and user `throne`,
  `127.0.0.1:5432`, each overridable as `THRONE_DB_…`): adopted when it exists,
  refused without a change when its settings differ, created otherwise; its
  password goes from isb into the user's `~/.pgpass` on the host, never
  through the deploy. Without it, `THRONE_ENV_THRONE_DATABASE_URL` names a
  Postgres anywhere, and no isb is needed. Its backups are the host's:
  titan's nightly database dump covers isb databases.
- **Cloudflare**: the `THRONE_DOMAIN` CNAME to your tunnel (`CLOUDFLARE_TUNNEL_ID`)
  and the Access application in front of it, adopted when they exist
  (`THRONE_ACCESS_APP_ID`) and made otherwise, admitting `THRONE_ADMIN_EMAILS`. Only
  the app's identity is declared, plus its policy when `THRONE_ADMIN_EMAILS` is set;
  its other settings keep their live values. Both are protected: a plan that would
  delete or replace them fails. The tunnel's ingress (the domain to throne's Access
  listener) is the tunnel's own config and is not part of the stack.
- **`LassoRuntimeToken`**: an account token limited to Access apps and policies,
  for throne itself, written into `/etc/throne.env` as `THRONE_CLOUDFLARE_API_TOKEN`
  and `THRONE_CLOUDFLARE_ACCOUNT_ID`; throne brings a new one into its database when
  it starts (Settings). Creating it needs a deploy token with "API Tokens
  Write"; `THRONE_INFRA_TOKEN=0` deploys without it.

`THRONE_INFRA_READONLY=1` makes every Cloudflare API call other than a read fail
before it is sent, for proving that a deploy writes nothing there.

### Rolling back bots' jobs

A release that keeps bots' jobs in `chat_jobs` can be deployed over this one
(`THRONE_DEPLOY_ALLOW_DOWNGRADE=1`) with nothing to undo in the database: it
fires from `chat_jobs` and writes its mirrors over the jobs those rows name.
Under it, edits made to bots' jobs here are absent, jobs made here do not fire,
and a one-off that fired here in the last hour may fire again. Deploying this
release again moves each mirrored job back from its `chat_jobs` row, at the
next time that row holds; check the log for `was not moved` and the Inbox.

## Settings

Settings is six sections (Appearance, Agents, Models, Notifications,
Connections, Server), each a list of rows. A row says what it is set to now and
opens in place, one at a time; the open one is in the address
(`/settings/agents/naming`), and an address of a section that is gone goes
where it went (`oldSettings`, `packages/ui/src/routes.ts`). Themes, MCP gateway
and Secrets are rows that lead to a page of their own. `settings/rows.ts` lists
every row with the labels of its fields: the sections, the search in the header
and the command palette all read it, so a new setting is added there and drawn
with `Setting` (`settings/Setting.ts`). A switch or a choice is saved at once,
what is typed with its row's Save. What is set once and left goes under its
section's Advanced.

Throne's own settings live in throne's database (`server-settings.ts`, its actions
in `api-server-settings.ts`) and are drawn in the rows they belong to
(`settings/ServerPanel.ts`). What tells one
process where to listen and which state to open stays in that process's
environment (`/etc/throne.env` for the service), since a dev server sharing the
database must not take production's ports. The Access listener's port is the
exception: it is a setting, so reaching throne from anywhere is set up in
Settings alone, and a dev server never opens it from the shared database
(`access-listener.ts`).

### In the database

On start, the throne that holds the runner lease brings each setting in from its
environment when the value there is new: one it has not brought in before (it
keeps a digest of what it took, never the value). A change made in Settings then
stays until that environment line itself changes, so a release that writes the
Cloudflare token into `/etc/throne.env` still lands it. The start's log names the
environment lines throne no longer reads: delete them when you like (a throne
rolled back to an earlier release still starts from them). A dev server
(`THRONE_RUNNER=0`) only reads.

The database's values are put back into the process's environment, so the code
reads `process.env.THRONE_…` as before. A live setting applies at once; the others
when throne restarts. A secret is kept in the `secrets` table and never served:
Settings shows only that one is set. The Access settings decide who reaches
throne, so they change only on the local listener (`set_access_settings`, `PUT
/api/server-settings/access`): refused through Access and the bots listener, and
never a tool behind Access. So does `connect_access` (`POST
/api/server-settings/access/connect`, Settings' "Set up with Cloudflare"): with
throne's Cloudflare token it adopts the self-hosted application at the public
host name, or makes one (remembered in `kv` as `access_front_app`) whose one
policy admits the admins and follows them when they change, then sets the team,
adds the audience and sets the listener's port to 8096 when none is set
(`Access.connectFrontDoor`, `cloudflare.ts`). An adopted application's policies
are never changed.

| setting                                   | section       | applies |                                                                                                                                      |
| ----------------------------------------- | ------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `THRONE_ACCESS_EMAILS`                    | Access        | at once | the admins: only they are admitted, and no service token; `/mcp` there is served to them only                                        |
| `THRONE_ACCESS_TEAM`, `THRONE_ACCESS_AUD` | Access        | at once | the Access team and application audiences that are accepted                                                                          |
| `THRONE_ACCESS_PORT`                      | Access        | at once | the Access listener's loopback port, for a tunnel; it opens once the team and an audience are set, and moves or closes with the port |
| `THRONE_ACCESS_SERVICE_TOKENS`            | Access        | at once | Access service tokens' client ids that are admitted (a secret)                                                                       |
| `THRONE_HOSTNAMES`                        | Access        | at once | extra host names the local listener answers to, comma-separated                                                                      |
| `THRONE_PUBLIC_HOSTNAME`                  | Access        | at once | the hostname bots are served under, `<hostname>/b/<bot>/` (default: the first of `THRONE_HOSTNAMES`)                                 |
| `THRONE_CLOUDFLARE_API_TOKEN`             | Access        | at once | throne's token for its bots' Access apps and policies (a secret); without it Access reads as not connected                           |
| `THRONE_CLOUDFLARE_ACCOUNT_ID`            | Access        | at once | the Cloudflare account those apps are in                                                                                             |
| `THRONE_VAPID_SUBJECT`                    | Notifications | restart | the contact Web Push services are given, a `mailto:` or `https:` URL                                                                 |
| `THRONE_ASK_PUSH`                         | Notifications | restart | `0`: an answer to an agent's ask is never typed into its terminal; agents pull it                                                    |
| `THRONE_PAGE_PUSH`                        | Notifications | restart | `0` holds page events for agents to read with `page_events` instead of typing them into terminals                                    |
| `THRONE_PAGE_QUIET_SECONDS`               | Notifications | restart | seconds to wait after the person types before delivering page events (0 to 86400 whole seconds, default 20)                          |
| `THRONE_APNS_KEY_P8`                      | Notifications | at once | the key that sends to the iPhone app through APNs, a secret or a reference (`op://…`)                                                |
| `THRONE_APNS_KEY_ID`                      | Notifications | at once | that key's 10-character id                                                                                                           |
| `THRONE_APNS_TEAM_ID`                     | Notifications | at once | the Apple developer team the key belongs to                                                                                          |
| `THRONE_APNS_TOPIC`                       | Notifications | at once | the iPhone app's bundle id, else `com.orangecountyai.Lasso.ios`                                                                      |
| `THRONE_LAUNCH_SHELL`                     | Machines      | at once | `0` starts programs with herdr-core's own environment instead of the login shell                                                     |
| `THRONE_MOD_DIR`                          | Machines      | at once | where the throne mod for Claude Code is installed from (default: the release's own)                                                  |
| `THRONE_NAMING_CLAUDE_MODEL`              | Agents        | at once | the Claude Code model that names agents when no naming endpoint is set (default `haiku`)                                             |
| `THRONE_ADMIN_PERSON`                     | Agents        | restart | the chat person the administrator is, by id or name, when several people own bots                                                    |

### Sending a secret to a host

An agent or bot calls a third-party API without the key reaching its model,
its environment or its transcript: the tap adds the key to each request on its
way out. A secret's `send` (Settings › Connections › Secrets, `set_secret`) is one exact host
name (no wildcard, address, port or `api.anthropic.com`), a header
(`Authorization`, `x-api-key`; never one of the connection's own) and its value
with `{secret}` where the key goes (`Bearer {secret}`). No two secrets are sent
to the same host as the same header.

The throne that runs the loops reads every value and hands the tap the send
rules, the masks (Secrets, above) and the sessions that unmasked which, over
`tap.sock` (`PUT /rules`), where they live in memory only
(`NetworkSecretsSync`). It checks the tap every 5 s and hands them over
whenever the tap's generation is not its own: when the tap restarted, and when
what it holds changed: a secret changed (in this throne or a dev server on the
same database), a session unmasked one, or a value read again every hour, so a
reference follows its secret, came out different. A secret that cannot be read
still has its host decrypted, and the tap answers its requests with a 502
saying why rather than sending them without it.

For a host a secret is sent to, a CONNECT to port 443 is decrypted with a
certificate from that host's own authority (`THRONE_STATE_DIR/tap/hosts/<host>`,
name-constrained to permit the host and exclude every name under it). Each
request goes on to `https://<host>` and nowhere else, whatever its `Host`
header says: the client's own value of the rule's header is dropped, then the
rule's is set (`tap-inject.ts`). Redirects come back to the client as they
are. When the last rule for a host goes, so do its authority and key, and its
CONNECTs are tunnels again. A set of rules the tap cannot take (an authority
it cannot make) leaves it as it was. Agents and bots trust `THRONE_STATE_DIR/tap/trust.pem`
(`NODE_EXTRA_CA_CERTS`): `api.anthropic.com`'s authority and each listed
host's, rewritten as hosts come and go at the same path. While a host is
listed they also get `SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE` and
`CURL_CA_BUNDLE` pointing at `system-trust.pem`, the system's authorities
(`/etc/ssl/certs/ca-certificates.crt` or the like) followed by throne's, made
again at each tap start and each change, since those variables replace the
system's file rather than add to it. Once made it is never removed, so the
sessions that name it keep the system's authorities after the last host goes.

What it covers and what it does not:

- A session trusts the authorities it was started with. One started before a
  host was added fails TLS to that host until it is restarted or resumed; a
  bot, until it restarts (`restart_bot`). `api.anthropic.com`'s authority never
  changes, so the Chat and Remote Control are untouched by a rule.
- Only clients that use the proxy and trust those files get the key: Claude
  Code and Bun's `fetch`, curl, Python's `requests` and `httpx`, Go. Node's own
  `fetch` and `https` ignore `HTTPS_PROXY` unless the program sets up a proxy
  agent (or Node runs with `NODE_USE_ENV_PROXY=1`); git uses its own
  authorities (`GIT_SSL_CAINFO`). A client that goes direct reaches the host
  without the key. Only HTTP/1.1 requests are passed on: no WebSocket upgrade.
- An agent or bot can use a key on its host, and the host's answer may echo
  it (an echo service will); the mask then keeps it from the model. Agents run
  as the person's own user, so one that sets out to can still read throne's
  database or the `op` CLI itself: this keeps keys out of models and
  transcripts, it is not a sandbox. Anything that reaches `127.0.0.1:8380` can
  send requests to a listed host with its key.
- An agent or bot on another machine, on a profile with `ANTHROPIC_BASE_URL`,
  or started with `THRONE_TAP=0`, goes out directly and gets no key.

### In the environment

| variable               |                                                                                                                                                                                                                 |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `THRONE_PORT`          | the local listener's port (default 8290). It trusts loopback.                                                                                                                                                   |
| `THRONE_LISTEN_ACCESS` | the Access listener's address, which wins over `THRONE_ACCESS_PORT`: every request there must carry a verified Cloudflare Access assertion, except GET/HEAD for `/healthz` and `/gw/oauth/client-metadata.json` |
| `THRONE_LISTEN_BOTS`   | a loopback listener serving only what bots reach with their own token; a bot on another machine reaches it through its ssh Host's `RemoteForward`                                                               |
| `THRONE_STATE_DIR`     | throne's own state (default `~/.throne/state`)                                                                                                                                                                  |
| `THRONE_DATABASE_URL`  | the Postgres server throne keeps its database on, such as `postgresql://throne@127.0.0.1:5432/throne`, its password in `~/.pgpass` (required)                                                                   |
| `THRONE_SDK_DIR`       | where agents on the API credits keep their spec, events, socket and spend (default `~/.throne/sdk`)                                                                                                             |
| `THRONE_CHECKOUTS_DIR` | where agents' worktrees go (default `~/.throne/checkouts`)                                                                                                                                                      |
| `THRONE_PROJECT_ROOTS` | folders searched for repositories, colon-separated (default `~/projects`)                                                                                                                                       |
| `THRONE_MODELS_FILE`   | the mod's subagent types (default `~/.config/throne/models.json`)                                                                                                                                               |
| `THRONE_THEMES_DIR`    | the person's own themes (default `$XDG_CONFIG_HOME/throne/themes`, i.e. `~/.config/throne/themes`)                                                                                                              |
| `THRONE_TAP`           | `0`: Claude Code agents and bots start without the tap, even while it runs (their Chats then show each reply once it is whole, and network secrets are not added)                                               |
| `THRONE_TAP_PORT`      | `throne tap`'s proxy port (default 8380), in the tap's own environment                                                                                                                                          |
| `THRONE_RUNNER`        | `0` for a throne beside production (a dev server): it never takes the runner lease, and reads settings without bringing any in                                                                                  |
| `THRONE_UI_DIR`        | serve the UI from a folder; a release binary carries it inside                                                                                                                                                  |

### Bot alerts

`alerts.ts` (actions in `api-alerts.ts`, Settings › Notifications and each bot's Alerts tab) is throne's
liveness alerting, judged on the supervisor's five-second tick by the runner lease's
holder only, with its verdict in `bot_alert_state` for every throne on the
database. A bot that should be running (not stopped, not held, kept running
or running now) is `gone` (no live terminal), `shell` (a terminal where
Claude Code reports nothing and the channel is silent) or `deaf` (throne
has not reached its terminal for 75 s, a chat event has waited longer than
`handle_within`, one of its `health_checks` fails, or one of its other
channels cannot reach throne); `starting` covers 90 s
after a launch, and `unknown` (herdr-core not connected) pages only after
three `down_after` windows. Transitions only: `down` after `down_after`
(120 s), `recovered` after `up_after` (60 s), optional reminders.

The other channels of a bot whose channels push through throne are judged by
`channel-watch.ts`, which looks at the bot's machine at most once a minute
(the probe in `botchannels.ts`, which also reads each process's `THRONE_URL`
from `/proc/<pid>/environ`) and at `chat_channel_seen`. Each channel its
launch names, other than throne-chat, fails when its process is not running
under the session, runs with no `THRONE_URL` or another address than throne's,
has checked in before and not for 3 minutes (or not since the bot started),
or says it holds events undelivered whose oldest has waited 15 minutes, or
whose count grew for 15 minutes. Each failure is a reason the bot is deaf,
naming the channel, so it pages like any outage; inside a launch's grace a
channel is not judged. A server that never checks in is judged on its
process and address alone. `check_bot_channels` is the same verdict on
demand (`passed`, `checking`, `failed`, `none`), and with `wait_seconds` it
waits while channels are still starting: a restart, harness move or
migration is done when it passed (`restart_bot` with `verify` waits for it).
`list_bot_connections` shows an omp bot's servers as omp finds them and
each failing channel's reason in its note.

A hold (`hold_bot`, `release_bot`; `hold_until`/`hold_reason` on the bot) is a
deliberate outage and not a stop: the supervisor does not bring the bot back,
`gone` and `shell` alert nobody and an alerted outage resolves at once, and a
bot that is up and deaf still alerts. Dismissing an outage
(`dismiss_bot_alert`, the down card's Dismiss; `dismissed` on
`bot_alert_state` holds its `down_since`) takes only that outage out of the
Inbox and off the admin's devices: channels, heartbeats and the supervisor
carry on, and the next outage shows again. Where alerts go: throne's own push to the
admin's devices (kinds `bot_down` and `bot_recovered`, the `push` setting),
and channels: `webhook` (signed JSON, `X-Lasso-Signature`), `slack` (a Slack
or Mattermost incoming webhook), `discord`, and `heartbeat`, bound to one bot
and pinged every `every` seconds while it is up with its `ping_secret` as a
bearer, so its monitor (Monicron) also goes down when throne does; it posts
the reason to `<url>/report` on an outage and pauses the monitor
(`<url>/pause`, `/resume`) while the bot is stopped or held. A channel's
secret fields are sealed with AES-256-GCM under `THRONE_STATE_DIR/alert-secrets.key`
and never returned (`secrets_set` names them); errors are scrubbed of URLs and
secret values before they are stored or logged. Each bot inherits the default
channels, chooses its own, or routes nowhere (`set_bot_alerts`). The current
throne's email and Telegram channels are not here.

### An agent's pane

An agent's or a bot's page is one pane: the agent (its chat or its terminal:
the one last switched to, kept in throne's UI state, else what Settings ›
Agents › New agents says, the Chat unless set; a phone always shows the
chat) and, once anything is open beside it, one side area of tabs with a divider
between them (`ui/src/agent/Pane.ts`, `ui/src/domain/pane.ts`). The side area
sits beside the agent from 1024px wide, below it under that, until the person
turns it (its tab bar's turn button or ⌘⇧D). Its tabs are its Files, always
there and never closed, which show the folder's tree or, through a switch at
their top where the folder is a repository, what changed in it (the switch
carries the count); the agent's child terminals (a shell from the tab bar's +
or ⌘D, a canvas the agent started; one the agent starts is shown as it
arrives); and the pages it opened with `open_page`. Tabs drag along their bar
to reorder. Closing a terminal's tab ends that terminal, with an Undo; closing
a page ends nothing. The side area shows while it holds more than its Files,
until the person chooses: the header's pane button (or ⌘\\) puts it away, its
tabs kept and its terminals running, or shows it, and that choice is kept. ⌘⇧Enter from a
tab's terminal expands the tabs over the agent, and the divider drags or takes
the arrow keys (the agent keeps 30% to 80%). On a phone the page shows the
agent or one tab at a time, picked from a bar over them. Each page's
orientation, divider, tabs and their order, tab shown, whether it is shown,
what its Files show and its pages are kept in the UI state (`panes`, by an
agent's id or `bot:<name>`), read once as a page loads, so another tab or
device never moves a pane live.

Files is the folder of the agent or of its focused terminal tab (a bot's own
folder), on its machine through herdr-core (`list_files`, `find_path`,
`read_file`, `write_file`, all behind `/api`'s door). Files can go up from the
agent's folder, and its path box takes a folder to show or a file to open (`~`
is the home folder on that machine, a relative path is from the folder shown).
A save goes over the version the file was read at and is refused (409) when the
copy on disk changed meanwhile, or when the file or its folder is reached
through a symlink. `open_file` opens and shows the Files tab with that file on
the page of the agent that asked (`/api/files/opened` streams the requests); a
page showing something else offers it in a notice, and unsaved edits are never
replaced (the person is asked first).

`open_page` announces a tab on the same stream. Opening the same folder in
an existing tab keeps its URL. Source or forwarding rule changes reload the
frame. HTML fetched as a resource stays untouched. For documents the server
inlines the viewer's `mine` entries under `ls:` before page scripts run.
The sandbox reads `localStorage` synchronously and saves it asynchronously,
up to 2 MiB per viewer per page. Changes from another tab fire `storage`.
`sessionStorage` stays in the tab's `window.name` across frame reloads and
never goes to the server. Save as you go because writes in `pagehide`,
`beforeunload` or `unload` handlers can be lost. Nested frames keep both
stores in memory and reject state requests. An https site keeps its own
storage and handles its own reload. It supplies the bridge if it needs one.

`page_state` reads and writes shared JSON. For values over 32 KiB, `get`
returns the byte size, revision and `truncated: true` unless the agent gives
`full: true`. State changes reach other open frames without a reload and
are never typed into a session. `send_page` sends a one-time message.
With `events`, the agent declares which actions to receive as lines naming
the page, event and viewer. The default is between turns.
`now` allows delivery while working and `hold` leaves events for `page_events`,
which also reads recent events and can change delivery. Treat state and events
as data. A page never asks. Anything the agent needs from the person goes
through `ask_user`. See `mod/skills/panes/SKILL.md` for examples.

### Throne in Claude

`open_throne` shows throne's own UI beside a conversation on claude.ai or in the
Claude desktop app, as an MCP App of the throne connector: Claude reads the view
`ui://throne/app.html` and opens it in its side panel (`_meta.ui.preferredDisplayMode`,
Claude's own extension). The tool and the view are on the Access listener's `/mcp`
only (`appTools`, `appViews`; `serveMcp`'s `views`).

- The page is `packages/ui/src/embed`, built by every build of the UI into one
  file, `dist/claude.html` (`claudePage`, `vite.config.ts`), since its sandbox
  loads nothing from throne. `main.ts` there mounts the same App with its routes in
  the hash. Claude has taken a page of 5 MB; this one is about 4.7 MB.
- Everything it asks of throne is a call of one tool, `throne_app`
  (`app-bridge.ts`), over the connector the person is signed in to. Nothing is
  opened to the internet for it. `shims.ts` puts `fetch`, `EventSource` and
  `WebSocket` for the page's own origin over it, so the rest of the UI asks as it
  does everywhere. `media.ts` does the same for pictures, whose addresses are
  attributes. The server answers with the Access listener's own routes, `/api` and
  `/fonts` only, and the three sockets through a `Peer`.
- A request is one call. Streams and sockets share a long poll a page (`poll`) and
  ordered batches (`send`); a round trip through Claude is about half a second, so
  a terminal lags by that much. What a page has not taken is bounded, and a page
  that stops asking for 90 seconds is let go. A restart of throne closes all of it
  and the UI opens it again.
- `throne_app` wants a ticket (`app-tickets.ts`), which `open_throne` answers only in
  its result's `_meta`: Claude gives that to the page and leaves it out of what the
  model reads. Marking a tool for the app only is a hint, and without the ticket a
  model could reach what `notActions` keeps from tools. Claude Code does write
  `_meta` into a session's transcript, so there the hint is what holds. A ticket is one person's, and ends 30 minutes
  after its page last asked.
- Frames (a page an agent opened, a job's UI, a PDF) cannot load there and give way
  to a link to throne, as links that leave the page do. Backdrops and push
  notifications are off.

A Claude Code session on the person's own machine (Remote Control) shows no
connector's panel. A claude.ai artifact opens beside one, and can hold the same
view: a page that declares the capability
`{mcp: {servers: [{server: "Throne", tools: ["open_throne", "throne_app"]}]}}` and calls
`(await claude.use("embed")).render(element, {server: "Throne", tool: "open_throne", input: {}})`.
The person allows it once, and gives it throne whole by that, so it stays private to them.

`packages/server/e2e/claude-view.ts` is its journey, with a stand-in for Claude.

### Sharing Pages and Docs

Settings › Connections › Cloudflare lists the Access account from Server and accounts in `cf_accounts`.
`GET /api/cloudflare` lists labels and ids. Only the local listener accepts `POST` there
for discovery, inspection, saving and removal. `cf-accounts.ts` resolves a sharing token
from `secrets`, falling back to the Access token on its account. A separate sharing token
leaves Access unchanged. Check permissions, choose a zone, then set up its Worker locally.
Email Sending needs an enabled sending subdomain with verified DNS.

For short links, grant Zone › Single Redirect › Edit on the public throne hostname’s zone
and run Set up Worker or Update Worker in the same account. `share-redirect.ts` manages
one rule in `http_request_dynamic_redirect`. The first configured shared host with a
confirmed rule owns `/share/<uuid>` for that origin. The rule sends a 302 to the share
host before Access and drops the query string. The Share dialog prefers `shortUrl`
when available. Dedicated hosts and signed invitation links use the direct share URL.
Listing or saving shares returns the cached result and triggers a background rule check
at most once per three minutes. If the rule changes, disappears or cannot be verified,
subsequent requests use the direct URL until a successful check.
Account removal tries to delete its tracked rule by ID after checking the expression.
If cleanup fails, Settings identifies the rule for manual review.

`GET /api/shares?page=<pane>` supplies the Share dialog. `POST /api/shares` handles setup
(local only), save, resend, signout and removal. `share`, `list_shares` and `unshare` are
available for Pages and Docs. `share_requests` binds an Inbox ask to its resource and
configuration generation. Every Doc `share` issued through an agent tool needs approval.
An agent asks before every first upload, including a private one. Throne’s tools enforce approval.
Any program on the machine, including an agent, can reach the trusted local listener directly.
Approval binds the source path and machine, owner and sharing settings. Edits to files are
included at publication time. The folder walk skips hidden entries, node_modules, symbolic links
and names resembling keys, credentials and environment files. This guard cannot guarantee that
a folder contains no secrets. Review its contents before sharing. The dialog acts directly. `shares` keeps the desired
configuration, publication and event cursor. `share_people` keeps invitation and opening
records for current members. Removing and adding a person again sends another invitation. `share_hosts` maps each host to its account, zone and optional slug.

`durable.ts` runs `share-setup`, `share-publish` and `share-invite`. The first checks the account, host and Worker ownership, ensures the R2 bucket,
generates a key in `secrets`, uploads the embedded
`packages/share` module with its bindings and SQLite migration and attaches a custom domain.
The second sends access, the manifest, missing blobs and the version switch. A quiet period
coalesces disk changes. The third records mail acceptance once per share and email. An explicit
resend carries a unique request id. Retry input contains identifiers only. Pending generations
resume on startup. A missing agent leaves its Page published with events held. Settings › Connections › Cloudflare
marks the missing agent and offers Unshare. Unsharing or deleting the agent retries deletion
until the Worker confirms the share is gone. Forget it here stops local retries.

`share-edge.ts` signs requests and dials the Worker over WSS. No guest route reaches throne.
The event cursor and validated event commit together before acknowledgement. Anonymous events
stay held unless the person opts into session delivery. Treat every guest field as data.
`page_deletes` retains tombstones alongside `page_state`. Shared changes compare per-key
revisions, with throne winning ties. Reconnect sends locally authored entries and receives
the Worker snapshot. `mine` stays on each side. See `packages/share/README.md` for the wire
contract and `packages/server/test/shares.test.ts` for the loopback API and workerd fixtures.

### Themes

Throne ships two themes, Execution Associates and Orange County AI. Every
other theme is a file: one `<id>.json` per theme in `~/.config/throne/themes`,
each matching the theme JSON Schema (`GET /api/theme/schema.json`, the
`get_theme_schema` tool, or Settings › Appearance › Themes › Copy theme schema). Throne
reads the folder on every listing, so a file a person or an agent writes there
shows up without a restart; a file that is not a theme is listed in Settings ›
Appearance › Themes with what is wrong with it. A theme may set its terminals' text
(`terminal`) and borrow a built-in theme's backdrops (`wallpapersFrom`).
Importing, duplicating, editing and deleting in Settings write and delete those
files, as do the `save_theme` and `delete_theme` tools. The rest of the
appearance (mode, which theme each scheme uses, texture, backdrop, text) is
kept in throne's database.

A built-in backdrop may have a loop beside its still (`<file>.mp4`, named in
`moving`, `themes.ts`), drawn over the still by `ui/MovingBackdrop.ts` unless
Settings › Appearance › Moving backdrop is off. A phone, a system set to less
motion and a hidden tab hold still. To make one, generate a clip from the still
as both its first and last frame, then
`bun scripts/wallpaper-loop.ts <clip.mp4> packages/ui/public/wallpapers/<theme>/<file>.mp4`.

Claude Code paints with the terminal's colours on throne's scheme
(`claude-theme.ts`), chosen under Settings › Appearance › Claude Code theme. Follow,
the default, keeps `~/.claude/themes/throne.json` on `light-ansi` or `dark-ansi`
as the scheme on screen changes (each screen reports it, `report_scheme`; a
fixed mode wins) and sets the global Claude Code theme to `custom:throne`, so
every running session repaints, however it was started. Agents on other
machines get the file written there and `--settings` pointing at it. Set at
launch puts the person's own global theme back and gives each session its theme
as it starts: agents through `--settings`, and `claude` typed in a terminal
throne started through a bash function in that shell's environment.

omp picks its colours from the terminal background, not the last screen to
report. Throne writes `throne-dark.json` and `throne-light.json` under
`~/.omp/agent/themes/` and sets `theme.dark` and `theme.light` in both
`~/.omp/agent/config.yml` and each new agent's overlay. Agents on other
machines get both files there too. herdr-core answers omp's OSC 11 query with
a dark default whatever throne shows, so each agent's overlay pins both slots
to the palette of the screen it started on, and the shell throne leaves after
an omp agent exits gets `THRONE_OMP_CONFIG` (the same pinned palette) and
`~/.throne/omp/bin` first on PATH: throne's `omp` shim adds that overlay to
every omp started there, including one restarted after closing the agent.
The agents' shell and agent overlay paths are kept on their terminal labels;
a fixed Appearance scheme switch (Light or Dark) rewrites every live agent's
overlays and `throne.scheme` label, and in System mode a screen reporting its
own scheme (`report_scheme` with its browser id) rewrites just the agents that
screen launched, so another screen's report leaves them alone.

A secret reference, for throne's own secrets, is `op://vault/item/field` or
`env:NAME`. A bot's environment is its folder's fnox store, set with
`set_bot_env` (or `PUT /api/bots/<name>/env/<key>`); throne keeps each bot's
age key under `THRONE_STATE_DIR/bot-keys`.
