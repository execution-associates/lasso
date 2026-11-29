# Tasks

What the next major version of lasso needs, and where each piece stands.
Status: `[x]` done and verified, `[~]` in progress, `[ ]` not started.

The work lives in one repository:

- **lasso** (this directory, `next/`): the cockpit over herdr-core, with **chat**, the bot inbox (people, threads, asks, jobs and the Claude Code channel), inside it: `packages/chat` and `relay/`.

## Owner's open requests

Everything the owner has asked for that is not finished, with where it stands. A request goes here the moment it is made, and moves to its section below once it is done and verified live.

- [x] The lasso mod in an Execution Associates marketplace, manageable from claude.ai: public repo execution-associates/claude-plugins lists `lasso` (plugins/lasso, synced from next/mod by scripts/publish-mod.sh, 0.4.0). The mod is inert outside lasso (LASSO_SESSION=1, set on every session lasso starts, or lasso answering on the loopback: one request at session start, then nothing). Lasso skips its own --plugin-dir when the plugin is installed. Verified in a scratch HOME: marketplace add, install, validate; a session with no lasso reachable made one probe and wrote nothing. Load order: --plugin-dir mods load before installed ones, installed ones in install order, so pane capture from an installed lasso misses --plugin-dir mods and mods installed before it
- [~] Other Claude Code mods' panes in an agent's Chat, read only: the lasso mod (loaded first in local Claude agents) mirrors every plugin's Pane tree to lasso, the Chat draws it above the conversation. Not interactive: a mod cannot press another plugin's Button at runtime. Bots, omp and agents on other machines don't mirror yet. Built; live check pending
- [x] A chat has information architecture, after orca's native chat (seen live on t4q at 1440 and 390, shots in packages/ui/shots/turns/): the turn is the unit (what was asked heads it, its work folds into one line "Worked for 3m 12s · ran 12 commands, read 5 files" (a running turn shows its last three steps under it), its answer in full under it, the files it changed after); inside the work, tool calls are rows (glyph, verb by state, target first, context quieter, "Tried to …" on failure) grouped into runs ("Ran 4 commands · Read 3 files") that open onto each call's command, diff, range and clipped output
- [~] An agent whose claude exited to its shell shows under Terminals, and moves back to Agents when `claude -c` runs (committed, not yet seen live)
- [x] Heavier default text in chat and terminal for legibility (chat 480, terminal 500 with bold 700), and Settings › Appearance › Text: font, size, weight, line height, letter spacing and line length for the chat; font, size, weight, bold weight, line height and letter spacing for every terminal, applied live; kept with the appearance on the server within the current lasso's ranges
- [x] The new-agent form follows the current lasso's (NewDialog.tsx) as the spec: AI agent | Model | Thinking effort in one row for every harness (Claude Code included: --model and --effort), Machine beside Advanced at the foot, and Model profile under Advanced
- [x] The new-agent form's Advanced has what today's lasso has there, in its order: Start in plan mode, auto-title from the prompt, extra CLI args, the branch, attachments (then lasso-next's own model profile and browser). Compared live against today's lasso's dev server
- [x] On a light theme Claude Code's dim text reads: an agent lasso starts runs Claude Code with --settings {"theme":"light-ansi"} (dark-ansi on a dark theme), by the scheme of the screen that created it and kept for a resume, so it paints with the terminal's (the lasso theme's) colours rather than a dark palette. It never answered OSC 10/11 queries (Claude Code sends none), and nothing is written to ~/.claude. A session keeps the scheme it started in
- [x] A long session's Chat opens on its newest page at once (read_transcript tail=1, read from the file's end) instead of replaying from its first record one page per 2 s tick, and reads back a page at a time when scrolled to its top (before=), a first turn only partly loaded saying so. t4q: the newest page in 0.08 s against 17 pages (about 34 s of ticks) before
- [x] The Chat/Terminal menu shows no shortcut hints (⌘⇧J still works)
- [x] Agent and bot headers are one component in one order: the view menu, the toggles (Threads for a bot; Changes with its count and Split for an agent), Open in claude.ai (a link), then Park and Close for an agent, Start or Stop and Restart and the Settings gear for a bot, every action an icon with a tooltip; the ⋯ only when they do not fit (a phone), holding just what folded, in words. An agent's title renames it: a double or right click, edited in place (Enter or leaving saves, Escape cancels)
- [x] The Threads panel docks beside the chat (nothing dims) from a tablet up, a sheet on a phone with its own way back; no title or Back to chat beside the chat; its asks are a compact strip at its foot
- [ ] Bot settings › General, as today's lasso: Notify me when it answers (a push per bot), Approve permission prompts (answer "Do you want to proceed?" for it), and a Runtime choice (omp bots); lasso-next has none behind them yet
- [x] Phone: the usage bar under a chat's header fits the width (it cut off at API credits): short labels, narrow bars, spread evenly; seen at 375 and 390
- [x] A bot's Threads panel ends with a swipeable carousel of that bot's open asks (as the inbox's), answerable there
- [~] omp agents have a Chat: lasso finds the omp process's session (`~/.omp/agent/sessions/<bucket>/<stamp>_<id>.jsonl`, the file it holds open, else its folder's newest since it started, as orca does) and reads its records as Claude Code's (`omp-transcript.ts`), so the chat renders turns, thinking and tool calls unchanged; messages and Esc go through the terminal. Seen live: a real omp agent's session read through lasso as its prompt, a Bash call with its output and the reply, and the UI's chat parser turned those into the same events a Claude agent's give; the page itself not yet seen past "Reading the session…" in a screenshot
- [x] Agents on the Claude Agent SDK, billed to the plan's monthly API credits (AI agent: Claude (API credits)): the runner in the agent's terminal, the API key by reference, the Chat view streaming the reply as it is written, follow-ups and Stop. Seen live on a throwaway Haiku agent: it billed `ANTHROPIC_API_KEY`, answered, took a follow-up, was interrupted mid-turn
- [x] API credits in the footer: API $left / $grant ($200 a month, renewing on the 3rd UTC, Dec 2 4 PM PST), computed from lasso's own SDK agents' spend, said so in its tip (the individual organization's Admin key reads no cost report: 403). Seen live
- [ ] Bots on the API credits (a bot runtime "Claude (API credits)"): not started. A bot's chat arrives on Claude Code's development channel (lasso-chat); whether the Agent SDK delivers channel notifications to a session has to be found out first, or the runner has to feed lasso-chat's messages as user turns itself
- [ ] An API-credits agent keeps its folder's spend after it closes (the footer's count needs it); a resume (`claude -c` from its terminal) runs plain Claude Code on the plan, not the SDK

- [x] Bot settings with the current lasso's layout (`bot/Settings.ts`): a head with the bot's initial, "<bot> settings", its state and a close back to its chat; tabs in today's order (General, Connections, Jobs, People, Skills, Environment, Launch); labels above fields, two by two; Delete bot…, Save & restart and Save at the foot of the tabs that edit the bot, its fields a draft until saved. Thinking effort and permission mode ride the bot's arguments to claude. Jobs are a tab of it
- [ ] Bot settings' Talk and Instructions: today's lasso has them, lasso-next has nothing behind them yet
- [x] Agent and bot headers are one button group (`shell/header.ts`): the Chat/Terminal dropdown is one member, a bot's Settings is its own gear, every other action (Threads, Open in claude.ai, Split, Changes, Start/Stop, Restart) a visible button. Between a phone and a wide window the least used fold (the link and Changes; a bot's Restart and the link), on a phone all but the views, into a ⋯ that holds only what folded. A bot's ⋯ shows only then; an agent's always, for Rename, Park and Close. A row's right click opens and acts, with no views
- [x] Closing claude in an agent (ctrl+c, /exit) leaves its terminal at a shell prompt in the same folder, for `claude -c`, its page and its row kept. An agent whose terminal did end (started before this, or a resume) shows "Claude exited" with its last screen, Resume (`resume_agent`: its own conversation in a new terminal there) and Open a shell, not "This agent is gone". Seen live with a throwaway: ctrl+c kept the prompt; a finished one resumed its conversation
- [~] Terminal selection as in the current lasso: selecting text copies it to the clipboard, in a Claude Code fullscreen session too (its own selection and OSC 52 reach the browser's clipboard), no Shift needed. Built (ef0ac9f9): an OSC 52 handler and copy on xterm's own selection; a drag in fullscreen Claude Code was seen to emit OSC 52 with the selected text through herdr-core. Waiting on a deploy and a live check of the browser's clipboard
- [~] Paste as in the current lasso, in a terminal and in the new-agent prompt: a pasted or dropped image (or file) is uploaded to the machine and its path is put where the cursor is (`~/.lasso/uploads/dropped-files/<stamp>-<name>`, the agent reads it from there). Built (ef0ac9f9, `POST /api/paste-file`, `paste.ts`, `terminal/clipboard.ts`), tested; waiting on a deploy and a live paste
- [x] Phone: agents and bots show Chat only, no Terminal (it doesn't work well there yet): no view menu, no Split
- [x] The Threads panel is opaque (never see-through over the chat), a whole sheet on a phone with Back to chat; a bot's session is one scrolling column (asks, conversation, composer docked at the foot) opening on the newest message, on every size; a bot's chat finds its session under fnox
- [x] A bot's picture and name in its header open its session from anywhere on its page, and a thread has a way back to the session on a phone
- [x] Agent and bot chat content stays within its container's width on every size: long lines wrap, code and tool output scroll inside their own block, the page never scrolls sideways
- [x] Phone: a thin usage bar under a chat's header showing the usage limits (as the footer does on desktop)
- [x] A bot's Threads list holds only threads: no Session row (the bot's row in the rail already opens its session)
- [x] Every ask card has "Open thread": the ask's own discussion thread, made with the ask as its start the first time (current lasso's `POST /asks/{id}/thread`, `discussion_thread_id`), then opened; inside it the ask is its live card
- [x] Bot pictures: a bot's row in the rail, its header and its settings show its picture as the current lasso does (jessica's), picked in bot settings › General (raster only, sniffed by content)
- [~] Settings › Models as one view (`settings/ModelsSection.ts`), its panels in this order: Providers (the Claude Code subscription and a ChatGPT/Codex login detected with no setup, added endpoints with a key reference, each model switched on or off), Profiles (None first and the default), Subagents (`lasso:<name>`, replacing subagent-models: model from the pool, effort, when to use it, its fallbacks shown), Fallbacks (the policy and a chain per model, edited in order, with what happened recently). Built and tested; waiting on the live check
- [~] Fallbacks set once per model and inherited wherever it is used (`llm/fallbacks.ts`): the gateway retries a model on a failure that may pass, then walks its chain for the failures the policy names, holding a streamed answer until it is clearly passing so nothing switches mid-answer; failed models rest (Retry-After, else the policy's rest, longer each spent quota in a row), across restarts; return or stay; every walk recorded. The subscription's models are claude/<name>: the gateway hands one in a chain back to a session with the mod, which asks Anthropic with its own login, and a subscription model Anthropic refused walks its chain through the gateway. Built and tested; waiting on the live check
- [~] Settings › Agents (`settings/AgentsSection.ts`): the Git repos directories (out of Machines) and Naming, whose model is picked from the pool and asked through the gateway with its fallbacks (an endpoint of its own still possible). Built and tested; waiting on the live check
- [~] Settings navigation as tabs under the header (Appearance, Models, Agents, Machines, Browsers, Notifications), each its own route, the keyboard shortcuts at the header's right end. Built; waiting on the live check
- [~] Oh My Pi agents (agents only, not bots), as the current lasso launches them: the new-agent dialog's AI agent choice, omp's Model (that machine's `~/.omp/agent/config.yml` roles, else a fallback list) and Thinking effort in place of the model profile, plan mode and advisor over `create_agent`; `list_harnesses` (cc82da57, 2d59bb6d). Seen live: omp started with lasso's argv answers, herdr-core reports its status, lasso lists it as an agent. Not yet live: the dialog itself (waiting on a deploy). An omp agent shows its terminal only: lasso's chat reads Claude Code transcripts
- [ ] Bot migration per https://claude.ai/artifact/Se7sQm6tk88Rvr29WL4tjG. Waiting on the owner's decisions (omp conversation history, the DeepSeek bots' models, who owns each webhook sender, when the current lasso retires). Gaps first: liveness alerts and health checks, the daily Claude Code update restart, the phone app's API and push, and `scripts/migrate-bots.ts` still planning per-bot sandboxes and gate
- [ ] jessica gets the minime browser when she moves
- [ ] Owner's call: text over the whole-window backdrop is held to WCAG AA (4.5:1, muted 3:1); stricter contrast dims the picture
- [ ] gate's unit file and data are still on the host (stopped and disabled); delete on the owner's word
- [ ] Claude Code's `fullscreenAutoDisabled` in `~/.claude.json` turns mouse tracking off for every new session after two failed fullscreen starts; it was cleared once by hand. Consider a warning when it appears, or find what kills those starts

## Decisions

- Built on herdr-core's socket API. Lasso draws its own layout; herdr's mobile app covers terminals on a phone.
- Claude Code only for integrations (channels and mods). Any program still runs in a terminal.
- TypeScript on Bun with Effect 4 end to end. Wire types are Effect Schemas shared by server and UI.
- Styling is Tailwind v4 over the theme's CSS variables (themes switch at runtime) and a set of primitives (Panel, Row, List, HeaderBar, Button, Segmented, Badge, FormRow, Table, Menu, Card) that own all spacing; views compose them and set no padding, margins or heights of their own. An automated layout check (equal control heights, gaps of at least 8px, nothing flush against a panel edge) runs with the UI tests.
- UI on Effect UI, web first, desktop and phone as webview shells. Nothing bends for native; state and update logic stay host-neutral so a React Native phone app can come later.
- A mod's hooks module reaches the session's terminal through `$.process.run` and `/dev/tty` (verified), should lasso ever need to write to it.
- Splits are herdr-core child terminals (`hc run --bg` from inside a terminal), which lasso lays out beside their parent. Not tmux: it would hide each pane's status from herdr-core and pin the layout to one terminal's grid.
- One system: Chat folds into lasso (one process, one database, one deploy); the Go relay beside each bot talks to lasso. Lasso serves a bot's own tools itself (`/bot-mcp`).
- Everything the UI can do, lasso's MCP server can do: one set of actions with one schema each, served both as `/api` routes and as MCP tools, under the same roles (the admin gets every tool; a client's tools reach only their bot). A test fails when a route has no tool. People mostly drive lasso by telling Claude to create, change or remove bots and agents.
- Two roles. The admin (LASSO_ACCESS_EMAILS) reaches everything. A client reaches only `/b/<bot>/` of the bots granted to them: that bot's threads, messages, asks and attachments, never settings, terminals or jobs. Enforced by the server on every route.
- Each bot is served at `/b/<bot>/` behind its own Cloudflare Access application, which lasso creates and updates through the Cloudflare API when a bot or its people change. Lasso maps each application's audience tag to its bot and takes identity only from the verified token.
- A bot path is an installable web app (its own manifest and service worker, named and pictured as the bot). Web Push goes only to the devices of that bot's people and the admin.
- Bots configure themselves without limits, including their own MCP servers; a client is free to have their bot add any. Lasso brokers MCP OAuth (its own callback, the token kept by lasso) so a bot can walk a person through sign-in from a phone and restart its own session. Skills are folders in the bot. A client's bot runs in its own sandbox.
- Every bot is Claude Code. A bot on a non-Claude model names it as its model (`refuseless/deepseek-v4.1-flash-fast`) and the lasso mod sends its requests to lasso's own model gateway, which holds the provider's key and translates. Nothing here depends on the older subagent-models project or its gateway; this work replaces both.
- Bots on the host: jessica, stub, clem, ledger and exa. Every other bot (fitty, flaco, homebody, luna, mdm, norm, olivia, ragnar) runs in its own sandbox.
- The server runs on the host with no runtime dependencies. Installs and builds run in the isb sandbox.

## Lasso

### Spine

- [x] herdr-core client in framed mode: calls, attach streams, events (`packages/server/src/hc.ts`)
- [x] Live fleet from the event stream, pushed whole over SSE (`fleet.ts`)
- [x] Terminal over a websocket: output, keys, resize, focus (`main.ts`)
- [x] Local guard: unknown host 421, cross-site 403, a link from another site still opens the page (`guard.ts`)
- [x] Effect UI app with a live xterm.js terminal
- [x] Watch terminals lasso did not start, scaled to fit, until the person takes one over, so looking never resizes them
- [x] Reconnect a terminal when its stream drops or the terminal restarts, 0.5s to 5s apart; the fleet stream recovers and says when herdr-core is not connected
- [x] The UI is the prototype's (`next/prototype/`), ported onto the real server: one root (`App.ts`) holds what the server said (`domain/world.ts`) and draws the screens as pure views (`shell/`, `now/`, `agent/`); a bot's page (`bot/`, on `chat/`) and each Settings section (`settings/`) are components that read and write lasso themselves. Requests go through `client.ts` and `commands.ts`; what the server cannot do yet is marked OWED there and says "not available yet" on a 404 (150 UI tests: `bun run test` in `packages/ui`, vitest with happy-dom)
- [x] URLs on Effect UI's router: `/now`, `/agents`, `/agent/<id>[/changes]` (the herdr name, else the address with `~` for the machine's slash), `/bots`, `/bot/<name>/<threads|jobs|terminal|setup>`, `/bot/<name>/threads/<id>`, `/settings/<section>`; reload, Back and Forward work
- [x] Screenshots of the real UI against a running lasso, over CDP in the sandbox's headless Chrome (`packages/ui/scripts/shots.ts`), to compare with `prototype/shots`
- [x] The UI's styling is the prototype's: Tailwind v4 over the theme's variables with closed scales, the primitives in `packages/ui/src/ui/`, every view composing them (the stylesheet's source 97.5 KB before, 15 KB now). `mise run check` fails on an arbitrary Tailwind value (`packages/ui/scripts/classes.ts`)
- [x] The layout check against the real UI: `mise run layout` builds the UI, starts herdr-core and a lasso in the sandbox with real terminals and a bot, and checks every view at 1440, 1000 and 400 px (28px header controls, 8px between controls, a row's menu clear of its time, text 12px from a panel's edge, no sideways scroll, no terminal past the viewport). It needs a lasso and a browser, so it is its own task beside `mise run test`
- [x] Settings › Models › Naming over `GET/PUT /api/naming` and `POST /api/naming/test`
- [x] The UI's owed endpoints, each an action (`api-terminals.ts`, `api-settings.ts`, the rest in `api.ts`): plain terminals and splits (`POST /api/terminals`, labelled `lasso.kind=terminal`, `lasso.by=you`, a split's `lasso.parent` and herdr-core's own `parent`, so it ends with it and types no notes into it); every terminal's `parent` on the fleet, from herdr-core (a child started with `hc run --bg` too); an agent's transcript (`GET /api/terminals/<address>/transcript?after=` → `{records, cursor, session, more}`), sending (`POST …/send`, `terminal.send`: a paste and Enter) and interrupting (`POST …/interrupt`); a permission (`POST /api/permission`), an answer by number or in the person's own words (`POST /api/answer`), every question of a dialog (`POST /api/answers`), with the questions on the status (`status.questions`, read from the transcript); `POST /api/agents` with title, machine, profile, branch, base, scratch and an empty prompt; the appearance (`GET/PUT /api/appearance`); Claude Code's usage (`GET /api/usage`); projects (`POST`/`DELETE /api/projects`); a sandbox machine (`POST /api/machines {sandbox}`, `lasso-machine-<name>`); Web Push by device and kind; Access and a bot's people (Cloudflare API, fake in tests); a bot's skills. Seen with a real Claude Code session in the sandbox: transcript pages, a three-question dialog answered through `/api/answers` (picks, own words in a multi-select and a single-select), a permission denied and allowed, an answer in words, send, interrupt, a split and an `hc run --bg` child with their parents (`docs/spikes/dialog-keys.md`). 161 server tests in all
- [ ] The UI to follow the server: `parentOf` from `terminal.parent` (today the `lasso.parent` label only, so an `hc run --bg` child is not nested), `questionsOf` from `status.questions`, a subscribe flow in Settings › Notifications that sends the browser's subscription to `POST /api/push/devices`
- [ ] `POST /api/answers` takes about 5 s a question: herdr-core holds each key and paste until the terminal is quiet. A raw paste without Enter, or keys sent together that Claude Code keeps, would make it quicker
- [ ] Access for a bot's people is lasso's list and Cloudflare's app; the client role that serves them `/b/<bot>/` (audience tag to bot, recorded as `access_aud:<bot>` when lasso makes an app) is not built, and an invited person is not yet a chat person with a grant
- [ ] Not yet against the real Cloudflare API (tests use a fake); the runtime token has to exist first (see Shells and release)
- [ ] Unread counts per thread (chat keeps no read marks): the rail's and the threads list's counts stay empty until it does
- [x] Tests for the frame codec, the fleet's event handling and the guard (161 server tests in all)
- [x] oxlint and oxfmt for lint and format
- [x] mise tasks: install, check, test, format, build, deploy
- [x] `mise run dev`: Vite with hot reload in a sandbox of its own, on the tailnet over HTTPS (`tailscale serve`, the first free port from 5173), proxied to the running lasso-next; server changes still need a deploy
- [ ] The server cuts an idle event stream after about ten seconds (`/api/fleet` when the fleet is quiet; `/api/chat/stream` did always while it was proxied, and is not yet checked now that lasso serves it itself): the browser reopens it three seconds later and nothing is lost, but each stream needs a heartbeat or no idle timeout. Until then the UI waits six seconds before it says herdr-core is not connected

### Mod (`lasso` Claude Code mod)

- [x] Status needs no mod: Claude Code reports idle, working, blocked and done to herdr-core by itself, with the question or a one-line summary as the message (verified with a real session; permission prompts not yet seen)
- [x] A model profile is the environment lasso starts an agent or bot with (`profiles.ts`), not the mod's: no profile is plain `claude`, and there is no default or active profile. Profiles an older `models.json` held moved into lasso.db once (an empty `default` dropped)
- [x] `lasso:<name>` agents on gateway models; `<provider>/<model>` requests go to lasso's own model gateway in plain Anthropic Messages; the pane and `/lasso status`
- [x] Channel tools (`mcp__lasso-chat__*`) described not deferred
- [x] On a gateway model, one system-prompt line: load the skills that cover a task before the first reply
- [x] On a gateway model, a conversation's first `chat reply` is refused once unless a skill was loaded first; the retry goes through (3 of 3 fresh trials loaded the skill first, against 1 of 3 with instructions alone)
- [ ] Teach sessions to split with `hc run --bg` (a child terminal) instead of `herdr pane split` or tmux, and check whether a session lasso starts already knows
- [x] A session or `lasso:` agent on a gateway model compacts at the model's `context_window` from the gateway's `/v1/models`
- [ ] Models screen: profiles as environment mappings over `list_profiles`/`set_profile`/`delete_profile` (name, endpoint lasso/Claude Code's own/URL, model, opus, sonnet, haiku, subagent, auth token reference, more variables); the subagent types over `GET/PUT /api/models`, which names the profiles with empty chains and no active one until the screen moves over, and then drops `profiles` and `active`; every profile picker offers None first and by default
- [ ] Try the mod against lasso's model gateway and real Anthropic failures (verified against a fake gateway only)
- [ ] Send questions and permission prompts to the Now queue and type the answer back
- [ ] Checkouts through the mod's `vcs.isolate` and `vcs.release` hooks

### Model gateway (`packages/server/src/llm`)

- [x] `serveLlm(request, path, options?)`: an Anthropic Messages request for `<provider>/<model>` is asked of that provider with lasso's key and answered in Anthropic's format, whole or streamed; `POST /v1/messages`, `POST /v1/messages/count_tokens` (an estimate, marked `x-lasso-token-count: estimate`), `GET /v1/models`. No runtime dependencies (32 tests against a fake provider)
- [x] Providers in the store's `kv` under `providers` (`listProviders`, `saveProviders`): name, base URL (https, or http on loopback), `openai-chat` or `anthropic`, a key reference (`op://…` or `env:NAME`) read at request time and held at most ten minutes, extra headers, and per model the limits and the `reasoning_effort` values it takes
- [x] OpenAI chat translation both ways: system, text, images, tool calls and results, tools and tool choice, limits, thinking as the model's own reasoning efforts; streamed text, reasoning (a thinking block marked `lasso-llm:<model>`) and tool calls as Anthropic's event sequence, a `ping` every 15 s, usage with cache reads
- [x] Anthropic-format providers pass through: key swapped, model id rewritten, the gateway's own thinking blocks removed
- [x] Errors in Anthropic's shapes: a refused key 502 `authentication_error`, 429 with `retry-after`, 5xx, timeouts and no answer 529 `overloaded_error`, context too long 400 "prompt is too long", unknown model 404; one retry after 500 ms when the connection fails before the first byte
- [x] Refuses a request with an `Origin`; the caller's credentials never reach a provider; an access log with `LASSO_LLM_LOG=1` (provider, model, status, ms, token counts)
- [x] Seen against Refuseless on `deepseek-v4.1-flash-fast`: a plain message, a streamed one with reasoning, a streamed tool call, and the tool's result answered
- [x] The `codex` provider (`llm/codex.ts`, `llm/responses.ts`): found, not set up, when this machine's Codex keeps a ChatGPT login (`~/.codex/auth.json` or `$CODEX_HOME`, `auth_mode` chatgpt); read-only, never saved, its name reserved; models from Codex's own `models_cache.json` (else the backend's `/models`, once an hour), hidden ones left out, as `codex/<slug>`. Requests go to `chatgpt.com/backend-api/codex/responses` as Codex CLI sends them (its originator, User-Agent and version, the account header, Codex's instructions for the model, the client's system prompt as a developer message, `store: false`, strict off on every tool, session headers from a conversation key); Anthropic Messages ⇄ Responses both ways, streamed or gathered, reasoning kept encrypted in the thinking block's signature for the same model only; a used-up allowance is a 429 naming it and when it comes back. The token is read fresh each request and refreshed only once expired, holding Codex's `auth.lock`, re-reading first, and writing the file back whole at mode 600; it is in no answer, log line or listing (11 tests with a fake backend). Requests count against the plan's Codex allowance
- [x] Mounted at `/llm/` on the local listener, with the store; `GET/PUT /api/providers`
- [ ] A screen for the providers
- [ ] Two tool calls in one answer, images, and a provider that reports no usage: tests only, not yet seen with a real provider
- [x] Claude Code's Message Threads are refused, not kept: a `thread: continue` request (only what is new, the rest expected on the server) answers 400 `thread_unsupported_request`, and Claude Code sends the turn again whole and stays whole on that model for the session; a tool result with no call before it is refused the same way, never answered
- [x] System text between turns goes to a chat provider inside a user turn, marked `<system-reminder>`; before the first turn it joins the system prompt
- [x] `GET /v1/models` entries carry `context_window` and `max_output_tokens` when configured
- [x] `LASSO_LLM_CAPTURE=<dir>`, a debugging aid: each request's Anthropic body and provider body as two files only the owner reads, the key never in them. They hold whole prompts; delete the folder after
- [x] A real Claude Code session on `refuseless/deepseek-v4.1-flash-fast` through the mod: wrote a file, read it back with `cat` and said what it held, in three provider requests, the prompt read from the provider's cache on the second and third
- [ ] An Anthropic-format provider with a real session; a refused thread continuation is not in the access log
- [ ] A provider slow to send its headers gets no `ping` until they arrive, since errors before the first byte stay HTTP statuses

### Now (home screen)

- [x] One queue for what needs you: agent questions and finished work, from herdr-core's status
- [x] Permission prompts in the same queue: the folder-trust dialog as a card with Trust, any other with its message and Open
- [x] A bot that is blocked raises a card; bots stay out of Working and Quiet and have a list of their own
- [x] Bot asks from chat in the same queue, ordered with agent questions by age (money, people and permission asks first within a minute): a button per option, an answer in the person's own words, Drop with its undo, the thread a click away, live from chat's stream. A lasso with no chat has no asks and says nothing
- [x] Answer a question from its card: one button per option, refused when the question is no longer on screen
- [x] Keys on Now: `j`/`k` move between cards, `1`-`9` pick the focused card's option, `y`/`d` allow or deny, approve or decline, `Enter` opens it, `n` a new agent
- [x] Undo on Close and Park: the agent goes at once and the request is sent five seconds later unless Undo was pressed
- [~] Multi-question dialogs: the card asks them one at a time and submits them together; the server reports a dialog's questions (`status.questions`) and takes the answers (`POST /api/answers`); the UI still reads only the first question
- [x] An agent's question answered in the person's own words: the card's field sends it (`POST /api/answer {text}`); bot asks already take free text
- [x] An agent opens on a chat view of its Claude Code session, rendered from the session's transcript JSONL (read on its machine), with Terminal one toggle away (⌘⇧J); sending types into the terminal. Fills in per message, not per token. UI (`agent/Chat.ts`, `domain/transcript.ts`) and server (`transcript.ts`: the session from `~/.claude/sessions/<pid>.json`, else the folder's newest log; 200 lines or about 2 MB a page, strings past 32 KB cut, a data URL to its scheme)
- [x] Rebuild the UI from the prototype (`next/prototype/`, published as the "Lasso prototype" artifact): rail with Now, Bots, Agents (child terminals nested), Parked and one Settings; Needs you; the usage footer (Claude Code only); themes, textures and backdrops; phone layouts
- [x] Working and quiet lists
- [x] Close on finished cards and quiet rows, only for terminals lasso started
- [x] Seen marks kept on the server: loaded at start, marked when a terminal goes on stage or a card is dismissed (the card goes at once and comes back if the mark fails), read again every 15 s while the page is in view
- [x] Park beside Close on finished cards and quiet rows of lasso's own agents, and Park all quiet; a Parked list under Quiet, folded with its count, with Resume and Forget
- [x] Start an agent from a folder and a prompt
- [x] Pick the project by name from a filtered list, or type a path; the last one is remembered per browser
- [x] Start in the repository or in a worktree of its own, remembered per project; a close that keeps the worktree says why

### Deck (terminals)

- [x] The rail groups agents by project with status marks; an agent's page is its terminal, full size (the strip and peeks are gone with the prototype)
- [x] Splits: an agent's child terminals beside it (right where wide, below where not, one at a time on a phone), the divider dragged or moved with the arrows, a pane expanded over the rest (⌘⇧Enter), ⌘D a shell beside it (owed: `POST /api/terminals`)
- [x] Jump to the next terminal that needs you (`Alt+J`), and to Now (`Alt+N`), from inside a terminal too
- [x] Phone width: thumb-sized cards and targets on Now, a strip that scrolls, no peeks
- [x] Phone width for asks, a bot's faces, Access and Jobs: the thread list and the open thread are two screens, an open thread has the whole screen, the matrix scrolls sideways under its own bot names, and nothing makes the page wider than the screen
- [x] Changes API: branch, changed files and diff for a terminal's folder, on any machine (`GET /api/changes`)
- [x] Changes beside the terminal where wide, in its place where not: files with their counts and each file's diff, read again after each turn
- [ ] Files and Browser faces
- [ ] Layouts beyond focus and peek (tiles), kept per project

### Agents and checkouts

- [ ] Start an agent: project, checkout, prompt, model profile, labels
- [x] Checkouts behind one interface, with git worktrees: an agent starts on a new branch in its own folder, and closing it removes the worktree only when it holds no uncommitted change and no unmerged commit (10 server tests)
- [x] Lasso answers Claude Code's folder-trust dialog in worktrees it made; elsewhere `POST /api/trust` is the person's action
- [ ] A jj workspace provider, for repositories that are on jj
- [ ] ovnfs as an opt-in for short, disposable work, with its rules enforced: the folder frozen while a checkout is open, the daemon supervised, work brought back with `apply --branch`
- [x] ovnfs and jj measured in a VM (`docs/spikes/ovnfs-jj.md`). Git worktrees stay the default: 0.7 s to create, a crash loses nothing. ovnfs creates a checkout in 60 ms with dependencies shared, but killing its daemon lost the last second of writes and left every process in a checkout dead, and a dependency reinstall in the main folder emptied `node_modules` in every open checkout. jj workspaces cost the same as worktrees
- [x] Park and resume on the server: a parked agent's terminal ends and it comes back with `claude --continue` in its folder, on its machine (`/api/terminals/park`, `/api/parked`); seen marks shared by every browser (`/api/seen`). 42 server tests
- [ ] A resume whose `claude --continue` ends at once (no conversation in the folder) has already taken the agent off the parked list, so it is lost; put it back when the new terminal dies straight away
- [x] Machines API: list, add an ssh machine, remove
- [x] Machines screen: list with state, add by ssh target, remove. A machine is any ssh target herdr-core reaches; lasso makes none itself
- [x] Start agents on another machine (`machine` on `POST /api/agents`: in a folder there or a new scratch folder; a worktree is made on this machine only)

### Naming

- [x] Lasso names new agents (from the prompt) and terminals (from the command and folder) with a gateway model (`<provider>/<model>`, asked through lasso's own gateway), falling back to `claude -p` (`--strict-mcp-config --tools "" --no-session-persistence --model haiku`, the instruction on stdin, from the home folder, its process group killed after 30 s); each on or off (`naming.ts`; `GET/PUT /api/naming`, `POST /api/naming/test` → `{title, ms, source}`, tools `get_naming`, `update_naming`, `test_naming`; kept in `lasso.db`). A start never waits: the name is set as `lasso.title` in the background, never over a title given meanwhile. A trivial command (`git status`) is its own name at once; a command that looks like it holds a credential is never sent. Port of today's lasso `llm.go`, `autotitle.go`, `terminaltitle.go` (11 tests with a fake provider and a fake claude; the claude flags seen working on the dev host, about 5 s)
- [ ] Settings › Models: the naming model, the fallback, the two switches and the Test (the UI does not show them yet)

### Notifications

- [x] Web Push for the admin on: an agent's question, an agent's permission request, a bot's ask, and (off by default) finished work; from herdr-core's status (`AgentNotices`, the first fleet a baseline) and chat's asks, on chat's one push system and VAPID key (`push.ts`)
- [~] Per device and per kind: each registered browser is a chat device of the admin's person with its own kinds (`GET /api/push`, `POST/PUT/DELETE /api/push/devices[/<id>]`, `…/test`); chat's notifier asks lasso per device (`deviceAccepts`), so a device of lasso's takes a bot's ask only with `bot_ask` and no reply notifications. A client's devices are chat's as before. Not yet against a real push service
- [ ] The mod sends lasso a permission request's exact tool and input and a question's options, so a notification can say what is asked; through its tool events, never a `PermissionRequest` hook (one turns skip-permissions off)

### Bots

- [x] A bot's environment is its folder's fnox store, whatever provider its `fnox.toml` configures (`fnox.ts`): lasso lists names (secret or plain, and the provider), sets (the value on stdin, `--from-file /dev/stdin`, never an argument), reveals for the admin and removes, all through the fnox CLI (`/api/bots/<name>/env`, the `*_bot_env` tools). A bot with no store gets one on fnox's age provider, encrypted to the bot's OWN key (`<stateDir>/bot-keys/<bot>.txt`, 0600), with `root = true` so no parent config is read. A secret is refused when the store has no default provider, since fnox would keep it in plain text. The session runs as `fnox -c <folder>/fnox.toml exec -- claude …`; on this machine fnox gets the bot's key file and an empty `FNOX_CONFIG_DIR`, so the global fnox config of the person who runs lasso never reaches a bot, and `fnox exec` strips the key variable from the session (tested against fnox 1.50)
- [x] Inside a bot's sandbox fnox runs in there, never on this machine: lasso installs it (`mise use -g fnox`, at `~/.local/bin/fnox`) and writes the bot's key, on stdin, to `~/.config/fnox/age.txt` in the sandbox's home, which is fnox's default and outside the folder. The store travels with the folder; the key decrypts that bot's store only, so the sandbox holds nothing the bot does not already get as its environment. Driving a sandboxed bot's store (list, set, reveal) runs `isb exec … fnox` in its sandbox, so whatever the bot wrote into its own `fnox.toml` runs in there too
- [x] Environment references a bot's row still holds (`op://`, `env:`, `fnox:`, a value as written) move into its store at its next launch, one at a time, and are dropped; `fnox:NAME` under its own name is already there. A copied `op://` value no longer follows 1Password. A bot on another machine with references left is not started, and its `error` says why
- [x] A bot runs on this machine or on any machine herdr-core reaches over ssh (`machine`; its folder is a path there). Lasso does not know about isb: a bot in an isb sandbox is a bot on an ssh machine. Everything lasso keeps in a bot's folder (its `.mcp.json`, its fnox store, the relay, the mod) goes through `folder.ts`, here with the file system and elsewhere through herdr-core's `machine.exec` (stdin and output as base64, binary-safe). On another machine its fnox store is driven there (`remotePlace`: fnox from its PATH or `~/.local/bin/fnox`, the bot's own age key installed as `~/.config/fnox/age.txt` when there is none), the relay and the mod are copied into `<folder>/.lasso/`, and its channel URL is `http://127.0.0.1:<LASSO_LISTEN_BOTS port>`: the machine's ssh Host block must carry `RemoteForward 127.0.0.1:<port> 127.0.0.1:<port>` (and any other port the bot needs)
- [x] Setup in the UI: where the bot runs (this machine, or the machine and how lasso reaches it, `via ssh <target>`), the model profile, Own MCP servers only and Keep it running, its environment (names, set, reveal, remove), its MCP servers, its people (`/api/bots/<name>/people`) and skills (`list_bot_skills`, from `.claude/skills/*/SKILL.md`)
- [ ] Adding or changing a bot's MCP servers from Setup (the list only; `set_bot_mcp_server` and `remove_bot_mcp_server` exist)
- [ ] Moving one of the running bots to another machine: their stores are encrypted to `~/.lasso/age.txt` (a `key_file`), which must never leave this machine. They need re-keying to their own key first (decrypt on the host, `fnox set` again under a store lasso made), which nothing does yet
- [ ] A bot on another machine: its store and `.mcp.json` are that machine's; lasso neither lists nor changes them, and it launches the bot without fnox
- [ ] Not yet seen for real: a bot on an ssh machine launched under fnox there, its store set and revealed through `machine.exec`, its relay and mod copied there
- [x] A bot is a row (folder, machine, model, channel, extra arguments) and, while it runs, a terminal labelled with its name; `GET/POST /api/bots`, start, stop (held), delete (8 tests)
- [x] The supervisor starts bots every five seconds, resumes the conversation after a crash, starts fresh when a resume dies at once, backs off 2s to 60s, and confirms the development-channel warning. Seen with a real session: killed, back in about ten seconds with `--continue`
- [x] Connecting a bot (`POST /api/bots/<name>/connect`): lasso makes its chat inbox (in-process, owned by the administrator) and its token for lasso's tools, and writes both entries (`lasso-chat`, `lasso`) into the folder's `.mcp.json` (mode 600), where the tokens live and nowhere else. The relay entry points at lasso: its local listener for a bot on this machine, `LASSO_LISTEN_BOTS` (through the ssh RemoteForward) for one on another machine; connecting again keeps a token that is still the bot's and repoints the relay. Seen on the deployed service with a real session: created, connected, started with the mod and only its own MCP servers, and a message sent as the owner through lasso came back answered in the thread
- [x] A model profile per bot (`profile`, none by default): its session starts with that profile's environment; a profile that does not exist, or lasso's gateway for a bot on another machine, fails the launch with the reason
- [x] Connect for a bot with no chat inbox, from its Chat and Jobs
- [ ] Disconnecting or deleting a bot also removes its chat inbox and tools token, after asking, since a chat bot's threads are deleted for good
- [ ] A bot on another machine signed in: it needs `CLAUDE_CODE_OAUTH_TOKEN` (or another credential) in its fnox store (`set_bot_env`); without one it stops at Claude Code's first-run screens
- [ ] Relaunch after a reboot: `lasso-next.service` starts after the user session and the supervisor does the rest (not yet tried with a real reboot)
- [x] Bots list and bot page: state, where it runs, Start, Stop, Restart, Delete (in Setup), why its last launch failed, its terminal
- [ ] A new bot from the UI (the prototype has none; `create_bot` exists): today a bot is made by telling Claude, or with the API
- [x] Bot page: Chat, Jobs, Terminal and Setup in the URL (`/bot/<name>/threads/<id>`), chat first with its threads in a sidebar or a drawer for a bot with a chat inbox: the list (main first, new, rename, archive), the open thread with earlier messages on scroll up, a composer whose draft is kept per thread, sends shown at once and reconciled by `client_id`, each message's state, the thread's asks as cards, and the inbox's presence in the head. Seen with a real session: a question sent, its ask answered from Now, the answer back in the thread
- [x] Jobs face for a bot with an inbox: each job's schedule in words and its next run on the job's own clock, on/off, Run now, Delete after asking once, and a form with a schedule builder (every N minutes or hours, daily or weekdays at a time, raw cron), a required IANA time zone that starts as the browser's, and chat's next five fire times before saving
- [ ] Change a job's prompt or schedule from the Jobs face (today: delete and make it again), and its webhook
- [ ] Threads list by last activity needs a `last_message_at` on chat's thread; until then the order is by what this page has seen arrive, else by creation
- [ ] Render a bot's Markdown in a thread (shown as written today)
- [ ] Liveness and alerts
- [x] A bot can have several channels (`channels`), as the running bots do (mail, chat bridges, the hotline)
- [x] Lasso is an MCP server (`/mcp`): list_agents, list_projects, create_agent, send_agent, read_agent, wait_agent, close_agent keep their names and arguments. Driven for real: an agent started in a worktree, waited on and closed
- [x] MCP parity, phase 1: every `/api` route is an action with one Effect schema (`actions.ts`, lasso's table in `api.ts`), served both as the route and as the tool of the same name, so a tool does what the route does. 41 lasso tools: agents and terminals (get_fleet, list_agents, create_agent, send_agent, read_agent, wait_agent, close_agent, answer_question, trust_folder, get_changes, list_seen, mark_seen), parked agents (park_agent, list_parked, resume_parked, forget_parked), bots (list_bots, get_bot, create_bot, update_bot, delete_bot, start_bot, stop_bot, restart_bot, connect_bot), a bot's environment (list_bot_env, set_bot_env, reveal_bot_env, remove_bot_env), its MCP servers (list_bot_mcp_servers, set_bot_mcp_server, remove_bot_mcp_server), machines (list_machines, add_machine, remove_machine), projects, models and providers (get_models, update_models, list_providers, update_providers). Chat's 31 person actions are `chat_<action>` tools, each run through `/api/chat` itself as the admin. A route takes the UI's argument names (`terminal`, `t`, `cwd`) as aliases. The parity test fails when a route in `main.ts` is served by hand, when chat's People API serves a route that is not an action, or when an action has no tool; streams and file bytes are named in `notActions` with why
- [x] A bot's MCP servers (`botmcp.ts`): list from its `.mcp.json` (a value is shown only when it names the bot's environment as `${NAME}` or cannot be a credential; chat's entry and lasso's tools entry are marked managed and change only by connecting), add or replace a stdio server (command, args, env) or an http/sse one (url, headers), remove one; every other key and entry of the file is kept, written whole at 0600. A credential is never written: a header or variable whose name looks like one must be `${NAME}`, NAME must be in the bot's store, and Claude Code expands it from the session's environment, which fnox gave it (`"Authorization": "Bearer ${ISB_TOKEN}"`)
- [~] MCP parity, the rest: terminals and splits, transcripts, dialogs, appearance, usage, projects, Access, a bot's people and skills, and notifications are actions and tools now; people and grants (chat's admin actions) are not. Each new route must be an action, or the parity test fails
- [x] `/mcp` on the Access listener for the admin only: a person Access verified who is one of `LASSO_ACCESS_EMAILS` (unset means nobody there), never a service token, never a request carrying a bot's token (`mcpAdmitted`, unit-tested). Not yet tried through the tunnel from claude.ai
- [x] A bot's own tools (`bot-tools.ts`, `/bot-mcp` on the local and bots listeners): the agent tools (list, create, send, read, wait, close agents; list_projects, list_branches), itself read only (get_bot, list_bot_env, list_bot_skills, list_bot_mcp_servers, its name never an argument), and the browsers granted to it (list_browsers, browser_address with its own token). A per-bot token (`lbt_…`, its SHA-256 in `lasso.db`) in its `.mcp.json`; missing, wrong or a deleted bot's is 401. Every action is classified in `botAccess`, and a test fails on one that is not, so no admin action becomes a bot's by accident. Connecting removes a `gate` entry
- [x] A migration dry-run (`bun scripts/migrate-bots.ts`): for each of the 12 running bots, where it would run, its channels, the servers it keeps, its env names, its jobs, and what needs attention. It changes nothing
- [x] Watch jobs in chat (206 tests), deployed: chat schedules, the bot's channel runs the command in the bot's own environment with a minimal environment and a timeout, silence delivers nothing, output of several runs is appended to one event, failures are damped. Not yet seen with a real session
- [ ] Migrate the running bots, one at a time with a way back: host bots first (jessica, stub, clem, ledger, exa), then those on other machines. Each needs its chat bot and token, its tools token, its browser grants, and its jobs moved to chat; its fnox store is used as it is (lasso launches it under `fnox exec`), and a bot going to another machine needs its store re-keyed (see above)

### Browsers

- [x] Browsers for agents and bots (`browsers.ts`, `cdp.ts`, `handoff.ts`, `api-browsers.ts`; tools `list_browsers`, `create_browser`, `update_browser`, `delete_browser`, `start_browser`, `stop_browser`, `browser_address`): launched by lasso (own profile, headless by default, the anti-automation flag off and a regular Chrome user agent, a socks5 proxy with `--host-resolver-rules` so nothing resolves past it, a systemd scope capping CPU and memory, a stale Chromium from a gone lasso reclaimed, stopped when idle) or remote at a DevTools address. Reached at `/cdp/b/<id>/<token>/` with per-holder signed tokens that stop working when a grant goes; a foreign Origin is refused. A granted bot gets `LASSO_BROWSER_URL` and a chrome-devtools-mcp server in its `.mcp.json` at each start (its own `browser` entry wins); `create_agent` gives an agent the browser asked for or the default for agents, as `LASSO_BROWSER_URL` plus a note in `--append-system-prompt`. Chosen from a smoke test of fresh Claude Code sessions (bare CDP address, chrome-devtools-mcp, the current lasso's bridged tools): a bridge writes screenshots on lasso's machine rather than the session's, so lasso hands out addresses and the session drives
- [x] Settings › Browsers in the UI: list (a remote one shows Reachable or Not answering), create (launch or remote), edit proxy, bypass, headless, flags, idle stop, grants and the default for agents, start, stop, delete, copy the admin's address; a Browser choice in the new-agent dialog. minime, local and kitesurf are set up as remote browsers, minime granted to eba
- [ ] An agent on another machine gets no browser yet: lasso's address reaches this machine's sessions and bots (through their ssh forward) only

### Access

- [x] Settings › Access is lasso's own front door (the Cloudflare connection, the hostname, admins, client session length, each bot's Access app and its drift): `cloudflare.ts` over the Cloudflare API with `LASSO_CLOUDFLARE_API_TOKEN`, each bot's app at `<LASSO_PUBLIC_HOSTNAME>/b/<bot>` with one policy (its people and the admins), drift when Cloudflare's copy differs, refused writes and `connected: false` without a token. Admins are `LASSO_ACCESS_EMAILS` plus those added, read live by the Access verifier and `/mcp`.

### Shells and release

- [ ] Desktop shell (webview)
- [ ] Phone shell (webview) for Now and threads, handing terminals to herdr's app
- [ ] After web and desktop: spike ns-effect-ui (a NativeScript host for Effect UI, one day old at the time of writing, no WebView) by running the Now screen under its HTML mode on an iOS simulator, to see how much of the view code survives
- [x] Cloudflare Access verified on a listener of its own, fail closed, people named in `/etc/lasso-next.env` (6 tests)
- [x] Deployed as `lasso-next.service` (local 8390, access 8396), `LASSO_DOMAIN` through a Cloudflare tunnel behind an Access app; every install-specific value in `deploy.env` (`deploy.env.example`). `mise run deploy` rebuilds and restarts
- [x] Deploys with Alchemy in the sandbox (`infra/`): a `Release` resource builds into the drop folder, `lasso-next-release.path` on the host installs and reports back, and the CNAME and the "Lasso" Access app are adopted with no change to either (seen with a read-only deploy)
- [x] `mise run deploy` fails (status 3) when Alchemy stops for approval with no terminal to ask at, where it used to exit 0 having changed nothing; `scripts/alchemy.sh` passes Alchemy's exit status through; `mise run deploy:yes` (or `--yes`, `CI=true`, `LASSO_DEPLOY_YES=1`) approves the plan up front
- [ ] First Alchemy deploy to the running service, then retire `scripts/deploy.sh`
- [ ] The runtime token: a deploy token with API Tokens Write in 1Password, then a deploy that creates it
- [ ] Alchemy's state keeps the runtime token in plain text once it exists (`infra/.alchemy/state`, git-ignored): Alchemy 2.0.0-beta.87's `localState()` writes a `Redacted` value as `{"__redacted__": "<value>"}` and has no encryption of its own (only its Cloudflare state store encrypts, server-side). Proposed: a state layer in `infra/src` around `localState()` that seals each `Redacted` value with AES-256-GCM before it is written and opens it on read, keyed by `LASSO_ALCHEMY_STATE_KEY`, set in `deploy.env` (an `op://` reference is fine) and passed by `scripts/alchemy.sh`: 32 random bytes, base64 (`openssl rand -base64 32`). Losing it loses the token in the state, not the token
- [ ] Schema as numbered `.sql` migrations in Alchemy's format, applied by lasso at start (proposed in the deploy work)
- [x] Event streams stay open (a quiet stream held 40 s in a test; an earlier claim that this was fixed was wrong)
- [ ] Signed-in path checked in a browser (the edge shows the Access sign-in; nobody has signed in yet)
- [x] The release is one file: the built UI is inside the binary
- [ ] Self-update
- [ ] Cut over from the current release as the next major version

## Chat

- [x] Slice 1: schema, people and bot APIs, the channel (reply, ask, ask_withdraw, ask_resolve, thread_read), admin CLI, end-to-end test
- [x] Verified against a real Claude Code session: messages, asks with options and free text, `ask_resolve`, and permission relay (Allow from the inbox closed the terminal's dialog). The channel's tools are always loaded, and it holds the first event until the session has settled, because Claude Code drops events sent the moment a channel connects
- [x] Slice 2 (165 tests): the owner's API; asks with categories, deadlines, drop with undo; jobs with a required time zone, cron with DST tests, webhooks and the bot's own job tools; permission relay for the owner only, off unless turned on from the CLI; attachments confined to the bot's folder; Web Push with quiet hours; one compiled channel binary
- [x] An admin API (kept in the library; lasso does not serve it), bot presence for the owner, pruning after 30 days, job commands in the CLI
- [x] Inside lasso: one process, one database, one deploy. Chat's tables are `chat_…` in `lasso.db`; lasso runs its store, push and loops (`packages/server/src/chat.ts`). `/api/chat/*` is the People API served in-process as the administrator (the one person who owns bots, else `LASSO_ADMIN_PERSON`, else a new person), so the UI is unchanged. `/relay/v1`, `/bot/v1`, jobs' webhooks and `/mcp` with a bot token are served on the local listener and on `LASSO_LISTEN_BOTS`, which serves nothing else. Provisioning calls the store. Chat's 210 tests (26 end to end through the relay binary) and the relay's `go test` run in lasso's `mise run test`, and lasso's own test drives the relay through lasso's routing
- [x] Owner-side operations are one table of actions each for a person and for the administrator (`server/src/actions.ts`: name, description, route, query, body schema, a plain function), which `/v1`, `/api/chat` and the Admin API dispatch through
- [x] The person actions are MCP tools on lasso's `/mcp` (`chat_<action>`), run through `/api/chat` as the admin, with the parity test
- [ ] The admin actions (people, devices, grants) as `/api` routes and tools, and a client's tools limited to their bot (TASKS Decisions)
- [x] The former standalone service's data is in lasso's database and that service is retired; its tables move to their `chat_` names at start (`renameFormerTables`)
- [ ] Retire the standalone repository
- [~] A thin relay in place of the channel binary (measured: 82 MB on disk, 64 MB of memory per bot): a small native program beside the bot that passes messages to the server, where the logic lives, and runs only watch commands and attachment file moves locally
- [ ] Web Push against a real push service; jobs and attachments with a real session
- [ ] Reachable by other people's devices: per-bot paths behind their own Access applications (see Decisions)
- [ ] A bot on another machine's relay through `LASSO_LISTEN_BOTS` (its ssh RemoteForward; tested only in unit tests)
- [ ] Bridges into the same thread model: Mattermost, the hotline, SMS
- [ ] Phone client for other people (the existing app's replacement)
- [ ] Migrate people, grants and threads from the current lasso

## Retiring what this replaces

- [ ] Once lasso's gateway serves the DeepSeek agents: remove the subagent-models plugin from Claude Code, stop its service on the host, and retire the hosted gateway. Each on the owner's go-ahead

## Open questions

- Custom channels need `--dangerously-load-development-channels` while channels are a research preview.
- Anthropic's docs say routing Claude Code to non-Claude models through a gateway is unsupported. Profiles on lasso's gateway and `lasso:` agents rest on that.
- Whether a bot behind a gateway keeps channels, which need claude.ai or Console sign-in.
- Effect UI is installed from a pinned snapshot commit; it is not on npm.
