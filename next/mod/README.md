# lasso mod

A Claude Code mod (a plugin whose `hooks/hooks.json` names a function-hooks module). It replaces the `subagent-models` mod.

It does four things:

- **Model profiles with fallbacks.** A profile gives the session, its subagents and the small/fast model each an ordered chain of fallback models. A request always asks the model Claude Code was about to ask; when that fails in a way another model could survive, the same step is asked of the next model in the chain.
- **Agents on other models.** Each agent in the config is offered to the model as the subagent type `lasso:<name>`, on the model the config gives it. Requests for model ids that are not Claude's go to a gateway, which serves them from OpenAI- or Anthropic-compatible APIs.
- **Lasso's channel tools stay in front.** Every tool named `mcp__parley__*` is described to the model not deferred (`isDeferred: false`), because a deferred reply tool is not called.
- **Skills before the first reply, on gateway models.** A main-loop request to a model that is not Anthropic's carries one extra line of system prompt asking it to load the skills that cover a task before replying.

Anthropic does not support routing Claude Code to non-Claude models through a gateway. This mod does it anyway; expect rough edges on models that handle tool use or long prompts differently from Claude.

## Configuration: `~/.config/lasso/models.json`

The lasso server and this mod both read and write this file; [`models.schema.json`](models.schema.json) is its contract. The mod creates it with mode 600 when it is missing, and reads it again whenever it has changed, checked at session start and at the start of every turn. A file that stops parsing leaves the last good one in force and logs why.

```json
{
  "gateway": { "url": "https://llm-gateway.execution.associates" },
  "profiles": {
    "default": {
      "session": ["claude-fable-5-2", "claude-opus-5-5", "deepseek/deepseek-v4-flash"],
      "subagent": ["claude-sonnet-5-5", "deepseek/deepseek-v4-flash"],
      "fast": ["claude-haiku-5-5", "deepseek/deepseek-v4-flash"]
    }
  },
  "active": "default",
  "agents": [
    { "name": "deepseek", "model": "deepseek/deepseek-v4-flash", "description": "Bulk reading and summarizing." }
  ]
}
```

| Key | Meaning |
| --- | --- |
| `gateway.url` | The gateway's base URL: the hosted one (the default), or one you run. |
| `profiles.<name>` | A profile: three fallback chains, `session`, `subagent` and `fast`. Each is a list of model ids in the order to fall back through; a missing or empty chain means no fallback. A name is lowercase letters, digits and hyphens, and not `none`. |
| `active` | The profile a session follows when its environment names none. Empty, missing, or naming no profile: no fallbacks. |
| `agents[]` | `name` and `model` are required. `description` says when to delegate to it; `prompt` is its system prompt (the general-purpose agent's when left out); `effort` is `low`, `medium`, `high`, `xhigh` or `max`. |

A model id Claude Code knows (`claude-fable-5-2`, or an alias such as `haiku`) goes to Anthropic on the session's own login. An id of the form `<provider>/<model>` goes to the gateway when the file names it or the gateway reports its provider. An id that names a Claude model, `anthropic/…` included, never goes to the gateway.

The mod keeps every key it does not own when it writes the file, so the server may store more there. A bad entry is skipped with a logged warning and the rest of the file stands.

The file a missing one is created as has one profile, `default`, with three empty chains: no request falls back until someone fills it in.

## What a profile does

**Which profile a session follows.** The environment variable `LASSO_MODEL_PROFILE` when the session has it, else the file's `active`. `LASSO_MODEL_PROFILE=none` means no fallbacks at all for that session. A name the file does not define means none too, with one logged warning. The variable is read at session start and again each time the file is reloaded.

**Which model a request asks first.** Always the one Claude Code was about to ask: the session's from `--model`, `/model` or the default; a subagent's own; a `lasso:<name>` agent's configured `model`; the small/fast model. The mod never rewrites the first request.

**Where it falls back to.** The profile's chain for that kind of request: `session` for the main conversation, `subagent` for every subagent (`lasso:<name>` agents included), `fast` for a request for the small/fast model that is not a step of a turn (a title, a status summary). When the model that failed is in the chain, the fallbacks are the entries after it. When it is not, they are the whole chain from its start. With `session: [claude-fable-5-2, claude-opus-5-5, deepseek/deepseek-v4-flash]`, a session on `claude-opus-5-5` falls back to `deepseek/deepseek-v4-flash` only, and a session on `claude-haiku-5-5` falls back to all three in order.

**When it moves on.** The same step goes to the next model in its chain when the request gets no answer, times out (408), is rate-limited (429), is overloaded (529), fails with any 5xx, or the provider refuses to serve that model (403, 404). It never moves on for:

- a stop from the person;
- a request the API calls malformed or too long (400, 413, 422), which covers a context-length error and a content-policy refusal of the request;
- a failed login (401);
- a response the model itself ended as a refusal;
- a response that had already shown text or a tool call before it failed.

**Bounds.** Each model is asked at most once per step. The engine's own retries are turned off for a model that has another after it in the chain, and left alone for the last one.

**Scope.** A step that fell back keeps the rest of its turn on the model it reached. The next turn starts from the session's own model again.

**What you see.** One status-line note per move, naming the model now in use and why (`on claude-opus-5-5 (claude-fable-5-2 overloaded)`), cleared when the next turn starts.

## The skills note

A model that is not Anthropic's has been seen answering a channel message with its reply tool before loading the skill that governed the reply, and a sent reply cannot be corrected. So the system prompt of a request to a gateway model ends with one section, `lasso:skills-first`:

> Before you reply to anyone, send a message with any tool, or start a task, look at the skills available to you and load every one whose description covers what you are about to do, then follow it. When none covers it, go ahead without one. Do this before your first reply: a reply that has been sent cannot be taken back.

It asks for a skill only when its description covers the task, so a reply that needs none costs nothing. A request to a Claude model never carries it.

It is decided per request:

- A session whose own model is a gateway model has it in every system prompt (a `prompt.compose` section, session scope, last).
- A Claude session has it only on a turn that fell back to a gateway model. Claude Code composes a step's prompt once, for the model it meant to ask, so the request that is asked again of the gateway model gets the section added to its body; later steps of that turn get it at compose time. The next turn, back on Claude, does not have it.

`/lasso status` says whether the note is in this session's system prompt.

## The gateway

The gateway holds your providers' API keys and serves their models in the Anthropic Messages format. The mod never stores a provider key: the pane posts one to the gateway and keeps no copy. What the mod does keep, in its plugin store, is the gateway key a sign-in returns.

A request for a gateway model is sent to `<gateway.url>/v1/messages` with the gateway key and without the Claude login. When the gateway cannot be reached, or nobody is signed in, the request fails loudly and nothing is sent to Claude in its place; a chain with a later model then moves on to it.

When the gateway's own fallback chain for a model ends at a Claude model, the mod sends the original request to Anthropic on that model, but only if the gateway's config names it for that id.

A conversation that ran a step on a gateway model holds that model's thinking blocks. They are removed from every later request to Anthropic, which refuses a thinking signature it did not write.

### Signing in

`/lasso login` starts a device sign-in: open the link, approve the code, and the session picks it up. The same page creates an account. `/lasso logout` revokes this machine's key.

For a gateway you run yourself, give its key or its Cloudflare Access service token in the environment instead:

| Variable | Meaning |
| --- | --- |
| `LASSO_GATEWAY_KEY` | A gateway key, sent as a Bearer token. Also settable as the plugin option `gatewayKey`. |
| `LASSO_GATEWAY_ACCESS_ID`, `LASSO_GATEWAY_ACCESS_SECRET` | A Cloudflare Access service token for a gateway behind Access. |
| `LASSO_GATEWAY_URL` | Overrides `gateway.url` for this session. |
| `LASSO_MODELS_CONFIG` | Another path for `models.json`. |
| `LASSO_MODEL_PROFILE` | The profile this session follows, over the file's `active`; `none` for no fallbacks. |

## `/lasso`

| Command | Does |
| --- | --- |
| `/lasso` | Opens the pane: the file's active profile (and a picker to change it), the profile this session follows, the agents (add, edit, delete), and the gateway (sign in, providers and their models). |
| `/lasso status` | The gateway sign-in, which profile this session follows and why, its three chains, the fallback order for the session's current model, the agents, whether the skills note applies, and the config path, as text. |
| `/lasso profile <name>` | Writes `active` in the file. It says so when `LASSO_MODEL_PROFILE` is set, since this session then does not follow the file. |
| `/lasso login`, `/lasso logout` | The gateway sign-in. |

## Developing

```sh
claude plugin validate next/mod    # the manifest, the hooks module, its types
claude plugin test next/mod        # hooks/*.test.ts
claude --plugin-dir "$PWD/next/mod"  # a session with the mod loaded from this folder
```

The mod has no dependencies and nothing to build. `hooks/register.tsx` holds the hooks and the pane; `hooks/chain.ts` (the walk and which failures move on), `hooks/config.ts` (the file), `hooks/route.ts` (the gateway) and `hooks/skillsnote.ts` (the skills note) are pure and tested directly. To try it without touching `~/.config/lasso/models.json`, point `LASSO_MODELS_CONFIG` at a scratch file.

## Limits

- A fallback is decided from the HTTP status of the failed request. An engine request's error body streams to the engine, so a hook cannot read it.
- A 529 from a model with a fallback after it is still sent twice by Claude Code before the step moves on.
- The system prompt names the session's own model, also while a step runs on a fallback.
- Requests Claude Code makes outside a turn's steps (prompt suggestions, summaries) fall back only when they ask for the small/fast model, along the `fast` chain.
