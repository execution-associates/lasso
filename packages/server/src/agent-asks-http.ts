// Agent asks over HTTP and on `/mcp` (agent-asks.ts holds them).
//
// `/api/agent-asks/mine…` is the asking agent's side. The asker is the
// terminal the throne mod names in `X-Throne-Terminal` (its session's own
// `$HC_TERMINAL_ID`), with `X-Throne-Session` (and, outside herdr-core,
// `X-Throne-Title`), never a field the model fills. `/api/agent-asks/:id/wait`,
// `/api/agent-asks/wait` and `/api/agent-asks/:id/ack` are for
// `throne-ask-wait`: the pull beside throne's own push (ask-delivery.ts).
// `throne ask` (`throne-ask`, ask-cli.ts) is the same side as a command, for an agent or bot on a
// harness without Claude's mod: it names its terminal, posts a form, and
// throne reads which session that terminal runs.
// `/api/agent-asks/mine/open` is what the mod's `/asks` pane lists: the asker's
// open asks with their options, and its bot's when its terminal runs one.
// `/api/agent-asks/mine/viewed` tells the mod whether a page of throne shows its
// asks (its Asks tab), which `/api/agent-asks/viewed` reports.
// `/api/agent-asks`, `…/:id/answer|drop|reopen` and `…/answers` (a dialog of
// several questions, answered at once) are the person's (the UI).
// None of this is an action: the asker comes from the request, which an
// action never reads (actions.ts `notActions`).
import type { Terminal } from "@throne/protocol"
import {
  AgentAsks,
  AskError,
  lineOf,
  type Asker,
  type GroupAnswer,
  type NewAsk,
} from "./agent-asks.ts"
import type { AskViews } from "./ask-views.ts"
import type { Tool } from "./mcp.ts"
import { pageOf, titleOf } from "./push.ts"
import { headerOf } from "@throne/protocol"

export interface AgentAskDeps {
  readonly asks: AgentAsks
  readonly terminals: () => ReadonlyArray<Terminal>
  /** A new ask was filed: push it (unless quiet), through the Inbox's gate. */
  readonly filed?: (id: string) => void
  /**
   * The session a terminal runs now (Claude Code's or omp's). A wait by a
   * resumed agent's terminal finds the asks its session filed, and an asker
   * that names only its terminal (throne-ask) is given the session throne
   * reads there, so its answer is pushed.
   */
  readonly session?: (address: string) => Promise<string | undefined>
  /** Whether throne types settled asks into their askers' terminals (ask-delivery.ts). */
  readonly pushes?: () => boolean
  /**
   * The open asks of the bot a terminal runs, as chat holds them (a bot's ask
   * is chat's), and none for any other terminal: `/asks` in a bot's session.
   */
  readonly botAsks?: (address: string) => Promise<ReadonlyArray<unknown>>
  /** Which terminals' asks a page of throne has on screen (ask-views.ts). */
  readonly views?: AskViews
}

/** The shape of a terminal's address: `t7`, `machine/t7`. */
const terminalRule = /^([A-Za-z0-9._-]{1,64}\/)?t[0-9a-z]{1,32}$/

/**
 * How a new ask's answer reaches its asker: `push` when throne will type it
 * into the asker's terminal (a session in one of herdr-core's terminals that
 * filed it with ask_user), else `pull`.
 */
export const deliveryOf = (asker: Asker, hook: boolean, pushes: boolean): "push" | "pull" =>
  pushes && !hook && terminalRule.test(asker.address) && (asker.session ?? "") !== ""
    ? "push"
    : "pull"

const deliveryNote = {
  push: "throne types one line into your terminal once this is settled, as a message to you: `[throne inbox] <ask_id> answered <choice> <text>` (choice `-` for their own words), or `<ask_id> dismissed` / `expired`. No Monitor is needed; go on with other work. wait_command prints the same line, should you want to wait on it.",
  pull: "nothing is typed into this session: wait with wait_command (it prints one line once this is settled, then exits), or read it with get_ask.",
}

const json = (body: unknown, status = 200) => Response.json(body, { status })
const fail = (error: unknown) =>
  error instanceof AskError
    ? json({ error: error.message }, error.status)
    : json({ error: error instanceof Error ? error.message : "failed" }, 500)

/** The longest a wait holds a request: under the minute a client or proxy gives up at. */
const WAIT_MAX_S = 50

const seconds = (raw: string | null, fallback: number): number => {
  const n = Number(raw ?? fallback)
  return Number.isFinite(n) ? Math.min(Math.max(Math.trunc(n), 0), WAIT_MAX_S) : fallback
}

/** The asking agent, from the headers the mod sends; undefined without one. */
export function askerOf(request: Request, terminals: ReadonlyArray<Terminal>): Asker | undefined {
  const terminal = (headerOf(request.headers, "x-throne-terminal") ?? "").trim()
  const session = (headerOf(request.headers, "x-throne-session") ?? "").trim().slice(0, 100)
  const given = (headerOf(request.headers, "x-throne-title") ?? "").trim().slice(0, 200)
  if (terminalRule.test(terminal)) {
    const found = terminals.find((one) => one.address === terminal)
    return {
      address: terminal,
      title: found ? titleOf(found) : given || terminal,
      ...(session ? { session } : {}),
      ...(found ? { page: pageOf(found) } : {}),
    }
  }
  // A session outside herdr-core's terminals (the mod installed for every session).
  if (/^[A-Za-z0-9-]{8,100}$/.test(session)) {
    return { address: `session:${session}`, title: given || "A Claude Code session", session }
  }
  return undefined
}

/**
 * The asker with the session its terminal runs, when it named a terminal and
 * no session: throne reads it (transcript.ts), so the answer can follow it.
 */
export async function withSession(asker: Asker, deps: AgentAskDeps): Promise<Asker> {
  if ((asker.session ?? "") !== "" || !terminalRule.test(asker.address)) return asker
  const session = await deps.session?.(asker.address).catch(() => undefined)
  return session ? { ...asker, session } : asker
}

/**
 * An ask's fields from a form (`throne-ask`, a shell's curl, which has no JSON
 * to write): `option` repeats, the flags are 1 or 0.
 */
export function formAsk(text: string): Record<string, unknown> {
  const form = new URLSearchParams(text)
  const out: Record<string, unknown> = {}
  for (const name of ["question", "why", "dedupe_key", "task"]) {
    const value = form.get(name)
    if (value !== null) out[name] = value
  }
  // `option` is a label; `option_url` is `<label>=<link>`, an option that opens
  // a link. Together they keep the order they were given in.
  if (form.has("option") || form.has("option_url")) {
    out.options = [...form.entries()].flatMap(
      ([name, value]): Array<string | { label: string; url: string }> => {
        if (name === "option") return [value]
        if (name !== "option_url") return []
        const at = value.indexOf("=")
        if (at <= 0) throw new AskError("option_url is <label>=<link>")
        return [{ label: value.slice(0, at), url: value.slice(at + 1) }]
      },
    )
  }
  for (const name of ["allow_other", "blocking", "quiet"]) {
    const value = form.get(name)
    if (value === null) continue
    if (!["0", "1", "true", "false"].includes(value)) throw new AskError(`${name} is 1 or 0`)
    out[name] = value === "1" || value === "true"
  }
  const minutes = form.get("expires_in_minutes")
  if (minutes !== null) {
    if (minutes.trim() === "" || !Number.isFinite(Number(minutes))) {
      throw new AskError("expires_in_minutes is a number")
    }
    out.expires_in_minutes = Number(minutes)
  }
  return out
}

const body = async (request: Request): Promise<Record<string, unknown>> => {
  const text = await request.text()
  if (text.trim() === "") return {}
  if ((request.headers.get("content-type") ?? "").includes("application/x-www-form-urlencoded")) {
    return formAsk(text)
  }
  const parsed = JSON.parse(text) as unknown
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new AskError("expected a JSON object")
  }
  return parsed as Record<string, unknown>
}

const optionalString = (value: unknown, name: string): string | undefined => {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "string") throw new AskError(`${name} is text`)
  return value
}

/** A new ask's fields from a request's or a tool call's arguments, checked. */
export function newAskOf(raw: Record<string, unknown>): NewAsk {
  const question = optionalString(raw.question, "question") ?? ""
  const options = raw.options
  if (options !== undefined && options !== null && !Array.isArray(options)) {
    throw new AskError("options is a list of {id, label}")
  }
  const bool = (value: unknown, name: string): boolean | undefined => {
    if (value === undefined || value === null) return undefined
    if (typeof value !== "boolean") throw new AskError(`${name} is true or false`)
    return value
  }
  const minutes = raw.expires_in_minutes
  if (minutes !== undefined && minutes !== null && typeof minutes !== "number") {
    throw new AskError("expires_in_minutes is a number")
  }
  return {
    question,
    why: optionalString(raw.why, "why"),
    options: ((options as unknown[] | undefined) ?? []).map((one) => {
      if (typeof one === "string") return { label: one }
      if (typeof one !== "object" || one === null) throw new AskError("an option is {id, label}")
      const { id, label, url } = one as { id?: unknown; label?: unknown; url?: unknown }
      if (url !== undefined && url !== null && typeof url !== "string") {
        throw new AskError("an option's url is text")
      }
      return {
        ...(id === undefined || id === null ? {} : { id: String(id) }),
        label: String(label ?? ""),
        ...(typeof url === "string" && url !== "" ? { url } : {}),
      }
    }),
    allow_other: bool(raw.allow_other, "allow_other"),
    blocking: bool(raw.blocking, "blocking"),
    quiet: bool(raw.quiet, "quiet"),
    task: optionalString(raw.task, "task"),
    dedupe_key: optionalString(raw.dedupe_key, "dedupe_key"),
    expires_in_minutes: (minutes as number | undefined) ?? undefined,
    group: groupOf(raw.group),
  }
}

/** A dialog's place for one of its questions, as given: {key, index, size}. */
function groupOf(raw: unknown): NewAsk["group"] {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== "object" || Array.isArray(raw))
    throw new AskError("group is {key, index, size}")
  const { key, index, size } = raw as { key?: unknown; index?: unknown; size?: unknown }
  if (typeof key !== "string" || typeof index !== "number" || typeof size !== "number") {
    throw new AskError("group is {key, index, size}")
  }
  return { key, index, size }
}

/** A dialog's answers, as the UI sends them: [{ask, choice} | {ask, other}]. */
function groupAnswersOf(raw: unknown): GroupAnswer[] {
  if (!Array.isArray(raw)) throw new AskError("answers is a list of {ask, choice} or {ask, other}")
  return raw.map((one) => {
    if (typeof one !== "object" || one === null) throw new AskError("an answer is {ask, choice}")
    const { ask, choice, other } = one as { ask?: unknown; choice?: unknown; other?: unknown }
    if (typeof ask !== "string") throw new AskError("an answer names its ask")
    return {
      ask,
      choice: optionalString(choice, "choice"),
      other: optionalString(other, "other"),
    }
  })
}

/** The command that waits for one ask and prints its line. */
export const waitCommand = (id: string): string => `throne-ask-wait ${id}`

/** `/api/agent-asks…`, or undefined for any other path. */
export async function serveAgentAsks(
  request: Request,
  url: URL,
  deps: AgentAskDeps,
): Promise<Response | undefined> {
  const prefix = "/api/agent-asks"
  if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) return undefined
  const parts = url.pathname
    .slice(prefix.length)
    .split("/")
    .filter((part) => part !== "")
    .map((part) => decodeURIComponent(part))
  const { asks } = deps
  const method = request.method
  try {
    // ---- the person's (the UI)
    if (parts.length === 0 && method === "GET") {
      // `?state=closed`: what was settled in the last `days` (7), for Done.
      if (url.searchParams.get("state") === "closed") {
        const days = Number(url.searchParams.get("days") ?? 7)
        const limit = Number(url.searchParams.get("limit") ?? 100)
        if (!(days > 0 && days <= 90)) throw new AskError("days is from 1 to 90")
        if (!(limit >= 1)) throw new AskError("limit is 1 or more")
        return json({ asks: await asks.listClosed(days, limit) })
      }
      return json({ asks: await asks.listOpen() })
    }
    // A page says which terminal's asks its Asks tab shows now, or none.
    if (parts.length === 1 && parts[0] === "viewed" && method === "POST") {
      const b = await body(request)
      const viewer = typeof b.viewer === "string" ? b.viewer : ""
      const terminal = b.terminal === null ? null : String(b.terminal ?? "")
      if (terminal !== null && !terminalRule.test(terminal)) {
        throw new AskError("terminal is a terminal's address, or null")
      }
      try {
        deps.views?.mark(viewer, terminal)
      } catch (error) {
        throw new AskError(error instanceof Error ? error.message : "bad viewer")
      }
      return json({ ok: true })
    }
    // A dialog of several questions: every answer at once, or none.
    if (parts.length === 1 && parts[0] === "answers" && method === "POST") {
      const b = await body(request)
      return json({ asks: await asks.answerGroup(groupAnswersOf(b.answers)) })
    }
    if (parts.length === 2 && parts[0] !== "mine" && method === "POST") {
      const [id, verb] = parts as [string, string]
      if (verb === "answer") {
        const b = await body(request)
        return json({
          ask: await asks.answer(id, {
            choice: optionalString(b.choice, "choice"),
            other: optionalString(b.other, "other"),
          }),
        })
      }
      if (verb === "drop") return json({ ask: await asks.drop(id) })
      if (verb === "reopen") return json({ ask: await asks.reopen(id) })
      // throne-ask-wait printed this ask's line: it has reached its agent.
      if (verb === "ack") return json({ ask_id: id, delivered: await asks.delivered(id, "pull") })
    }

    // ---- the Monitor's: one line when it is settled, nothing (204) while it is open
    if (parts.length === 2 && parts[1] === "wait" && method === "GET") {
      const got = await asks.waitOne(
        parts[0] as string,
        seconds(url.searchParams.get("timeout"), WAIT_MAX_S) * 1000,
        request.signal,
        { acks: url.searchParams.get("ack") === "1" },
      )
      return got
        ? new Response(`${lineOf(got)}\n`, { headers: { "content-type": "text/plain" } })
        : new Response(null, { status: 204 })
    }
    if (parts.length === 1 && parts[0] === "wait" && method === "GET") {
      const terminal = url.searchParams.get("terminal") ?? ""
      if (terminal === "") throw new AskError("terminal is the asking agent's $HC_TERMINAL_ID")
      const wait = seconds(url.searchParams.get("timeout"), WAIT_MAX_S) * 1000
      // What is settled and not yet delivered: throne keeps the place, the caller acknowledges.
      if (url.searchParams.get("undelivered") === "1") {
        const session = terminalRule.test(terminal)
          ? await deps.session?.(terminal).catch(() => undefined)
          : undefined
        const got = await asks.waitUndelivered({ terminal, session }, wait, request.signal)
        const lines = [...got.map(lineOf), "# undelivered"]
        return new Response(`${lines.join("\n")}\n`, { headers: { "content-type": "text/plain" } })
      }
      const afterRaw = url.searchParams.get("after") ?? "0"
      const after = afterRaw === "now" ? await asks.cursorNow() : Number(afterRaw)
      if (!Number.isInteger(after) || after < 0) throw new AskError("after is a cursor or now")
      const got = await asks.waitMine(terminal, { after }, wait, request.signal)
      // The cursor is the last line, so a loop can carry it to its next call.
      const lines = [...got.asks.map(lineOf), `# cursor ${got.cursor}`]
      return new Response(`${lines.join("\n")}\n`, { headers: { "content-type": "text/plain" } })
    }

    // ---- the asking agent's
    if (parts[0] !== "mine") return json({ error: "not found" }, 404)
    const asker = askerOf(request, deps.terminals())
    if (!asker) {
      throw new AskError(
        "no asker: this is called by the throne mod, which sends its session's $HC_TERMINAL_ID",
      )
    }
    if (parts.length === 1 && method === "POST") {
      const b = await body(request)
      const fields = newAskOf(b)
      const hook = b.source === "hook"
      const filer = hook ? asker : await withSession(asker, deps)
      const made = await asks.create(filer, {
        ...fields,
        ...(hook ? { source: "hook" as const, terminal_only: b.terminal_only === true } : {}),
      })
      if (made.created) deps.filed?.(made.ask.id)
      const delivery = deliveryOf(filer, hook, deps.pushes?.() ?? false)
      return json(
        {
          ask_id: made.ask.id,
          state: made.status.state,
          ...(made.created
            ? {}
            : { note: "an ask with this dedupe_key is still open: this is it" }),
          // A hook waits on its own ask; an agent is told how its answer comes.
          ...(hook ? {} : { delivery, answer: deliveryNote[delivery] }),
          wait_command: waitCommand(made.ask.id),
          agent: made.ask.agent,
        },
        made.created ? 201 : 200,
      )
    }
    if (parts.length === 1 && method === "GET") {
      return json({
        asks: await asks.listMine(asker, {
          state: url.searchParams.get("state") ?? undefined,
        }),
      })
    }
    // What the person can answer from the asker's own session (the mod's `/asks`).
    if (parts.length === 2 && parts[1] === "open" && method === "GET") {
      return json({
        asks: [...(await asks.openOf(asker)), ...((await deps.botAsks?.(asker.address)) ?? [])],
        viewed: deps.views?.viewed(asker.address) ?? false,
      })
    }
    // Whether a page of throne shows the asker's asks: answers once that is not
    // `known` (0 or 1), or after `timeout` seconds (20).
    if (parts.length === 2 && parts[1] === "viewed" && method === "GET") {
      const known = url.searchParams.get("known") === "1"
      const wait = seconds(url.searchParams.get("timeout"), 20) * 1000
      const viewed = deps.views
        ? await deps.views.wait(asker.address, known, wait, request.signal)
        : false
      return json({ viewed })
    }
    if (
      parts.length === 3 &&
      parts[1] === "hooked" &&
      parts[2] === "withdraw" &&
      method === "POST"
    ) {
      const b = await body(request)
      const except = Array.isArray(b.except) ? b.except.map(String) : []
      return json({ withdrawn: await asks.withdrawHooked(asker, except) })
    }
    if (parts.length === 2 && method === "GET") {
      return json(await asks.statusOf(asker, parts[1] as string))
    }
    if (parts.length === 3 && parts[2] === "withdraw" && method === "POST") {
      return json(await asks.withdraw(asker, parts[1] as string))
    }
    return json({ error: "not found" }, 404)
  } catch (error) {
    if (error instanceof SyntaxError) return json({ error: "expected JSON" }, 400)
    return fail(error)
  }
}

// ---- the same, as tools on throne's /mcp (claude.ai and other MCP clients)

/** The Claude Code session a mod's hook asks for, on a machine whose throne is not on its loopback. */
const sessionSchema = {
  type: "object",
  description:
    "Set by throne's Claude Code mod, from its hooks: the Claude Code session that asks, by its id, and what the card calls it. Leave it out when you ask for yourself.",
  properties: { id: { type: "string" }, title: { type: "string" } },
  required: ["id"],
}

/**
 * Who a tool call asks as: the session the mod names (the asker a session
 * outside herdr-core's terminals has over HTTP too), else the MCP caller.
 */
export function mcpAsker(args: Record<string, unknown>, caller: Asker): Asker {
  const named = args.session
  if (named === undefined || named === null) return caller
  if (typeof named !== "object" || Array.isArray(named)) {
    throw new AskError("session is {id, title}")
  }
  const { id, title } = named as { id?: unknown; title?: unknown }
  const session = typeof id === "string" ? id.trim() : ""
  if (!/^[A-Za-z0-9-]{8,100}$/.test(session)) throw new AskError("session.id is a session id")
  const given = typeof title === "string" ? title.trim().slice(0, 200) : ""
  return { address: `session:${session}`, title: given || "A Claude Code session", session }
}

/** How long a new ask waits for throne to find the terminal running its session. */
const FIND_MS = 5000

/**
 * The asker of an agent's own ask, once it named only its session (the mod does,
 * through the connector): the terminal running that session, so the ask is in
 * that agent's Asks tab and its answer is typed there. A session in none of
 * throne's terminals stays the asker by itself.
 */
export async function withTerminal(asker: Asker, deps: AgentAskDeps): Promise<Asker> {
  const { session } = asker
  const read = deps.session
  if (!session || !read || asker.address !== `session:${session}`) return asker
  const looks = deps
    .terminals()
    .filter((one) => one.live)
    .map(async (one) => {
      if ((await read(one.address)) !== session) throw new Error("another session")
      return one
    })
  // One machine that does not answer must not hold the ask up.
  const found = await Promise.race([
    Promise.any(looks).catch(() => undefined),
    Bun.sleep(FIND_MS).then(() => undefined),
  ])
  return found
    ? { address: found.address, title: titleOf(found), session, page: pageOf(found) }
    : asker
}

const optionsSchema = {
  type: "array",
  maxItems: 9,
  description:
    "The likely answers, the one you would pick first. Each {id, label, url?}: id is what get_ask returns as choice. With url (sms:, tel:, mailto: or https:, at most 4096 characters), the option opens that link as it answers: a tap-to-send text, a call, a mail, a page (wa.me links are https).",
  items: {
    type: "object",
    properties: {
      id: { type: "string" },
      label: { type: "string" },
      url: {
        type: "string",
        description:
          "Optional link the option opens when pressed, e.g. sms:+15551234567&body=On%20my%20way. Answers the ask with this option too.",
      },
    },
    required: ["label"],
  },
}

export const askUserSchema = {
  type: "object",
  properties: {
    question: {
      type: "string",
      description: "One clear question, as the person reads it in the Inbox.",
    },
    why: {
      type: "string",
      description:
        "Optional context: why it needs them, what each option means, links (markdown or bare URLs).",
    },
    options: optionsSchema,
    allow_other: {
      type: "boolean",
      description: "Whether they may answer in their own words (default true).",
    },
    blocking: {
      type: "boolean",
      description:
        "True when you cannot go on without the answer: the card says so and sorts first.",
    },
    task: { type: "string", description: "Plan task id waiting on this answer." },
    dedupe_key: {
      type: "string",
      description: "While an ask of yours with this key is open, asking again returns that ask.",
    },
    expires_in_minutes: {
      type: "number",
      description: "Optional: the ask expires unanswered after this long.",
    },
    quiet: { type: "boolean", description: "File it without a push notification to their phone." },
    session: sessionSchema,
    dialog: {
      type: "string",
      enum: ["question", "permission"],
      description:
        "Set by throne's Claude Code mod when the ask mirrors a dialog the session shows: a question (answered here or there, whichever is first) or a permission prompt (shown here, answered in that session's terminal). Leave it out otherwise.",
    },
    group: {
      type: "object",
      description:
        "Set by throne's Claude Code mod for one question of a dialog of several: the Inbox shows the dialog as one card and sends every answer at once. Leave it out otherwise.",
      properties: {
        key: { type: "string" },
        index: { type: "integer", minimum: 0 },
        size: { type: "integer", minimum: 1, maximum: 9 },
      },
      required: ["key", "index", "size"],
      additionalProperties: false,
    },
  },
  required: ["question"],
  additionalProperties: false,
}

/**
 * ask_user and the rest on /mcp, where the asker is the MCP caller (no terminal
 * of its own), or the session the throne mod names when its hooks ask through
 * the person's throne connector from a machine with no throne of its own.
 */
export function agentAskTools(deps: AgentAskDeps, caller: () => Asker): ReadonlyArray<Tool> {
  const text = (out: unknown) => JSON.stringify(out, null, 2)
  return [
    {
      name: "ask_user",
      description:
        "Ask the person through the Inbox (phone notification unless quiet). Returns ask_id and delivery. Only a call throne can tie to a session in one of its terminals gets `push` into that terminal: a local one with a terminal header, or one throne's Claude Code mod makes for its session. If you have an `ask_user` tool of your own beside this one, use that. whoami does not bind calls. In omp use the local throne-ask command for push. For `pull`, use get_ask with wait_seconds; do not file again. Withdraw with withdraw_ask when no longer needed.",
      inputSchema: askUserSchema,
      run: async (args) => {
        const dialog = args.dialog
        if (dialog !== undefined && dialog !== "question" && dialog !== "permission") {
          throw new AskError("dialog is question or permission")
        }
        const named = mcpAsker(args, caller())
        const made = await deps.asks.create(
          dialog === undefined ? await withSession(await withTerminal(named, deps), deps) : named,
          {
            ...newAskOf(args),
            ...(dialog === undefined
              ? {}
              : { source: "hook" as const, terminal_only: dialog === "permission" }),
          },
        )
        if (made.created) deps.filed?.(made.ask.id)
        const result = { ask_id: made.ask.id, state: made.status.state }
        if (dialog !== undefined) return text(result)
        const delivery = deliveryOf(
          { ...made.ask.agent, session: await deps.asks.sessionOf(made.ask.id) },
          false,
          deps.pushes?.() ?? false,
        )
        return text({
          ...result,
          delivery,
          ...(delivery === "push"
            ? { answer: deliveryNote.push, wait_command: waitCommand(made.ask.id) }
            : {
                answer:
                  "Nothing is typed into this session. Use get_ask with wait_seconds to read the answer.",
              }),
        })
      },
    },
    {
      name: "get_ask",
      description:
        "One of your asks: state (open, answered, dismissed, expired, withdrawn), choice (the option's id), text (its label, or the person's own words) and answered_at. wait_seconds (at most 50) waits that long for it to be settled.",
      inputSchema: {
        type: "object",
        properties: {
          ask_id: { type: "string" },
          wait_seconds: { type: "number" },
          session: sessionSchema,
        },
        required: ["ask_id"],
        additionalProperties: false,
      },
      run: async (args) => {
        const id = String(args.ask_id ?? "")
        const asker = mcpAsker(args, caller())
        const wait = seconds(String(args.wait_seconds ?? 0), 0)
        if (wait > 0) await deps.asks.waitOne(id, wait * 1000)
        return text(await deps.asks.statusOf(asker, id))
      },
    },
    {
      name: "withdraw_ask",
      description: "Take back one of your asks: it leaves the Inbox.",
      inputSchema: {
        type: "object",
        properties: { ask_id: { type: "string" }, session: sessionSchema },
        required: ["ask_id"],
        additionalProperties: false,
      },
      run: async (args) =>
        text(await deps.asks.withdraw(mcpAsker(args, caller()), String(args.ask_id ?? ""))),
    },
    {
      name: "list_my_asks",
      description:
        "Only the asks you filed, newest first; state keeps those in it. Everything waiting on the person, every agent's and bot's ask, is inbox.",
      inputSchema: {
        type: "object",
        properties: {
          state: { type: "string" },
          session: sessionSchema,
        },
        additionalProperties: false,
      },
      run: async (args) =>
        text({
          asks: await deps.asks.listMine(mcpAsker(args, caller()), {
            state: args.state === undefined ? undefined : String(args.state),
          }),
        }),
    },
  ]
}

/**
 * The person's side of agents' asks on `/mcp`, which is the admin's alone:
 * what the Inbox shows beside chat's asks (chat_ask_list), and the UI's
 * answer, drop and reopen. ask_user's tools only reach the caller's own asks.
 */
export function inboxAskTools(deps: Pick<AgentAskDeps, "asks">): ReadonlyArray<Tool> {
  const text = (out: unknown) => JSON.stringify(out, null, 2)
  const idOnly = {
    type: "object",
    properties: { ask_id: { type: "string" } },
    required: ["ask_id"],
    additionalProperties: false,
  }
  return [
    {
      name: "agent_ask_list",
      description:
        "Agents' asks alone (ask_user from any agent or session), without bots': inbox lists the whole Inbox, both together. open (the default, oldest first, with dismissals still inside their undo) or closed (settled in the last days, newest first).",
      inputSchema: {
        type: "object",
        properties: {
          state: { type: "string", enum: ["open", "closed"] },
          days: { type: "number", description: "For closed: how far back, 1 to 90 (7)." },
          limit: { type: "number", description: "For closed: at most this many (100)." },
        },
        additionalProperties: false,
      },
      run: async (args) => {
        const state = args.state ?? "open"
        if (state !== "open" && state !== "closed") throw new AskError("state is open or closed")
        if (state === "open") return text({ asks: await deps.asks.listOpen() })
        const days = Number(args.days ?? 7)
        const limit = Number(args.limit ?? 100)
        if (!(days > 0 && days <= 90)) throw new AskError("days is from 1 to 90")
        if (!(limit >= 1)) throw new AskError("limit is 1 or more")
        return text({ asks: await deps.asks.listClosed(days, limit) })
      },
    },
    {
      name: "agent_ask_answer",
      description:
        "Answer any agent's ask for the person, as the Inbox does: choice (an option's id) or other (their own words), exactly one. The agent hears of it. A permission prompt's ask is answered in its terminal (answer_permission).",
      inputSchema: {
        type: "object",
        properties: {
          ask_id: { type: "string" },
          choice: { type: "string" },
          other: { type: "string" },
        },
        required: ["ask_id"],
        additionalProperties: false,
      },
      run: async (args) =>
        text({
          ask: await deps.asks.answer(String(args.ask_id ?? ""), {
            choice: optionalString(args.choice, "choice"),
            other: optionalString(args.other, "other"),
          }),
        }),
    },
    {
      name: "agent_ask_drop",
      description:
        "Dismiss any agent's ask without answering, as the Inbox does; agent_ask_reopen undoes it until reopen_until.",
      inputSchema: idOnly,
      run: async (args) => text({ ask: await deps.asks.drop(String(args.ask_id ?? "")) }),
    },
    {
      name: "agent_ask_reopen",
      description: "Undo agent_ask_drop while its undo window is open.",
      inputSchema: idOnly,
      run: async (args) => text({ ask: await deps.asks.reopen(String(args.ask_id ?? "")) }),
    },
  ]
}
