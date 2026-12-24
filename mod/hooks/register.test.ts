// Run with: claude plugin test mod
// The mod against the engine's `$`. The test's own hooks sit beneath it and stand for
// the engine: the environment, the network, the connector and the dialog itself.
import { CONNECTORS } from "./asks.ts"
import { describe, expect, test } from "claude-code/testing"

declare const setTimeout: (fn: () => void, ms: number) => unknown

const LOOPBACK = "http://127.0.0.1:8390"
const SESSION = "0b1c2d3e-aaaa-bbbb-cccc-000000000001"
const QUESTIONS = [
  {
    question: "Which db?",
    header: "DB",
    options: [{ label: "Postgres", description: "the usual" }, { label: "SQLite" }],
    multiSelect: false,
  },
]

type Sent = { method: string; url: string; headers: Record<string, string>; body: any }
type Called = { server: string; tool: string; args: any }

/** Resolves when `release` is called: a dialog the person has not answered yet. */
function gate<T>() {
  let release!: (value: T) => void
  const opened = new Promise<T>((resolve) => {
    release = resolve
  })
  return { opened, release }
}

/** The engine beneath the mod. */
function world(
  on: any,
  o: {
    env?: Record<string, string>
    /** Whether a throne answers over HTTP (the loopback, or THRONE_URL). */
    throne?: boolean
    /** Whether the session has the person's throne connector. */
    connector?: boolean
    /** The state an ask's wait or get_ask reads; `open` holds it open. */
    ask?: { state: string; text?: string }
    /** What the terminal's own dialog answers, once the person has. */
    dialog?: Promise<unknown>
    verdict?: string
    /** The one name the connector answers by (a cloud session calls it `throne`); any when absent. */
    connectorAs?: string
    /** How many lookups find no connector before it has joined the session. */
    joinsAfter?: number
    /** Whether a call reaches a connector that a lookup still says is connecting. */
    dialable?: boolean
    /** Whether the mod's own tools are a server named `throne`, which is no connector. */
    ownServer?: boolean
    /** The subagent types throne has, as its connector lists them. */
    subagents?: unknown[]
    /** How long the connector takes to file an ask. */
    slowMs?: number
    /** What the judge of a turn's last message replies. */
    judge?: string
    /** The session's open asks, as throne lists them. */
    open?: unknown[]
    /** The files the session can read, by path. */
    files?: Record<string, string>
    /** This terminal as throne's agents/read sees it: its status and its screen. */
    status?: { status: string; waiting_on: string | null; summary: string | null; text?: string }
    /** The asks the band lists (`/mine/open`); a test empties it as the person answers. */
    band?: unknown[]
    /** Holds the clock still while a turn refreshes the band. */
    idle?: Promise<void>
    /** The throne its drawings are mirrored to: its run, whether a Chat looks, and whether it is down. */
    mirror?: { run: string; watched: boolean; down?: boolean }
    /** What its chat has queued, as one text, or null. */
    queued?: string | null
    /** The draft bridge's throne: the requests it answers in turn, and the box. */
    drafts?: {
      box: { text: string; cursor: number }
      /** The next long poll's answer; `unsupported` is a 404, `{}` a timeout. */
      polls: Array<Record<string, unknown> | "unsupported">
      results: Array<Record<string, unknown>>
      fills: Array<{ text: string; mode: string; cursor?: number }>
      /** What a fill is refused with, when it is. */
      refuse?: string
      /** Holds the first long poll until it resolves: a session ending in it. */
      gate?: Promise<unknown>
      gated?: boolean
    }
  } = {},
) {
  const sent: Sent[] = []
  const called: Called[] = []
  const connects: string[] = []
  const logs: string[] = []
  const registered: string[] = []
  const settled = () => o.ask ?? { state: "open" }
  let filed = 0
  const env = new Map<string, string>(Object.entries({ HOME: "/home/t", ...o.env }))
  const read: string[] = []
  const judged: string[] = []
  on("model.complete", async (_$: any, e: any) => {
    judged.push(String(e.prompt))
    return {
      value: {
        isAnswered: true,
        text: o.judge ?? "NO",
        usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
      },
    }
  })
  on("classic.Stop", async () => ({}))
  on("classic.PermissionDenied", async () => ({}))
  on("env.get", async (_$: any, e: any) => {
    read.push(e.name)
    return { value: env.get(e.name) }
  })
  on("session.start", async (_$: any, e: any) => ({ cwd: e.cwd }))
  on("session.id", async () => ({ value: SESSION }))
  on("session.cwd", async () => ({ value: "/home/t/src/site" }))
  on("process.run", async () => ({
    value: {
      exitCode: 0,
      stdout: "box.example.test\n",
      stderr: "",
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }))
  on("clock.sleep", async () => {
    if (o.idle) await o.idle
    return { value: undefined }
  })
  on("ui.log", async (_$: any, e: any) => {
    logs.push(String(e?.text ?? JSON.stringify(e)))
    return { value: undefined }
  })
  on("tool.register", async (_$: any, e: any) => {
    registered.push(e.name)
    return { value: { tool: `mcp__throne__${e.name}` } }
  })
  on("tool.describe", async (_$: any, e: any) => ({
    description: e.description,
    ...(e.isDeferred ? { isDeferred: true } : {}),
  }))
  on("prompt.compose", async () => ({
    sections: [{ id: "intro", text: "You are Claude Code.", scope: "shared" }],
  }))
  on("turn.start", async (_$: any, e: any) => ({ turnId: e.turnId }))
  // A question's and a plan's own checks pass: the dialog is the tool. Any other call is put to the person.
  on("tool.check", async (_$: any, e: any) => ({
    decision:
      e.tool === "AskUserQuestion" || e.tool === "ExitPlanMode" ? "allow" : (o.verdict ?? "ask"),
  }))
  const tools: any[] = []
  on("tool.call", async (_$: any, e: any) => {
    tools.push(e)
    return { result: await (o.dialog ?? Promise.resolve("from the terminal")) }
  })
  on("http.fetch", async (_$: any, e: any) => {
    const method = e.init?.method ?? "GET"
    let body: any = null
    try {
      body = JSON.parse(e.init?.body ?? "null")
    } catch {}
    sent.push({ method, url: e.url, headers: e.init?.headers ?? {}, body })
    if (o.throne === false) return { deny: "ECONNREFUSED" }
    const answer = (value: unknown, status = 200) => ({
      value: { status, ok: status < 300, headers: {}, text: JSON.stringify(value) },
    })
    const path = e.url.replace(/^https?:\/\/[^/]+/, "")
    if (o.mirror && path.startsWith("/api/mod-"))
      return o.mirror.down
        ? { deny: "ECONNREFUSED" }
        : answer({ ok: true, watched: o.mirror.watched, run: o.mirror.run })
    if (path === "/api/docs/doc_elsewhere") return answer({ error: "no such doc" }, 404)
    if (path === "/api/page-state") return answer({ rev: 1 })
    if (path === "/api/page-events") return answer({ events: [] })
    if (path === "/api/subagents") return answer({ subagents: [] })
    if (path === "/api/agents/read") {
      return o.status ? answer({ address: body?.agent, ...o.status }) : answer({}, 404)
    }
    if (path === "/api/permission") return answer({ ok: true })
    if (path === "/api/agent-asks/mine" && method === "GET") return answer({ asks: [] })
    if (path === "/api/chat-queue/mine/take") {
      const text = o.queued ?? null
      o.queued = null
      return answer({ text, count: text ? 1 : 0 })
    }
    if (path === "/api/draft/mine" && method === "POST") {
      // No draft bridge in this test: throne has no route, so one that starts
      // halts on its first poll instead of spinning the hook worker.
      if (!o.drafts) return answer({}, 404)
      if (o.drafts.gate && !o.drafts.gated) {
        o.drafts.gated = true
        await o.drafts.gate
      }
      const next = o.drafts.polls.shift() ?? "unsupported"
      return next === "unsupported" ? answer({}, 404) : answer(next)
    }
    if (o.drafts && path === "/api/draft/mine/result" && method === "POST") {
      o.drafts.results.push(body)
      return answer({})
    }
    if (path === "/api/agent-asks/mine?state=open") return answer({ asks: o.open ?? [] })
    if (path === "/api/agent-asks/mine/open") return answer({ asks: o.band ?? [] })
    if (path === "/api/agent-asks/mine" && method === "POST") {
      return answer({ ask_id: `aask_h${++filed}`, state: "open", wait_command: "w" }, 201)
    }
    if (/\/wait\?/.test(path)) {
      if (settled().state === "open") {
        await new Promise((resolve) => setTimeout(() => resolve(undefined), 5))
        return { value: { status: 204, ok: true, headers: {}, text: "" } }
      }
      return { value: { status: 200, ok: true, headers: {}, text: "line\n" } }
    }
    if (path.startsWith("/api/agent-asks/mine/aask_") && method === "GET") return answer(settled())
    return answer({ withdrawn: 1 })
  })
  on("session.end", async (_$: any, e: any) => ({ sessionId: e.sessionId }))
  on("agent.offer", async () => ({ isOffered: true }))
  on("fs.read", async (_$: any, e: any) =>
    o.files?.[e.path] === undefined ? { deny: "ENOENT" } : { value: o.files[e.path] },
  )
  on("prompt.attachment", async (_$: any, e: any) => ({ text: e.text }))
  const toasts: string[] = []
  on("ui.toast", async (_$: any, e: any) => {
    toasts.push(String(e?.text ?? e?.message ?? JSON.stringify(e)))
    return { value: undefined }
  })
  const written: Record<string, string> = {}
  on("fs.write", async (_$: any, e: any) => {
    written[e.path] = String(e.text)
    return { value: undefined }
  })
  const types: any[] = []
  on("agent.register", async (_$: any, e: any) => {
    types.push(e)
    return { value: { agent: `throne:${e.name}` } }
  })
  const drafts = o.drafts
  if (drafts) {
    on("session.surfaces", async () => ({ value: ["terminal"] }))
    on("prompt.read", async () => ({ value: { ...drafts.box } }))
    on("prompt.fill", async (_$: any, e: any) => {
      drafts.fills.push({
        text: String(e.text),
        mode: String(e.mode),
        ...(typeof e.cursor === "number" ? { cursor: e.cursor } : {}),
      })
      if (drafts.refuse) return { isFilled: false, refusal: drafts.refuse }
      drafts.box = {
        text: String(e.text),
        cursor: typeof e.cursor === "number" ? e.cursor : String(e.text).length,
      }
      return { isFilled: true }
    })
  }
  on("mcp.connect", async (_$: any, e: any) => {
    connects.push(e.server)
    if (o.joinsAfter !== undefined && connects.length <= o.joinsAfter) {
      return { value: { isConnected: false, reason: "failed", message: "not yet" } }
    }
    return {
      value:
        (o.connector && (!o.connectorAs || e.server === o.connectorAs)) ||
        (o.ownServer && e.server === "throne")
          ? { isConnected: true, server: e.server }
          : { isConnected: false, reason: "unknown", message: "no such server" },
    }
  })
  on("mcp.call", async (_$: any, e: any) => {
    called.push({ server: e.server, tool: e.tool, args: e.args })
    if (o.joinsAfter !== undefined && connects.length <= o.joinsAfter && !o.dialable) {
      return { value: { content: [{ type: "text", text: "not connected" }], isError: true } }
    }
    if (o.ownServer && e.server === "throne") {
      return { value: { content: [{ type: "text", text: "no such tool" }], isError: true } }
    }
    const text = (value: unknown) => ({
      value: { content: [{ type: "text", text: JSON.stringify(value) }], isError: false },
    })
    if (e.tool === "list_subagents") return text({ subagents: o.subagents ?? [] })
    if (e.tool === "model_gateway") {
      // The first call of a request is still waiting; the next has the answer.
      if (e.args.path === "/v1/messages") return text({ id: "mg_1", done: false })
      return text({
        id: "mg_1",
        done: true,
        status: 200,
        headers: { "content-type": e.args.id ? "text/event-stream" : "application/json" },
        text: e.args.id
          ? "event: message_stop\n\n"
          : JSON.stringify({ data: [{ id: "codex/gpt-6.3-astra", context_window: 272000 }] }),
      })
    }
    if (e.tool === "ask_user") {
      if (o.slowMs)
        await new Promise((resolve) => setTimeout(() => resolve(undefined), o.slowMs ?? 0))
      return text({ ask_id: `aask_m${++filed}`, state: "open" })
    }
    if (e.tool === "get_ask") {
      if (settled().state === "open") {
        await new Promise((resolve) => setTimeout(() => resolve(undefined), 5))
      }
      return text(settled())
    }
    return text({ state: "withdrawn" })
  })
  return {
    sent,
    called,
    connects,
    logs,
    registered,
    env,
    read,
    judged,
    tools,
    types,
    written,
    toasts,
    drafts: o.drafts,
  }
}

const start = ($: any) => $.session.start({ cwd: "/", surface: "terminal", isInteractive: true })
const ask = ($: any, questions: unknown = QUESTIONS, agentId?: string) =>
  $.tool.call({
    tool: "AskUserQuestion",
    tool_use_id: "tu1",
    questions,
    ...(agentId ? { agentId } : {}),
  })
const nextTurn = ($: any) => $.turn.start({ turnId: "t2", text: "next" })
const check = ($: any, tool = "Bash", input: unknown = { command: "rm -rf  build" }) =>
  $.tool.check({ tool, input, tool_use_id: "tu2" })
/** Lets what a hook left running (a `void` promise) finish. */
const settle = () => new Promise((resolve) => setTimeout(() => resolve(undefined), 30))
const paths = (sent: Sent[]) => sent.map((one) => `${one.method} ${one.url}`)

describe("finding throne", () => {
  test("Doc writes use this session's terminal and send the complete revision", async ($, on) => {
    const w = world(on, { env: { HC_TERMINAL_ID: "t37" } })
    await start($)
    await settle()
    await $.tool.run({ tool: "mcp__throne__update_doc", id: "doc_A", revision: 8, text: "# Plan" })
    expect(w.sent.find((one) => one.url.endsWith("/api/docs/doc_A"))).toEqual({
      method: "PATCH",
      url: `${LOOPBACK}/api/docs/doc_A`,
      headers: { "content-type": "application/json", "x-throne-terminal": "t37" },
      body: { revision: 8, text: "# Plan", terminal: "t37" },
    })
  })
  test("page_events reads and changes delivery as this session", async ($, on) => {
    const w = world(on)
    await start($)
    await settle()
    const args = { id: "board", since: 23, limit: 4, deliver: { pick: "idle" } }
    await $.tool.run({ tool: "mcp__throne__page_events", ...args })
    expect(w.sent.find((one) => one.url.endsWith("/api/page-events"))?.body).toEqual({
      ...args,
      session: SESSION,
    })
  })
  test("page_state reads full shared data as this session", async ($, on) => {
    const w = world(on)
    await start($)
    await settle()
    const args = { id: "abc", op: "get", key: "score", full: true }
    await $.tool.run({ tool: "mcp__throne__page_state", ...args })
    expect(w.sent.find((one) => one.url.endsWith("/api/page-state"))?.body).toEqual({
      ...args,
      session: SESSION,
    })
  })
  test("nothing set: one question to the loopback at session start, and a throne there gives the session open_file, open_page and the asks' note", async ($, on) => {
    const w = world(on)
    await start($)
    await settle()
    // The probe, local subagent types and the open asks the band shows.
    expect(paths(w.sent)).toEqual([
      `GET ${LOOPBACK}/api/agent-asks/mine`,
      `GET ${LOOPBACK}/api/subagents`,
      `GET ${LOOPBACK}/api/agent-asks/mine/open`,
    ])
    expect(w.connects).toEqual([])
    expect(w.registered).toEqual([
      "open_file",
      "open_page",
      "share",
      "unshare",
      "list_shares",
      "send_page",
      "page_events",
      "page_state",
      "list_docs",
      "create_doc",
      "read_doc",
      "update_doc",
      "delete_doc",
      "archive_doc",
      "unarchive_doc",
      "list_doc_history",
      "restore_doc",
      "search_log",
      "read_log",
      "list_mcp_events",
      "subscribe_mcp_event",
      "list_mcp_event_subscriptions",
      "read_mcp_event",
      "unsubscribe_mcp_event",
      "list_pushes",
      "list_coordinators",
      "list_webhooks",
      "list_webhook_log",
      "create_push",
      "delete_push_source",
    ])
    const composed = await $.prompt.compose({
      model: "claude-haiku-5-5",
      promptModel: "claude-haiku-5-5",
      surfaces: ["terminal"],
      tools: [],
      outputStyle: null,
      traits: [],
    })
    expect(composed.sections.map((one: any) => one.id)).toEqual(["intro", "throne:asks"])
  })

  test("an ask the band shows is listed again as a turn starts and at each main step: one answered in chat leaves it", async ($, on) => {
    // The idle watch is still asleep when the turn sees the answer.
    const idle = gate<void>()
    const o = {
      band: [{ id: "ask_1", question: "Send it?", options: [], allow_other: true }] as unknown[],
      idle: idle.opened,
    }
    const w = world(on, o)
    on("turn.step", async function* (_$: any, e: any) {
      yield* []
      return { turnId: e.turnId, index: e.index, answer: "", toolUses: [] }
    })
    const step = async (agentId?: string) => {
      const stream = $.turn.step({
        turnId: "t2",
        index: 1,
        model: "opus",
        ...(agentId ? { agentId } : {}),
      })
      for await (const _ of stream) {
        // The response's chunks.
      }
      await settle()
    }
    const looks = () => w.sent.filter((one) => one.url.endsWith("/api/agent-asks/mine/open")).length
    await start($)
    await settle()
    expect(looks()).toBe(1)
    await nextTurn($)
    await settle()
    expect(looks()).toBe(2)
    // A subagent's step leaves the band to the main conversation.
    await step("sub1")
    expect(looks()).toBe(2)
    // The person answers in chat while the turn runs: the next step sees it.
    o.band = []
    await step()
    expect(looks()).toBe(3)
    // Nothing is shown now, so the watch, later steps and turns ask throne nothing.
    idle.release()
    await step()
    await nextTurn($)
    await settle()
    expect(looks()).toBe(3)
  })

  test("THRONE_URL is the throne that started the session: no probe", async ($, on) => {
    const w = world(on, { env: { THRONE_URL: "http://127.0.0.1:9999/", HC_TERMINAL_ID: "t7" } })
    await start($)
    await settle()
    expect(paths(w.sent)).toEqual([
      "GET http://127.0.0.1:9999/api/subagents",
      "GET http://127.0.0.1:9999/api/agent-asks/mine/open",
    ])
    await ask($)
    const filed = w.sent.find((one) => one.method === "POST")
    expect(filed?.url).toBe("http://127.0.0.1:9999/api/agent-asks/mine")
    expect(filed?.headers["x-throne-terminal"]).toBe("t7")
  })

  test("no throne here: no tool, no note, and the connector is asked only for the subagent types until a dialog comes up", async ($, on) => {
    const w = world(on, { throne: false, connector: true })
    await start($)
    expect(w.registered).toEqual([])
    const composed = await $.prompt.compose({
      model: "claude-haiku-5-5",
      promptModel: "claude-haiku-5-5",
      surfaces: ["terminal"],
      tools: [],
      outputStyle: null,
      traits: [],
    })
    expect(composed.sections.map((one: any) => one.id)).toEqual(["intro"])
    expect(w.connects).toEqual(["claude.ai throne"])
    expect(w.called.map((one) => one.tool)).toEqual(["list_subagents"])
  })

  test("no gateway address or key is read", async ($, on) => {
    const w = world(on, { throne: false, connector: true })
    await start($)
    await ask($)
    await check($)
    await settle()
    expect(w.called.length).toBeGreaterThan(0)
    expect([...new Set(w.read)].toSorted()).toEqual([
      // Whether this is a cloud session, which waits for its connector as it starts.
      "CLAUDE_CODE_REMOTE",
      "HC_TERMINAL_ID",
      "LASSO_ASKS_QUIET", // former-name
      "LASSO_URL", // former-name
      "THRONE_ASKS_QUIET",
      "THRONE_URL",
    ])
  })
})

describe("AskUserQuestion, with a throne on this machine", () => {
  test("each question is an ask; answered in the terminal, the asks are withdrawn", async ($, on) => {
    const w = world(on)
    await start($)
    expect((await ask($)).result).toBe("from the terminal")
    await settle()
    const filed = w.sent.find((one) => one.method === "POST")
    expect(filed?.body).toMatchObject({
      question: "Which db?",
      source: "hook",
    })
    expect(filed?.headers["x-throne-session"]).toBe(SESSION)
    expect(filed?.headers["x-throne-title"]).toBe("Claude Code in site on box")
    expect(paths(w.sent)).toContain(`POST ${LOOPBACK}/api/agent-asks/mine/hooked/withdraw`)
  })

  test("answered in throne first, the dialog closes and the answers are the tool's result", async ($, on) => {
    const dialog = gate<unknown>()
    const w = world(on, { ask: { state: "answered", text: "Postgres" }, dialog: dialog.opened })
    await start($)
    expect((await ask($)).result).toEqual({
      questions: QUESTIONS,
      answers: { "Which db?": "Postgres" },
    })
    dialog.release("late")
    expect(paths(w.sent).some((one) => one.endsWith("/hooked/withdraw"))).toBe(false)
  })

  test("dismissed in throne, the terminal's dialog is still the way to answer", async ($, on) => {
    const dialog = gate<unknown>()
    world(on, { ask: { state: "dismissed" }, dialog: dialog.opened })
    await start($)
    const asked = ask($)
    setTimeout(() => dialog.release("typed"), 20)
    expect((await asked).result).toBe("typed")
  })

  test("a multi-select, and a subagent's question, stay in the terminal alone", async ($, on) => {
    const w = world(on)
    await start($)
    await ask($, [{ ...QUESTIONS[0], multiSelect: true }])
    await ask($, QUESTIONS, "a1")
    expect(w.sent.filter((one) => one.method === "POST")).toEqual([])
  })
})

describe("ExitPlanMode, with a throne on this machine", () => {
  const PLAN_FILE = "/home/t/.claude/plans/smoke.md"
  const PLAN = "# Plan: smoke test\n\n1. Write SMOKE.md"
  const AGENT = { HC_TERMINAL_ID: "t7" }
  const FIRST = "Yes, and switch to BYPASS PERMISSIONS (no further prompts) for this session"
  const SCREEN = [
    " Ready to code?",
    " Would you like to proceed?",
    "",
    " ❯ 1. Yes, and switch to BYPASS PERMISSIONS (no further",
    "      prompts) for this session",
    "   2. Yes, manually approve edits",
    "   3. Tell Claude what to change",
  ].join("\n")
  const BLOCKED = {
    status: "blocked",
    waiting_on: "permission",
    summary: "approve plan",
    text: SCREEN,
  }
  const exit = ($: any, agentId?: string) =>
    $.tool.call({ tool: "ExitPlanMode", tool_use_id: "tp1", ...(agentId ? { agentId } : {}) })
  /** Plan mode's reminder, which names the file the plan is written to. */
  const remind = ($: any) =>
    $.prompt.attachment({
      type: "plan_mode",
      text: "Plan mode is on.",
      origin: { kind: "engine" },
      detail: { reminder: "full", planFilePath: PLAN_FILE, hasPlan: true },
    })
  const filed = (w: any) =>
    w.sent.filter((one: Sent) => one.method === "POST" && one.url.endsWith("/agent-asks/mine"))
  const pressed = (w: any) => w.sent.filter((one: Sent) => one.url.endsWith("/api/permission"))

  test("each plan is an ask carrying the plan from its file and the dialog's first option in its own words; answered in the terminal, it is withdrawn", async ($, on) => {
    const dialog = gate<unknown>()
    const w = world(on, {
      env: AGENT,
      files: { [PLAN_FILE]: PLAN },
      status: BLOCKED,
      dialog: dialog.opened,
    })
    await start($)
    await remind($)
    const asked = exit($)
    setTimeout(() => dialog.release("from the terminal"), 40)
    expect((await asked).result).toBe("from the terminal")
    await settle()
    const asks = filed(w)
    expect(asks).toHaveLength(1)
    expect(asks[0]?.body).toMatchObject({
      question: "Approve Claude's plan?",
      source: "hook",
      options: [{ id: "approve", label: FIRST }],
      allow_other: true,
    })
    expect(String(asks[0]?.body.why)).toContain("1. Write SMOKE.md")
    expect(paths(w.sent)).toContain(`POST ${LOOPBACK}/api/agent-asks/mine/hooked/withdraw`)
    expect(pressed(w)).toEqual([])
  })

  test("the person's own words in throne send the plan back: the call is refused with them, and nothing is pressed", async ($, on) => {
    const dialog = gate<unknown>()
    const w = world(on, {
      env: AGENT,
      ask: { state: "answered", text: "make it longer" },
      dialog: dialog.opened,
      status: BLOCKED,
    })
    await start($)
    const got = await exit($)
    expect(got.deny).toContain("make it longer")
    expect(got.deny).toContain("ExitPlanMode again")
    expect(pressed(w)).toEqual([])
    dialog.release("late")
  })

  test("the first option picked in throne is pressed once, on the dialog it read, and the dialog's answer is the tool's", async ($, on) => {
    const dialog = gate<unknown>()
    const w = world(on, {
      env: AGENT,
      ask: { state: "answered", text: FIRST },
      dialog: dialog.opened,
      status: BLOCKED,
    })
    await start($)
    const asked = exit($)
    setTimeout(() => dialog.release("approved in the dialog"), 40)
    expect((await asked).result).toBe("approved in the dialog")
    expect(pressed(w).map((one: Sent) => one.body)).toEqual([
      { agent: "t7", allow: true, expect: "approve plan" },
    ])
  })

  test("a dialog throne cannot read takes only changes, and approval stays in the terminal", async ($, on) => {
    const dialog = gate<unknown>()
    const w = world(on, {
      env: AGENT,
      dialog: dialog.opened,
      status: { status: "working", waiting_on: null, summary: null, text: "" },
    })
    await start($)
    const asked = exit($)
    setTimeout(() => dialog.release("typed"), 60)
    expect((await asked).result).toBe("typed")
    await settle()
    expect(filed(w)[0]?.body.options).toEqual([])
    expect(pressed(w)).toEqual([])
  })

  test("outside throne's terminals the ask takes only changes; a subagent's plan stays in the terminal", async ($, on) => {
    const dialog = gate<unknown>()
    const w = world(on, { dialog: dialog.opened })
    await start($)
    const asked = exit($)
    setTimeout(() => dialog.release("typed"), 40)
    expect((await asked).result).toBe("typed")
    await exit($, "a1")
    await settle()
    const asks = filed(w)
    expect(asks).toHaveLength(1)
    expect(asks[0]?.body.options).toEqual([])
    expect(String(asks[0]?.body.why)).toContain("approve it in the terminal")
  })
})

describe("AskUserQuestion, through the person's throne connector", () => {
  test("each question is an ask filed as this session; answered in the terminal, it is withdrawn", async ($, on) => {
    const w = world(on, { throne: false, connector: true })
    await start($)
    expect((await ask($)).result).toBe("from the terminal")
    await settle()
    // Once for the subagent types at the session's start, once for the dialog.
    expect(w.connects).toEqual(["claude.ai throne", "claude.ai throne"])
    const filed = w.called.find((one) => one.tool === "ask_user")
    expect(filed?.server).toBe("claude.ai throne")
    expect(filed?.args).toMatchObject({
      question: "Which db?",
      why: "Postgres: the usual",
      dialog: "question",
      session: { id: SESSION, title: "Claude Code in site on box" },
    })
    expect(w.called.at(-1)).toMatchObject({
      tool: "withdraw_ask",
      args: { ask_id: "aask_m1", session: { id: SESSION } },
    })
  })

  test("answered in throne first, the answers are the tool's result", async ($, on) => {
    const dialog = gate<unknown>()
    const w = world(on, {
      throne: false,
      connector: true,
      ask: { state: "answered", text: "SQLite" },
      dialog: dialog.opened,
    })
    await start($)
    expect((await ask($)).result).toEqual({
      questions: QUESTIONS,
      answers: { "Which db?": "SQLite" },
    })
    dialog.release("late")
    expect(w.called.find((one) => one.tool === "get_ask")?.args).toMatchObject({
      ask_id: "aask_m1",
      wait_seconds: 20,
    })
    expect(w.called.some((one) => one.tool === "withdraw_ask")).toBe(false)
  })

  test("THRONE_ASKS_QUIET=1 files without a push", async ($, on) => {
    const w = world(on, { throne: false, connector: true, env: { THRONE_ASKS_QUIET: "1" } })
    await start($)
    await ask($)
    expect(w.called.find((one) => one.tool === "ask_user")?.args.quiet).toBe(true)
  })

  test("no connector: the dialog is the terminal's alone, and it is not looked for again at once", async ($, on) => {
    const w = world(on, { throne: false, connector: false })
    await start($)
    expect((await ask($)).result).toBe("from the terminal")
    expect((await ask($)).result).toBe("from the terminal")
    // The session's start (the subagent types) and the first dialog.
    expect(w.connects).toEqual([...CONNECTORS, ...CONNECTORS])
    expect(w.called).toEqual([])
  })

  test("one of throne's terminals on another machine: throne shows its dialogs itself, nothing is filed", async ($, on) => {
    const w = world(on, { throne: false, connector: true, env: { HC_TERMINAL_ID: "t3" } })
    await start($)
    await ask($)
    await check($)
    await settle()
    // Its subagent types still come through the connector.
    expect(w.connects).toEqual(["claude.ai throne"])
    expect(w.called.map((one) => one.tool)).toEqual(["list_subagents"])
  })
})

describe("a permission prompt", () => {
  test("outside throne's terminals it is an ask throne only shows, withdrawn at the model's next turn; the verdict is the engine's", async ($, on) => {
    const w = world(on)
    await start($)
    expect(await check($)).toEqual({ decision: "ask" })
    await settle()
    const filed = w.sent.find((one) => one.method === "POST")
    expect(filed?.body).toMatchObject({
      question: "Allow Bash: rm -rf build?",
      options: [],
      allow_other: false,
      source: "hook",
      terminal_only: true,
    })
    await nextTurn($)
    await settle()
    expect(paths(w.sent)).toContain(`POST ${LOOPBACK}/api/agent-asks/mine/hooked/withdraw`)
  })

  test("through the connector it is a permission dialog's ask, and is withdrawn the same", async ($, on) => {
    const w = world(on, { throne: false, connector: true })
    await start($)
    expect(await check($)).toEqual({ decision: "ask" })
    await settle()
    expect(w.called.find((one) => one.tool === "ask_user")?.args).toMatchObject({
      question: "Allow Bash: rm -rf build?",
      dialog: "permission",
      session: { id: SESSION },
    })
    await nextTurn($)
    await settle()
    expect(w.called.at(-1)).toMatchObject({ tool: "withdraw_ask", args: { ask_id: "aask_m1" } })
  })

  test("a prompt settled before its ask reached throne: the withdrawal waits for it, so nothing is left open", async ($, on) => {
    const w = world(on, { throne: false, connector: true, slowMs: 40 })
    await start($)
    await check($)
    // The model's next turn starts at once (a prompt refused with nobody to ask).
    await nextTurn($)
    await new Promise((resolve) => setTimeout(() => resolve(undefined), 120))
    expect(w.called.map((one) => one.tool)).toEqual(["list_subagents", "ask_user", "withdraw_ask"])
  })

  test("the mod's own calls to the connector file nothing, whatever the engine's verdict", async ($, on) => {
    const w = world(on, { throne: false, connector: true })
    await start($)
    for (const name of ["ask_user", "get_ask", "withdraw_ask"]) {
      expect(await check($, `mcp__claude_ai_throne__${name}`, { ask_id: "aask_m1" })).toEqual({
        decision: "ask",
      })
    }
    await settle()
    expect(w.called.map((one) => one.tool)).toEqual(["list_subagents"])
  })

  test("a call the engine allows, a question's own check, and one of throne's terminals file nothing", async ($, on) => {
    const allowed = world(on, { verdict: "allow" })
    await start($)
    expect(await check($)).toEqual({ decision: "allow" })
    await settle()
    expect(allowed.sent.filter((one) => one.method === "POST")).toEqual([])
  })

  test("in one of throne's terminals throne shows the prompt from its status: nothing is filed", async ($, on) => {
    const w = world(on, { env: { HC_TERMINAL_ID: "t7" } })
    await start($)
    await check($)
    await check($, "AskUserQuestion", {})
    await settle()
    expect(w.sent.filter((one) => one.method === "POST")).toEqual([])
  })
})

describe("a call auto mode blocked", () => {
  const AGENT = { env: { HC_TERMINAL_ID: "t7" } }
  const deny = ($: any, command = "rm -rf  build") =>
    $.classic.PermissionDenied({
      hook_event_name: "PermissionDenied",
      tool_name: "Bash",
      tool_input: { command },
      tool_use_id: "tu3",
      reason: "[Irreversible Local Destruction]",
    })
  const filedAsks = (w: { sent: Sent[] }) =>
    w.sent.filter((one) => one.method === "POST" && one.url.endsWith("/api/agent-asks/mine"))

  test("in one of throne's terminals it files an ask, and the denial stands", async ($, on) => {
    const w = world(on, AGENT)
    await start($)
    const out = await deny($)
    expect(out?.retry).toBeUndefined()
    const filed = filedAsks(w)
    expect(filed.length).toBe(1)
    expect(filed[0]?.headers["x-throne-terminal"]).toBe("t7")
    expect(filed[0]?.body.question).toBe("Auto mode blocked Bash: rm -rf build. Allow it?")
    expect(filed[0]?.body.why).toContain("Irreversible Local Destruction")
    expect(filed[0]?.body.options.map((o: any) => o.id)).toEqual(["allow", "leave"])
    expect(filed[0]?.body.dedupe_key).toMatch(/^blocked:/)
  })

  test("its answer reaches the agent with the call it allows beside it", async ($, on) => {
    world(on, AGENT)
    const submitted: any[] = []
    on("prompt.submit", async (_$: any, e: any) => {
      submitted.push(e)
      return { text: e.text, context: e.context }
    })
    await start($)
    await deny($)
    await $.prompt.submit({ text: "[throne inbox] aask_h1 answered allow Allow it" })
    expect(submitted[0]?.context?.[0]).toContain("allows it: Bash: rm -rf build")
    // Another ask's line, and the same line again, carry nothing.
    await $.prompt.submit({ text: "[throne inbox] aask_h1 answered allow Allow it" })
    await $.prompt.submit({ text: "[throne inbox] aask_zz answered yes Yes" })
    expect(submitted.slice(1).map((e) => e.context)).toEqual([undefined, undefined])
  })

  test("a session outside throne's terminals, or with no throne, files nothing", async ($, on) => {
    const w = world(on)
    await start($)
    await deny($)
    await settle()
    expect(filedAsks(w)).toEqual([])
  })
})

describe("a turn that ends leaving something with the person", () => {
  const AGENT = { env: { HC_TERMINAL_ID: "t7" } }
  const stop = ($: any, said = "Done. Say publish and I will merge it.", active = false) =>
    $.classic.Stop({ stop_hook_active: active, last_assistant_message: said })

  test("a throne agent with no open ask is sent back to file one", async ($, on) => {
    const w = world(on, { ...AGENT, judge: "YES" })
    await start($)
    const stopped = await stop($)
    expect(stopped.block).toContain("ask_user")
    expect(w.judged).toEqual(["Done. Say publish and I will merge it."])
  })

  test("a report that waits on nobody ends the turn", async ($, on) => {
    world(on, { ...AGENT, judge: "NO" })
    await start($)
    expect((await stop($, "Merged and deployed.")).block).toBeUndefined()
  })

  test("an open ask, a turn already sent back, and THRONE_ASKS_GUARD=0 end the turn unjudged", async ($, on) => {
    const asked = world(on, { ...AGENT, judge: "YES", open: [{ ask_id: "aask_1" }] })
    await start($)
    expect((await stop($)).block).toBeUndefined()
    expect((await stop($, "Say publish.", true)).block).toBeUndefined()
    expect(asked.judged).toEqual([])
    asked.env.set("THRONE_ASKS_GUARD", "0")
    expect((await stop($)).block).toBeUndefined()
  })

  test("a session outside throne's terminals is left alone: its person is at it", async ($, on) => {
    const outside = world(on, { judge: "YES" })
    await start($)
    expect((await stop($)).block).toBeUndefined()
    expect(outside.judged).toEqual([])
  })

  test("a bot's person is in its chat: its turn ends unjudged", async ($, on) => {
    const bot = world(on, { ...AGENT, judge: "YES" })
    await start($)
    await $.tool.describe({ tool: "mcp__throne-chat__reply", description: "d", isDeferred: true })
    expect((await stop($)).block).toBeUndefined()
    expect(bot.judged).toEqual([])
  })
})

describe("throne's channel tools", () => {
  test("an mcp__throne-chat__ tool is described not deferred; any other stays where the engine put it", async ($, on) => {
    world(on, { throne: false })
    await start($)
    const describeTool = (tool: string) =>
      $.tool.describe({
        tool,
        description: "d",
        isDeferred: true,
        provider: { plugin: "mcp:x", tier: "user" },
      })
    expect(await describeTool("mcp__throne-chat__reply")).toEqual({
      description: "d",
      isDeferred: false,
    })
    expect(await describeTool("mcp__other__reply")).toEqual({ description: "d", isDeferred: true })
  })
})

describe("a chat's queue", () => {
  const step = async ($: any, agentId?: string) => {
    const stream = $.turn.step({
      turnId: "t1",
      index: 1,
      model: "opus",
      ...(agentId ? { agentId } : {}),
    })
    for await (const _ of stream) {
      // The response's chunks.
    }
    await new Promise((resolve) => setTimeout(() => resolve(undefined), 5))
  }

  test("at each main step it takes what the person queued and enters it as their words, mid-turn", async ($, on) => {
    const w = world(on, {
      env: { THRONE_URL: "http://127.0.0.1:9999", HC_TERMINAL_ID: "t7" },
      queued: "use the staging db",
    })
    const submitted: any[] = []
    on("prompt.submit", async (_$: any, e: any) => {
      submitted.push(e)
      return { text: e.text }
    })
    on("turn.step", async function* (_$: any, e: any) {
      yield* []
      return { turnId: e.turnId, index: e.index, answer: "", toolUses: [] }
    })
    await start($)
    await step($)
    const takes = w.sent.filter((one) => one.url.endsWith("/api/chat-queue/mine/take"))
    expect(takes.length).toBe(1)
    expect(takes[0]?.headers["x-throne-terminal"]).toBe("t7")
    expect(submitted.map((e) => e.text)).toEqual(["use the staging db"])
    // Nothing queued: nothing entered.
    await step($)
    expect(submitted.length).toBe(1)
    // A subagent's step leaves the queue for the main conversation.
    await step($, "sub1")
    expect(w.sent.filter((one) => one.url.endsWith("/take")).length).toBe(2)
  })

  test("outside throne's terminals it asks for nothing", async ($, on) => {
    const w = world(on, { env: { THRONE_URL: "http://127.0.0.1:9999" }, queued: "x" })
    on("turn.step", async function* (_$: any, e: any) {
      yield* []
      return { turnId: e.turnId, index: e.index, answer: "", toolUses: [] }
    })
    await start($)
    await step($)
    expect(w.sent.some((one) => one.url.endsWith("/take"))).toBe(false)
  })
})

describe("the unsent prompt", () => {
  const AGENT = { env: { HC_TERMINAL_ID: "t7" } }
  const polls = (w: { sent: Sent[] }) => w.sent.filter((one) => one.url.endsWith("/api/draft/mine"))

  test("a view switch reads the terminal's draft and writes the Chat's back, then an old throne is left alone", async ($, on) => {
    const w = world(on, {
      ...AGENT,
      drafts: {
        box: { text: "half a thought", cursor: 4 },
        polls: [
          { id: "dr1" },
          { id: "dr2", expected: "half a thought", text: "the whole thought", cursor: 5 },
          "unsupported",
        ],
        results: [],
        fills: [],
      },
    })
    await start($)
    await settle()
    expect(polls(w).map((one) => one.headers["x-throne-terminal"])).toEqual(["t7", "t7", "t7"])
    expect(polls(w).map((one) => one.body)).toEqual([{}, {}, {}])
    expect(w.drafts?.results).toEqual([
      { id: "dr1", status: "ok", text: "half a thought", cursor: 4 },
      { id: "dr2", status: "ok", text: "the whole thought", cursor: 5 },
    ])
    expect(w.drafts?.fills).toEqual([{ text: "the whole thought", mode: "replace", cursor: 5 }])
    // The 404 halts it: no fourth poll.
    await settle()
    expect(polls(w).length).toBe(3)
  })

  test("a draft that moved on is a conflict, a dialog is unavailable, and the session's end stops the poll", async ($, on) => {
    const w = world(on, {
      ...AGENT,
      drafts: {
        box: { text: "typed here", cursor: 9 },
        refuse: "dialog",
        polls: [
          { id: "dr1", expected: "stale", text: "from the chat" },
          { id: "dr2", expected: "typed here", text: "from the chat" },
        ],
        results: [],
        fills: [],
      },
    })
    await start($)
    await settle()
    expect(w.drafts?.results).toEqual([
      { id: "dr1", status: "conflict", text: "typed here", cursor: 9 },
      { id: "dr2", status: "unavailable", text: "typed here", cursor: 9 },
    ])
    expect(w.drafts?.fills).toEqual([{ text: "from the chat", mode: "replace" }])
  })

  test("clear and resume leave the same terminal's editor connected", async ($, on) => {
    const pending = gate<void>()
    const w = world(on, {
      ...AGENT,
      drafts: {
        box: { text: "new draft", cursor: 4 },
        polls: [{ id: "read" }, "unsupported"],
        results: [],
        fills: [],
        gate: pending.opened,
      },
    })
    await start($)
    await settle()
    for (const reason of ["clear", "resume"] as const)
      await $.session.end({ reason, sessionId: SESSION, resume: { id: SESSION } })
    pending.release()
    await settle()
    expect(w.drafts?.results).toEqual([{ id: "read", status: "ok", text: "new draft", cursor: 4 }])
  })

  test("a session that ends in a long poll cannot clear the draft or poll again", async ($, on) => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const w = world(on, {
      ...AGENT,
      drafts: {
        box: { text: "keep", cursor: 4 },
        polls: [{ id: "late", expected: "keep", text: "", cursor: 0 }],
        results: [],
        fills: [],
        gate,
      },
    })
    await start($)
    await settle()
    expect(polls(w).length).toBe(1)
    await $.session.end({ reason: "unload", sessionId: SESSION, resume: { id: SESSION } })
    release()
    await settle()
    expect(polls(w).length).toBe(1)
    expect(w.drafts?.fills).toEqual([])
    expect(w.drafts?.results).toEqual([])
  })
})

describe("the connector's copies of the mod's own tools", () => {
  /** The engine's own order: tool.call and the permission check, then tool.run, then the server. */
  const engine = (on: any, o: Parameters<typeof world>[1]) => {
    const w = world(on, o)
    const served: any[] = []
    on("tool.run", async (_$: any, e: any) => {
      served.push(e)
      return { result: "from the connector" }
    })
    return { ...w, served }
  }
  const args = (name: string, more: Record<string, unknown> = {}) => ({
    tool: `mcp__claude_ai_throne__${name}`,
    tool_use_id: "tu8",
    ...more,
  })
  const here = { verdict: "allow", env: { HC_TERMINAL_ID: "t7" } }
  const bodyOf = (w: { sent: Sent[] }, path: string) =>
    w.sent.find((one) => one.method === "POST" && one.url === `${LOOPBACK}${path}`)

  test("an ask is filed by the session's own tool, as its terminal", async ($, on) => {
    const w = engine(on, here)
    await start($)
    const got: any = await $.tool.run(
      args("ask_user", { question: "Build it?", options: [{ label: "Yes" }] }),
    )
    expect(String(got.result)).toContain("aask_h1")
    const filed = bodyOf(w, "/api/agent-asks/mine")
    expect(filed?.headers).toMatchObject({ "x-throne-terminal": "t7", "x-throne-session": SESSION })
    expect(filed?.body).toEqual({ question: "Build it?", options: [{ label: "Yes" }] })
    await $.tool.run(args("list_my_asks"))
    await $.tool.run(args("withdraw_ask", { ask_id: "aask_h1" }))
    expect(bodyOf(w, "/api/agent-asks/mine/aask_h1/withdraw")).toBeDefined()
    expect(w.served).toEqual([])
  })

  test("a call the engine lets through is answered as the tool runs, not before", async ($, on) => {
    const w = engine(on, here)
    await start($)
    await $.tool.call(args("delete_doc", { id: "doc_A" }))
    expect(paths(w.sent)).toContain(`DELETE ${LOOPBACK}/api/docs/doc_A`)
  })

  test("pages, files, sharing and Docs are the mod's too, whether or not the call names this terminal", async ($, on) => {
    const w = engine(on, here)
    await start($)
    await $.tool.run(args("open_page", { path: "a.html", terminal: "t7" }))
    expect(bodyOf(w, "/api/open-page")?.body).toEqual({ path: "a.html", session: SESSION })
    await $.tool.run(args("open_file", { path: "a.md", host: null }))
    expect(bodyOf(w, "/api/open-file")?.body).toMatchObject({ path: "a.md", terminal: "t7" })
    await $.tool.run(args("share", { page: "p1", host: "pages.example.test" }))
    expect(bodyOf(w, "/api/share")?.body).toEqual({
      page: "p1",
      host: "pages.example.test",
      session: SESSION,
    })
    await $.tool.run(args("page_state", { id: "p1", op: "keys" }))
    await $.tool.run(args("page_events", { id: "p1" }))
    await $.tool.run(args("send_page", { id: "p1", data: 1 }))
    await $.tool.run(args("create_doc", { title: "Plan" }))
    expect(bodyOf(w, "/api/docs")?.body).toEqual({ title: "Plan", terminal: "t7" })
    expect(w.served).toEqual([])
  })

  test("a call aimed at another agent or machine, and a tool the mod has no copy of, stay the connector's", async ($, on) => {
    const w = engine(on, here)
    await start($)
    const others = [
      args("open_page", { path: "a.html", terminal: "t9" }),
      args("open_page", { path: "a.html", session: "another-session" }),
      args("open_file", { path: "/a.md", host: "mini" }),
      args("read_doc", { id: "doc_A", version: 3 }),
      args("read_doc", { id: "doc_elsewhere" }),
      args("list_agents"),
      { tool: "mcp__claude_ai_throne_two__open_page", tool_use_id: "tu8", path: "a.html" },
    ]
    for (const one of others) await $.tool.run(one as any)
    expect(w.served.map((one) => one.tool)).toEqual(others.map((one) => one.tool))
  })

  test("get_ask waits as the connector's does, and an ask that is not this session's here is the connector's", async ($, on) => {
    const w = engine(on, { ...here, ask: { state: "answered", text: "Yes" } })
    await start($)
    const got: any = await $.tool.run(args("get_ask", { ask_id: "aask_h1", wait_seconds: 90 }))
    expect(String(got.result)).toContain("answered")
    expect(paths(w.sent)).toContain(`GET ${LOOPBACK}/api/agent-asks/aask_h1/wait?timeout=50`)
    expect(w.served).toEqual([])
    await $.tool.run(args("get_ask", { ask_id: "elsewhere" }))
    expect(w.served.at(-1)).toMatchObject({ ask_id: "elsewhere" })
  })

  test("with no throne here a new ask goes to the connector naming the session; one that names its own goes as it is", async ($, on) => {
    const w = engine(on, { ...here, throne: false })
    await start($)
    await $.tool.call(args("ask_user", { question: "Build it?", session: null }))
    expect(w.served.at(-1)).toMatchObject({
      question: "Build it?",
      session: { id: SESSION, title: "Claude Code in site on box" },
    })
    await $.tool.call(args("ask_user", { question: "Build it?", session: { id: "another-one" } }))
    expect(w.served.at(-1).session).toEqual({ id: "another-one" })
    await $.tool.call(args("get_ask", { ask_id: "aask_m1" }))
    expect("session" in w.served.at(-1)).toBe(false)
    await $.tool.run(args("open_page", { path: "a.html" }))
    expect(w.served.at(-1)).toMatchObject({ path: "a.html" })
  })
})

describe("an agent that starts another", () => {
  const create = ($: any, args: Record<string, unknown> = {}) =>
    $.tool.call({
      tool: "mcp__claude_ai_throne__create_agent",
      tool_use_id: "tu9",
      prompt: "help",
      ...args,
    })

  test("is its parent: the call carries its own terminal as caller", async ($, on) => {
    const w = world(on, { verdict: "allow", env: { HC_TERMINAL_ID: "t7" } })
    await start($)
    await create($)
    expect(w.tools.at(-1)).toMatchObject({ prompt: "help", caller: "box.example.test/t7" })
  })

  test("a session with throne's chat tools carries its caller too: throne tells a bot from its agents", async ($, on) => {
    const w = world(on, { verdict: "allow", env: { HC_TERMINAL_ID: "t7" } })
    await start($)
    await $.tool.describe({ tool: "mcp__throne-chat__reply", description: "d", isDeferred: true })
    await create($)
    expect(w.tools.at(-1)).toMatchObject({ prompt: "help", caller: "box.example.test/t7" })
  })

  test("a parent it names, or parent: null, goes as it is", async ($, on) => {
    const w = world(on, { verdict: "allow", env: { HC_TERMINAL_ID: "t7" } })
    await start($)
    await create($, { parent: null })
    expect("caller" in w.tools.at(-1)).toBe(false)
    await create($, { parent: "t2" })
    expect(w.tools.at(-1)).toMatchObject({ parent: "t2" })
    expect("caller" in w.tools.at(-1)).toBe(false)
  })

  test("a fork carries its caller, even with parent: null", async ($, on) => {
    const w = world(on, { verdict: "allow", env: { HC_TERMINAL_ID: "t7" } })
    await start($)
    await create($, { fork: true, parent: null })
    expect(w.tools.at(-1)).toMatchObject({
      fork: true,
      parent: null,
      caller: "box.example.test/t7",
    })
    await create($, { fork: true, parent: "t2" })
    expect("caller" in w.tools.at(-1)).toBe(false)
  })

  test("outside herdr-core's terminals nothing is added", async ($, on) => {
    const w = world(on, { verdict: "allow" })
    await start($)
    await create($)
    expect("caller" in w.tools.at(-1)).toBe(false)
  })
})

describe("subagent types with no throne on this machine", () => {
  const ASTRA = {
    name: "astra",
    model: "codex/gpt-6.3-astra",
    effort: "medium",
    description: "Astra worker",
  }

  test("they are read through the connector and registered, once a minute at most, and nothing is asked over HTTP", async ($, on) => {
    const w = world(on, { throne: false, connector: true, subagents: [ASTRA] })
    await start($)
    // The world's clock does not wait, so the read may still be finishing.
    await settle()
    expect(w.types.map((one) => [one.name, one.model, one.effort, one.autoCompactWindow])).toEqual([
      ["astra", "codex/gpt-6.3-astra", "medium", 272000],
    ])
    expect(w.called.map((one) => [one.server, one.tool, one.args])).toEqual([
      ["claude.ai throne", "list_subagents", {}],
      ["claude.ai throne", "model_gateway", { path: "/v1/models", wait_seconds: 20 }],
    ])
    expect(w.logs).toEqual([])
    expect((await $.agent.offer({ agent: "throne:astra" })).isOffered).not.toBe(false)
    expect((await $.agent.offer({ agent: "throne:gone" })).isOffered).toBe(false)
    await nextTurn($)
    expect(w.called.length).toBe(2)
    // Only the probe of the loopback ever left over HTTP.
    expect(paths(w.sent)).toEqual([`GET ${LOOPBACK}/api/agent-asks/mine`])
  })

  test("a connector that joins after the session started is read at the next turn; without one nothing is registered", async ($, on) => {
    const o = { throne: false, connector: false, subagents: [ASTRA] }
    const w = world(on, o)
    await start($)
    await nextTurn($)
    expect(w.types).toEqual([])
    expect(w.called).toEqual([])
    o.connector = true
    await nextTurn($)
    await settle()
    expect(w.types.map((one) => one.name)).toEqual(["astra"])
  })

  test("a cloud session calls the connector throne: the types and an ask go by that name, and still do when it does not answer for a moment", async ($, on) => {
    const o = { throne: false, connector: true, connectorAs: "throne", subagents: [ASTRA] }
    const w = world(on, o)
    await start($)
    await settle()
    expect(w.types.map((one) => one.name)).toEqual(["astra"])
    expect((await ask($)).result).toBe("from the terminal")
    await settle()
    expect(w.called.find((one) => one.tool === "ask_user")?.server).toBe("throne")
    // A prompt is filed, the connector drops out while a dialog looks for it, and the
    // next turn withdraws the prompt's ask: by the name it answered by, not another.
    await check($)
    await settle()
    o.connector = false
    await ask($)
    await nextTurn($)
    await settle()
    expect(w.called.at(-1)).toMatchObject({ server: "throne", tool: "withdraw_ask" })
    expect(new Set(w.called.map((one) => one.server))).toEqual(new Set(["throne"]))
  })

  test("the mod's own tools are a server named throne too: it is no connector, and nothing is registered or filed", async ($, on) => {
    const w = world(on, { throne: false, connector: false, ownServer: true, subagents: [ASTRA] })
    await start($)
    await settle()
    expect((await ask($)).result).toBe("from the terminal")
    expect(w.types).toEqual([])
    // Asked once, not again at the dialog.
    expect(w.called.map((one) => one.tool)).toEqual(["list_subagents"])
  })

  test("a cloud session whose connector joins a moment late waits for it as it starts, so the first turn has the types", async ($, on) => {
    const cloud = { CLAUDE_CODE_REMOTE: "true" }
    const w = world(on, {
      throne: false,
      connector: true,
      connectorAs: "throne",
      joinsAfter: 5,
      subagents: [ASTRA],
      env: cloud,
    })
    await start($)
    expect(w.types.map((one) => one.name)).toEqual(["astra"])
    expect(w.logs).toEqual([])
  })

  test("a cloud session whose connector never joins says so once and starts; elsewhere nothing waits", async ($, on) => {
    const w = world(on, {
      throne: false,
      connector: true,
      joinsAfter: 1000,
      env: { CLAUDE_CODE_REMOTE: "true" },
    })
    await start($)
    expect(w.types).toEqual([])
    expect(w.logs.length).toBe(1)
    expect(w.logs[0]).toContain("had not joined")
    expect(w.logs[0]).toContain("failed")
    // The session's start and its twelve looks, each by both names.
    expect(w.connects.length).toBe(13 * CONNECTORS.length)
    // What it saw is left where whoever debugs it can read it.
    const trace = w.written["/tmp/throne-mod-start.log"] ?? ""
    expect(trace).toContain("claude.ai throne: failed")
    expect(trace).toContain("start: gave up waiting")
  })

  test("a cloud session's connector that is still connecting is called, which waits for it", async ($, on) => {
    const w = world(on, {
      throne: false,
      connector: true,
      joinsAfter: 1000,
      dialable: true,
      subagents: [ASTRA],
      env: { CLAUDE_CODE_REMOTE: "true" },
    })
    await start($)
    expect(w.types.map((one) => one.name)).toEqual(["astra"])
    expect(w.logs).toEqual([])
    await nextTurn($)
    await settle()
    const trace = w.written["/tmp/throne-mod-start.log"] ?? ""
    expect(trace.indexOf("registering astra")).toBeGreaterThan(-1)
    expect(trace.indexOf("registering astra")).toBeLessThan(trace.indexOf("turn 1 begins"))
  })

  test("outside the cloud a session with no connector starts at once", async ($, on) => {
    const w = world(on, { throne: false, connector: false })
    await start($)
    expect(w.connects.length).toBe(CONNECTORS.length)
    expect(w.logs).toEqual([])
  })
})

describe("what other mods draw at the prompt, mirrored to throne", () => {
  const SITE = {
    plugin: "pet",
    component: "BesidePrompt",
    surface: "terminal",
    props: { maxColumns: 30, isWorking: false, floatColumns: 70, floatRows: 7, view: {} },
  } as const
  const settle = () => new Promise((resolve) => setTimeout(() => resolve(undefined), 40))

  test("a drawing is sent once; a throne that restarted is told it and the commands again", async ($, on) => {
    const mirror = { run: "one", watched: true, down: false }
    const { sent } = world(on, { mirror })
    // Each look at throne comes when the test says so.
    const looks: Array<() => void> = []
    on("clock.every", async () => {
      await new Promise<void>((resolve) => looks.push(resolve))
      return { value: undefined }
    })
    const look = async () => {
      looks.shift()?.()
      await settle()
    }
    on("command.list", async () => ({
      value: [{ name: "pet", description: "Pick a pet", source: "plugin" }],
    }))
    on("ui.render", { component: "BesidePrompt", plugin: "*" }, async () => ({
      type: "Text",
      props: {},
      children: ["Pebble"],
    }))
    const told = (path: string) =>
      sent.filter((one) => one.method === "POST" && one.url.endsWith(path)).map((one) => one.body)
    await start($)
    const ui = await $.ui.mount(SITE)
    await settle()
    expect(told("/api/mod-panes")).toHaveLength(1)
    expect(told("/api/mod-panes")[0]).toMatchObject({
      session: SESSION,
      requestId: "prompt:BesidePrompt",
      slot: "prompt",
    })
    expect(told("/api/mod-commands")[0].commands[0].name).toBe("pet")
    await look()
    expect(told("/api/mod-panes")).toHaveLength(1)
    mirror.down = true
    await look()
    mirror.down = false
    mirror.run = "two"
    await look()
    expect(told("/api/mod-panes")).toHaveLength(2)
    expect(told("/api/mod-panes")[1]).toEqual(told("/api/mod-panes")[0])
    expect(told("/api/mod-commands")).toHaveLength(2)
    await ui.unmount()
  })
})
