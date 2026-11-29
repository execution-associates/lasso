# lasso mod

A Claude Code mod (a plugin whose `hooks/hooks.json` names a function-hooks module).

It does these things:

- **Agents on other models.** Each agent in the config is offered to the model as the subagent type `lasso:<name>`, on the model the config gives it. A request for a model id of the form `<provider>/<model>` goes to lasso's model gateway, which answers in Anthropic's Messages format.
- **Lasso's channel tools stay in front.** Every tool named `mcp__lasso-chat__*` is described to the model not deferred (`isDeferred: false`), because a deferred reply tool is not called.
- **Skills before the first reply, on gateway models.** A main-loop prompt for a model that is not Anthropic's carries one extra line of system prompt asking it to load the skills that cover a task before replying.
- **Closing itself.** `close_self` (one of the session's own tools, so an MCP server named lasso cannot hide it) ends the session's own agent through lasso, as `close_agent` does (its terminal, `$HC_TERMINAL_ID`, and the worktree rules). With no lasso to answer, `hc run --bg --no-parent --rm sh -c 'hc kill "$1"; hc rm "$1"' sh "$HC_TERMINAL_ID"` in a shell does the same: from a terminal of its own, because killing the agent's own terminal ends the shell that would run the `hc rm`.

- **Asking the person.** `ask_user`, `get_ask`, `withdraw_ask` and `list_my_asks` are the session's own tools (added through `tool.list`, like `close_self`): an ask lands in lasso's Inbox and on Now with the session's title, a link to it and its `labels`, and pushes to the person's phone unless `quiet`. The asker is the session's `$HC_TERMINAL_ID` and session id, sent as headers, never an argument. The answer is waited for with Claude Code's Monitor on `lasso-ask-wait <ask_id>` (one line, `<ask_id> answered <choice> <text>` or `<ask_id> dismissed|expired|withdrawn`, then it exits) or `lasso-ask-wait --label <label> [--new]` (one line per settled ask of this agent with that label, and it keeps running). Every session's system prompt gets a section on this, `lasso:asks` (asks.ts). A session started with `LASSO_ASKS_QUIET=1` files every ask without a push.
- **Claude Code's dialogs in the Inbox.** While AskUserQuestion is up, each question is an ask labelled `question` too; the first answer wins: answered in lasso, the dialog closes and the answers are the tool's result (no keys typed, so it works outside herdr-core's terminals too); answered in the terminal, the asks are withdrawn. A multi-select or a number question stays in the terminal alone. The Inbox shows the ask in place of the terminal's own dialog card. A permission prompt in a session outside herdr-core's terminals is an ask lasso only shows (`permission`, "answer it in the terminal"), withdrawn when the session moves on; in a herdr-core terminal lasso shows and answers the prompt from the terminal's status, so nothing is filed. The prompt hook (`tool.check`) only reads the engine's verdict and never changes it; no PermissionRequest hook is registered.

**It does nothing outside lasso.** It acts only in a session lasso started (lasso sets `LASSO_SESSION=1`, and `LASSO_GATEWAY_URL` when it names its gateway) or on the machine lasso runs on, where lasso answers on its loopback (one request at session start). Anywhere else it reads no file, registers nothing and sends nothing. The channel tools rule above applies only where lasso's channel tools exist.

## Install

From the Execution Associates marketplace, in Claude Code:

```
/plugin marketplace add execution-associates/claude-plugins
/plugin install lasso --marketplace execution-associates/claude-plugins
```

or in claude.ai: Plugins › Add › Add marketplace › Add from a repository, `execution-associates/claude-plugins`, then install lasso. Lasso also loads this folder into the agents it starts (`--plugin-dir`) when the plugin is not installed.

On lasso-next's own machine, `scripts/deploy.sh` makes the deployed copy a marketplace of one plugin, `lasso@lasso-next` (`~/.local/share/lasso-next/mod`, read in place, so each deploy updates it). Installed at user scope, every Claude Code session there has the mod, and lasso stops passing `--plugin-dir`:

```
claude plugin marketplace add ~/.local/share/lasso-next/mod
claude plugin install lasso@lasso-next --scope user
```

`claude plugin uninstall lasso@lasso-next` and `claude plugin marketplace remove lasso-next` take it out again.

A model profile is not the mod's. Lasso gives an agent or bot it starts on a profile that profile's environment variables (`ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_OPUS_MODEL` and the rest), and a session on no profile is plain `claude`.

Anthropic does not support routing Claude Code to non-Claude models through a gateway. This mod does it anyway; expect rough edges on models that handle tool use or long prompts differently from Claude.

## Configuration: `~/.config/lasso/models.json`

The lasso server and this mod both read and write this file; [`models.schema.json`](models.schema.json) is its contract. The mod creates it with mode 600 when it is missing, and reads it again whenever it has changed, checked at session start and at the start of every turn. A file that stops parsing leaves the last good one in force and logs why.

```json
{
  "agents": [
    {
      "name": "deepseek",
      "model": "deepseek/deepseek-v4-flash",
      "description": "Bulk reading and summarizing."
    }
  ]
}
```

| Key        | Meaning                                                                                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agents[]` | `name` and `model` are required. `description` says when to delegate to it; `prompt` is its system prompt (the general-purpose agent's when left out); `effort` is `low`, `medium`, `high`, `xhigh` or `max`. |

A model id Claude Code knows (`claude-fable-5-2`, or an alias such as `haiku`) goes to Anthropic on the session's own login. An id of the form `<provider>/<model>` goes to the model gateway.

The mod keeps every key it does not own when it writes the file, so the server may store more there. A bad entry is skipped with a logged warning and the rest of the file stands.

The file a missing one is created as has no agents.

## The skills note

A model that is not Anthropic's has been seen answering a channel message with its reply tool before loading the skill that governed the reply, and a sent reply cannot be corrected. So the system prompt of a request to a gateway model ends with one section, `lasso:skills-first`:

> Before you reply to anyone, send a message with any tool, or start a task, look at the skills available to you and load every one whose description covers what you are about to do, then follow it. When none covers it, go ahead without one. Do this before your first reply: a reply that has been sent cannot be taken back.

It asks for a skill only when its description covers the task, so a reply that needs none costs nothing. A request to a Claude model never carries it.

It is decided per request:

- A session whose own model is a gateway model has it in every system prompt (a `prompt.compose` section, session scope, last).
- A Claude session does not, nor does its prompt while a subagent runs on a gateway model.

`/lasso status` says whether the note is in this session's system prompt.

## The model gateway

Lasso's own server runs a model gateway on loopback that speaks plain Anthropic Messages: the same request body, the same stream events, the same error shapes. The mod sends it every request whose model is a `<provider>/<model>` id.

**Where.** `<gateway>/v1/messages`, where `<gateway>` is `LASSO_GATEWAY_URL` when set, else `http://127.0.0.1:8390/llm`.

**What is sent.** The request body, unchanged. The session's Claude credentials are removed: no `Authorization`, no `x-api-key`, no cookies, and no OAuth capability in `anthropic-beta`. When `LASSO_GATEWAY_KEY` is set, it goes as `Authorization: Bearer`. The mod stores no key.

**When it cannot be reached.** The request fails loudly and nothing is sent to Claude in its place.

**Thinking blocks.** The gateway returns a provider's reasoning as `thinking` blocks whose signature begins `lasso-llm:` (`lasso-llm:<provider>/<model>`). A later request to the gateway keeps them. A later request to Anthropic, which would refuse that signature, has every block with that prefix removed.

**Which models it serves.** `GET <gateway>/v1/models` lists the configured ids, each with its `context_window` and `max_output_tokens` where lasso knows them. The mod reads the list at session start, each time `models.json` is reloaded, and at most once a minute at a turn's start. It uses it to say whether the gateway answers, to offer the ids as suggestions in the pane, and for the context windows below; nothing routes by that list.

**Context windows.** Claude Code gives a model it does not know a 1M window, so a conversation on a smaller gateway model would overrun it before compacting. Where the list gives a model's `context_window` and it is under 1M, the conversation compacts at that window (100K at least, Claude Code's floor):

- A `lasso:<name>` agent is registered with `autoCompactWindow` set to its model's window.
- A session whose own model is a gateway model gets `CLAUDE_CODE_AUTO_COMPACT_WINDOW` set in its process environment, checked again at each turn's start and removed when the session's model is Claude's or has no known window. A value the mod did not put there is the person's and is left alone. The variable is the session's, so its subagents on Claude models compact at that window too.

When the gateway does not answer, or a model has no window in the list, nothing is set and Claude Code's own window stands.

| Variable              | Meaning                                                    |
| --------------------- | ---------------------------------------------------------- |
| `LASSO_GATEWAY_URL`   | The gateway's base URL for this session, over the default. |
| `LASSO_GATEWAY_KEY`   | Sent to the gateway as a Bearer token.                     |
| `LASSO_MODELS_CONFIG` | Another path for `models.json`.                            |

## `/lasso`

| Command         | Does                                                                                                                                    |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `/lasso`        | Opens the pane: the agents (add, edit, delete, with the gateway's ids offered as models), and the gateway's URL and whether it answers. |
| `/lasso status` | The agents, the gateway's URL and whether it answers, whether the skills note applies, and the config path, as text.                    |

## Developing

```sh
claude plugin validate next/mod    # the manifest, the hooks module, its types
claude plugin test next/mod        # hooks/*.test.ts
claude --plugin-dir "$PWD/next/mod"  # a session with the mod loaded from this folder
```

The mod has no dependencies and nothing to build. `hooks/register.tsx` holds the hooks and the pane; `hooks/config.ts` (the file), `hooks/route.ts` (the gateway) and `hooks/skillsnote.ts` (the skills note) are pure and tested directly. To try it without touching `~/.config/lasso/models.json`, point `LASSO_MODELS_CONFIG` at a scratch file.

## Limits

- The gateway refuses a Message Threads continuation with a 400. Claude Code answers by resending the turn whole, once per session; the mod does nothing about it.
