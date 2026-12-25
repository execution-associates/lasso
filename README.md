<div align="center">

<img src="brand/throne-wordmark.png" alt="throne: the Execution Associates EXA monogram beside the word throne, over a blue-hour coast" width="460">

**Run coding agents, bots and terminals on every machine you own.
See what needs you in one place. Answer it with a tap.**

[Watch the walkthrough](#a-three-minute-walkthrough) · [Install](#install) · [What you get](#what-you-get) · [Developing](docs/development.md)

</div>

An agent that waited forty minutes on a question you never saw did nothing for
forty minutes. Throne is one place for every coding agent, long-lived bot and
plain terminal you run, on this machine and any other you reach over SSH.

But it is less an agent manager than a system for managing work. It surfaces
what matters, gets a decision out of you, and keeps the context where you left
it.

## A three-minute walkthrough

https://github.com/user-attachments/assets/10d69605-0164-46ba-8205-3feec87b45c9

<p align="center"><sub><a href="docs/assets/readme/walkthrough.mp4">Play the video</a> (3 min, narrated, with captions). Every screen in it is a real throne running real Claude Code sessions in a throwaway sandbox.</sub></p>

## What you get

- **Now: what needs you, first.** One page sorts everything you run into what
  is asking for you, what is working, what finished since you last looked, and
  what is sitting quiet.
- **An Inbox you answer with a tap.** A question or a permission prompt from
  any agent or bot becomes a card with its options. Pick one, or answer in your
  own words, and the agent carries on. An option can be a link: tapping "Send
  to Curtis" opens Messages with the text written and answers the ask.
- **Agents that don't collide.** Start one from a prompt and a repository. Each
  gets its own git worktree and branch, on the machine you choose. Claude Code
  and Oh My Pi both run here.
- **The real terminal, plus a readable chat.** An agent's page is its actual
  terminal. Switch to Chat to read the same session as a conversation, its
  reply coming in word by word as it is written. Above the composer, expand
  or collapse the task list and running subagents separately. Switch the
  model and thinking effort below the composer. On this machine, switching
  between Chat and Terminal moves unsent text with you when the Claude Code
  mod or Oh My Pi extension supports it. Attachments stay in their original
  view. If both have different drafts, Throne keeps both instead of overwriting
  either. Files and changes sit beside the conversation.
- **Forks keep the context straight.** A bot has one conversation with you.
  To take a topic aside, **Fork** the bot from its chat: a new agent starts
  from everything the bot knows so far, nested under it, and the bot's own
  chat stays where you left it.
- **Bots are teammates, not tasks.** An agent has one job and is done when it
  is merged. A bot stays: a long-lived Claude Code session with its own folder,
  instructions, chat and scheduled jobs. Throne keeps it running, and
  tells you when it stops answering.
- **Any model.** Open **Model** when starting Claude Code and type to filter.
  On throne's machine you can pick a gateway model, including models from your
  Codex login, without making a profile. In **Settings › Agents › Profiles**,
  map Opus, Sonnet, Haiku and subagents separately for reuse by agents and bots.
  For an endpoint that needs a token, paste it or a 1Password `op://` reference.
  Gateway sessions use [MCP servers configured in Claude Code](https://code.claude.com/docs/en/mcp),
  not connectors imported from claude.ai.
- **Agents that run agents.** Throne is an MCP server: everything the UI does is
  a tool. One agent can start others, hand them work, read what they did and
  report back.
- **Commands that outlive a session.** Use [schedule_command](docs/development.md#scheduled-commands)
  over MCP to run a shell command once, repeat it, or monitor a stream until
  you cancel it. Throne can wake an agent when there’s an update.
- **Run it by voice.** Add that same MCP server to claude.ai as a connector and
  talk to Claude on your phone: ask what your agents are doing, tell one what
  to do next.
- **Open it inside Claude.** With that connector, ask Claude on claude.ai or in its
  desktop app to open throne, and throne itself opens in a panel beside the
  conversation.
- **Plain terminals too.** A dev server, a test watcher, a shell, next to the
  agents that depend on them. Over MCP, `start_terminal` opens a shell or a split
  (`parent` sets its parent). Pass its `address` or one from `list_terminals` to
  `read_terminal` for the screen and up to 400 lines of history, `send_terminal`
  for text plus Enter, or `send_terminal_keys` in plain terminals for keys like `["up", "enter"]`
  or `["ctrl+c"]`. `close_terminal` ends a plain terminal and its children.
- **Your phone is a full client.** The same throne at a phone's width, with a
  push notification the moment something lands in the Inbox.

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/assets/readme/now.jpg"><img src="docs/assets/readme/now.jpg" alt="The Now page: an agent's question and a bot's at the top, one agent working, two bots, and four agents finished since you looked"></a><br>
      <b>Now</b>: what needs you is at the top
    </td>
    <td width="50%" valign="top">
      <a href="docs/assets/readme/agent.jpg"><img src="docs/assets/readme/agent.jpg" alt="An agent's page: Claude Code in its terminal writing tests, with what changed in its folder beside it, showing the diff of the file it edited"></a><br>
      <b>An agent</b>: its terminal, its files, its changes
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/assets/readme/new.jpg"><img src="docs/assets/readme/new.jpg" alt="The New dialog: a prompt, the repository and base branch, the agent, model and thinking effort, and the machine"></a><br>
      <b>New agent</b>: a prompt, a repository, a machine
    </td>
    <td width="50%" valign="top">
      <a href="docs/assets/readme/bot.jpg"><img src="docs/assets/readme/bot.jpg" alt="A bot's chat: its question about fourteen streaming subscriptions with three options, its reply, and its own instructions file open beside it"></a><br>
      <b>A bot</b>: a chat, its own instructions, asks you answer in place
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/assets/readme/providers.jpg"><img src="docs/assets/readme/providers.jpg" alt="Settings, Models: the Claude Code subscription and an added provider with its model list, above the profiles agents and bots can start on"></a><br>
      <b>Models</b>: providers you add, profiles you start on
    </td>
    <td width="50%" valign="top">
      <a href="docs/assets/readme/jobs.jpg"><img src="docs/assets/readme/jobs.jpg" alt="A bot's Jobs: a check every morning and a list every Friday, each with its schedule, time zone and next run"></a><br>
      <b>Jobs</b>: work a bot does on a schedule
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/assets/readme/terminal.jpg"><img src="docs/assets/readme/terminal.jpg" alt="A plain terminal running a loop that asks a printer for its status and times out, listed under Terminals"></a><br>
      <b>Terminals</b>: the shells your agents work beside
    </td>
    <td width="50%" valign="top">
      <a href="docs/assets/readme/lead.jpg"><img src="docs/assets/readme/lead.jpg" alt="An agent's chat: asked to lead an investigation, it started two more agents through throne's tools, which appear in the agent list, and reports on what each did"></a><br>
      <b>Agents that run agents</b>: one leads, two do the work
    </td>
  </tr>
</table>

<p align="center">
  <a href="docs/assets/readme/phone.jpg"><img src="docs/assets/readme/phone.jpg" alt="Throne on a phone: the Now page with a bot's question, and that bot's chat with its ask" width="560"></a><br>
  <sub><b>On a phone</b>: the same Inbox, the same answers.</sub>
</p>

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/execution-associates/throne/main/install.sh | sh
export THRONE_DATABASE_URL=postgresql://throne@127.0.0.1:5432/throne   # your Postgres
throne                        # then open http://127.0.0.1:8290
```

Throne keeps its state in a Postgres server (16 or later) that you give it in
`THRONE_DATABASE_URL`; put the password in `~/.pgpass` (mode 600) rather than in
the URL. It makes its own tables on first start.

It installs the newest release for Linux (x64, arm64) or macOS (Apple
silicon): `throne`, one program, and the Claude Code mod in
`~/.local/share/throne`, with `throne`, `throne-ask` and `throne-ask-wait` linked
into `~/.local/bin` (an agent's `throne ask` and `throne ask wait`, by the names
agents know them by). `throne --version` says which release runs.

Throne needs [herdr-core](https://github.com/herdrdev/herdr-core) (`hc`) on the
same machine: it is what keeps every terminal alive and reports what each agent
is doing. Agents are your own Claude Code, on your own login.

Throne listens on loopback only, and that listener trusts whoever reaches it.
To run it as a service, see [Deploying](docs/development.md#deploying).
For streaming Claude Code replies, run `throne tap` beside it ([below](#streaming-chat-the-tap)).

Oh My Pi agents started or resumed on the same machine stream directly into
Chat, without the tap. Throne loads an extension for that run only. Chat shows
the model, thinking effort and how full the context is under its composer.
When omp asks a question, answer in the Inbox or the terminal, whichever is
handy. Forms the Inbox can't represent stay in the terminal.

### The desktop app

Throne is also a desktop app for macOS, Windows and Linux: a window on your
throne that stays in the tray when closed, shows the Inbox as native
notifications, opens `throne://` links and updates itself. It needs a throne
running somewhere it can reach (its Cloudflare Access address, or one on this
machine or your tailnet); it asks which on first launch.

- macOS (Apple silicon and Intel, signed and notarized): [Throne.dmg](https://github.com/execution-associates/throne/releases/latest/download/Throne.dmg)
- Windows: [Throne-windows-x64-setup.exe](https://github.com/execution-associates/throne/releases/latest/download/Throne-windows-x64-setup.exe) (not yet signed: SmartScreen asks once)
- Linux: [AppImage](https://github.com/execution-associates/throne/releases/latest/download/Throne-linux-x86_64.AppImage) or [.deb](https://github.com/execution-associates/throne/releases/latest/download/Throne-linux-amd64.deb)

### The iPhone app

Throne for iPhone (`mobile/`) is the same window on your throne, built for
TestFlight: it asks which throne to open on first launch and opens it from then
on, and its icon's Switch Server quick action picks another. It notifies
through Apple's push service, as the server's Web Push does, and a tap opens
what needs you. Building and signing it: [The iPhone app](docs/development.md#the-iphone-app).

### Streaming Chat: the tap

Claude Code writes a reply to its transcript only once the reply is whole, so
on its own a Chat shows each answer when it is finished. `throne tap` lets the
Chat show it as it is written. It is the same binary, run as its own process
(`throne-tap.service` when throne runs as a service).

- **What it is:** a proxy on `127.0.0.1:8380` (`THRONE_TAP_PORT`). A Claude
  Code agent or bot throne starts or resumes on this machine while the tap runs
  gets `HTTPS_PROXY` pointed at it, so its traffic goes through the tap.
- **What it reads:** `api.anthropic.com`, and the hosts you send a secret to
  (below). For each it presents a certificate from an
  authority of throne's own, which may sign for that one name and no other. They
  are kept in `~/.throne/state/tap`, and only the agents and bots throne starts
  are told to trust them (`NODE_EXTRA_CA_CERTS`). Every other host is passed
  through encrypted and unread.
- **Secrets:** in Settings › Connections › Secrets, each secret is a name, a note and a
  value (or an `op://` reference). A command gets one with `throne secret exec
  NAME -- command`, a job by naming it. Give one a host and a header and the
  tap adds it to every request an agent or bot sends to that host, so they
  call the API without holding the key; a session started before the host was
  added needs a restart to trust it. Every value is masked as `⟨secret NAME⟩`
  in what a session sends its model, wherever it shows up; an agent can reveal
  one (`read_secret`) or unmask it in its own session (`unmask_secret`).
  Secrets change only from this machine's own throne.
  [docs/development.md](docs/development.md#secrets) says which clients the
  tap covers and its limits.
- **What it keeps:** the streamed reply of each session's main thread, plus
  the model, effort and context window its latest turn asked for, which the
  Chat shows under its composer. Nothing else of a request is kept.
- **What it leaves alone:** Claude Code still talks to Anthropic's own
  address, so Remote Control and your login work as before.
- **Turning it off:** stop the tap, or set `THRONE_TAP=0` in throne's
  environment. Agents and bots started then go out directly. One already
  running picks up the change when it is next started or resumed.

Because every process an agent runs (its shell commands, its MCP servers)
goes out through the tap, restarting or redeploying throne never touches it.

### Reaching it from anywhere

Throne runs agents as you, with a terminal and your files, so never give it a
public port or point a tunnel at the local listener. The recommended way to
reach it from a phone or another computer is a Cloudflare Tunnel with
Cloudflare Access (Zero Trust) in front. Throne has a second listener for
exactly this: it checks the Access assertion on every request itself, so a
request that did not come through your Access application is refused even if
it reaches the port.

1. In Cloudflare Zero Trust, create a tunnel and run `cloudflared` on the
   machine throne is on.
2. On that machine, open `http://127.0.0.1:8290` and go to Settings › Server.
   Under **Admins**, set your email addresses (only they are admitted), and
   under **Remote access**, the **Public host name** (`throne.example.com`).
   Save each.
3. Let throne set up Access, or do it by hand:
   - **With a Cloudflare API token:** make an account token with Access: Apps
     and Policies Edit, put it and your account id in **Cloudflare API token**
     and **Cloudflare account** under Settings › Connections › Cloudflare,
     save, and press **Set up with Cloudflare** under Remote access.
     Throne finds the self-hosted Access application at your host name, or
     makes one whose one policy admits the admins (and keeps it in step when
     they change). It then fills in the team, the application's audience and
     the listener's port (`8096`). An application you made yourself is
     adopted as it is: its policies stay yours.
   - **By hand:** add a self-hosted Access application for your host name
     with a policy that allows only your own email addresses, then fill in
     **Access team** (the name in `your-team.cloudflareaccess.com`),
     **Application audiences** (its AUD tag) and **Access listener port**
     (any free port, such as `8096`), and save.

   The Access listener opens at once, on loopback, and the panel says where
   it listens, or why it does not. These settings change only from this
   machine, never through Access.

4. Point the tunnel's public hostname at `http://127.0.0.1:8096` (your port),
   the Access listener, not at 8290.

Open `https://throne.example.com`, sign in through Access, and it is the same
throne. `GET /healthz` is the one path throne answers without an assertion, so an
uptime monitor can use it once the Access application lets that path through.
[Settings](docs/development.md#settings) lists every variable, and
[Deploying](docs/development.md#deploying) describes `bun run deploy`, which
creates the DNS record and the Access application from a `deploy.env` (the
tunnel's ingress stays yours to set).

## How it fits together

- **herdr-core** owns the terminals and each agent's status (working, idle,
  blocked). Throne never guesses status from a screen.
- **throne** is one binary: a server with the web UI inside it. It adds the
  Inbox, worktrees, bots, chat, jobs, notifications and the MCP tools.
- **The throne mod** is a Claude Code plugin. It turns Claude Code's questions
  and permission prompts into Inbox asks, and gives an agent `ask_user` to put
  its own questions to you. Throne supplies the bundled mod when it starts,
  forks or resumes a Claude Code agent or starts or restarts a bot. If you
  have the `throne` plugin enabled, Claude Code uses your copy. Disable it to
  use the bundled version. On another machine, throne needs Python 3 to check
  for the plugin and copy the mod. Sessions can start if that step fails.
- **Bots** are Claude Code sessions with one instructions file, `CLAUDE.md`.
  Throne types each chat message into the bot's terminal, and the bot answers
  with its chat's tools.

[docs/development.md](docs/development.md) has the repository's layout, how to
work on it, how it deploys and every setting.
