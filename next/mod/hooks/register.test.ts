// Run with: claude plugin test next/mod
// The mod against the engine's `$`. The test's own hooks sit beneath it and stand for
// the engine: the disk, the network, and the model request of a step.
import { describe, expect, test } from "claude-code/testing"
import { DEFAULT_FILE, serialize } from "./config"

declare const setTimeout: (fn: () => void, ms: number) => unknown

const PATH = "/home/t/.config/lasso/models.json"
const GATEWAY = "https://gateway.example.test"
const FILE = {
  agents: [{ name: "deep", model: "deepseek/v4-flash", description: "Bulk reading." }],
}
const MODELS = {
  data: [
    { id: "deepseek/v4-flash", type: "model", context_window: 131072, max_output_tokens: 8192 },
    { id: "kimi/k2", type: "model" },
  ],
}

// What stands for a step's model request. The kit raises no engine `http.fetch`, and
// a test's hook cannot call `$`, so the failures a real request reports to the mod's
// `http.fetch` hook are covered in route.test.ts; here a model
// that is down answers with no response and no recorded failure.
let steps: string[] = []
let down: string[] = []

async function* stepBeneath(_$: unknown, e: any): AsyncGenerator<any, any> {
  steps.push(e.model)
  if (down.includes(e.model))
    return {
      turnId: e.turnId,
      index: e.index,
      answer: "",
      toolUses: [],
      stopReason: null,
      usage: null,
    }
  yield { kind: "text", index: 0, text: `from ${e.model}` }
  yield { kind: "stop", stopReason: "end_turn", usage: null }
  return {
    turnId: e.turnId,
    index: e.index,
    answer: `from ${e.model}`,
    toolUses: [],
    stopReason: "end_turn",
    usage: null,
  }
}

type Sent = { url: string; model: string | null; headers: Record<string, string>; body?: string }

/** The engine beneath the mod. `status(model, url)` is what a model request is answered with. */
function world(
  on: any,
  o: {
    file?: unknown | null
    env?: Record<string, string>
    down?: string[]
    sessionModel?: string | (() => string)
    gateway?: "down" | "html"
  } = {},
) {
  const files = new Map<string, { text: string; mtimeMs: number }>()
  if (o.file !== null)
    files.set(PATH, {
      text: typeof o.file === "string" ? o.file : JSON.stringify(o.file ?? FILE),
      mtimeMs: 1,
    })
  const sent: Sent[] = []
  const logs: string[] = []
  const registered: any[] = []
  const status: (string | undefined)[] = []
  const ran: string[][] = []
  let clockMs = 10
  on("session.model", async () => ({
    value:
      typeof o.sessionModel === "function"
        ? o.sessionModel()
        : (o.sessionModel ?? "claude-haiku-5-5"),
  }))
  on("prompt.compose", async () => ({
    sections: [
      { id: "intro", text: "You are Claude Code.", scope: "shared" },
      { id: "env", text: "cwd", scope: "session" },
    ],
  }))
  const env = new Map<string, string>(
    Object.entries({
      HOME: "/home/t",
      // The tests' gateway; one test clears it to see lasso's default.
      LASSO_GATEWAY_URL: GATEWAY,
      ...o.env,
    }),
  )
  on("env.get", async (_$: any, e: any) => ({ value: env.get(e.name) }))
  on("env.set", async (_$: any, e: any) => {
    if (e.value === undefined) env.delete(e.name)
    else env.set(e.name, e.value)
    return { value: {} }
  })
  on("session.start", async (_$: any, e: any) => ({ cwd: e.cwd }))
  on("command.register", async () => ({ value: { command: "lasso" } }))
  on("ui.open", async () => ({ value: { isPlaced: false } }))
  on("ui.log", async (_$: any, e: any) => {
    logs.push(String(e?.text ?? JSON.stringify(e)))
    return { value: undefined }
  })
  on("ui.status", async (_$: any, e: any) => {
    status.push(e?.text)
    return { value: undefined }
  })
  on("fs.stat", async (_$: any, e: any) => {
    const f = files.get(e.path)
    return f
      ? { value: { kind: "file", size: f.text.length, mtimeMs: f.mtimeMs, isLink: false } }
      : { deny: "ENOENT" }
  })
  on("fs.read", async (_$: any, e: any) => {
    const f = files.get(e.path)
    return f ? { value: f.text } : { deny: "ENOENT" }
  })
  on("fs.write", async (_$: any, e: any) => {
    files.set(e.path, { text: e.text, mtimeMs: ++clockMs })
    return { value: undefined }
  })
  on("process.run", async (_$: any, e: any) => {
    ran.push([...e.argv])
    return {
      value: {
        exitCode: 0,
        stdout: "",
        stderr: "",
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })
  on("agent.register", async (_$: any, e: any) => {
    registered.push(e)
    return { value: { agent: `lasso:${e.name}` } }
  })
  on("agent.offer", async () => ({ isOffered: true }))
  on("tool.describe", async (_$: any, e: any) => ({
    description: e.description,
    ...(e.isDeferred ? { isDeferred: true } : {}),
  }))
  on("turn.start", async (_$: any, e: any) => ({ turnId: e.turnId }))
  on("turn.complete", async (_$: any, e: any) => ({ text: e.answer }))
  on("http.fetch", async (_$: any, e: any) => {
    let model: string | null = null
    try {
      model = JSON.parse(e.init?.body ?? "null")?.model ?? null
    } catch {}
    sent.push({ url: e.url, model, headers: e.init?.headers ?? {}, body: e.init?.body })
    if (e.url.endsWith("/v1/models")) {
      if (o.gateway === "down") return { deny: "ECONNREFUSED" }
      return {
        value: {
          status: 200,
          ok: true,
          headers: {},
          text: o.gateway === "html" ? "<html>" : JSON.stringify(MODELS),
        },
      }
    }
    return { value: { status: 404, ok: false, headers: {}, text: "" } }
  })
  on("turn.step", stepBeneath)
  steps = []
  down = o.down ?? []
  const touch = (v: unknown) =>
    files.set(PATH, { text: typeof v === "string" ? v : JSON.stringify(v), mtimeMs: ++clockMs })
  return {
    files,
    sent,
    logs,
    registered,
    status,
    ran,
    env,
    get steps() {
      return steps
    },
    touch,
  }
}

const start = ($: any) => $.session.start({ cwd: "/", surface: "terminal", isInteractive: true })

async function step(
  $: any,
  e: { turnId: string; model: string; index?: number; agentId?: string },
) {
  const chunks: any[] = []
  const stream = $.turn.step({ index: 0, messageCount: 1, ...e })
  for (;;) {
    const n = await stream.next()
    if (n.done) return { chunks, result: n.value }
    chunks.push(n.value)
  }
}

describe("models.json", () => {
  test("a missing file is created, mode 600, and changes nothing", async ($, on) => {
    const w = world(on, { file: null })
    await start($)
    expect(w.files.get(PATH)?.text).toBe(serialize(DEFAULT_FILE))
    expect(w.ran).toEqual([["chmod", "600", PATH]])
    expect(w.registered).toEqual([])
    const r = await step($, { turnId: "t1", model: "claude-haiku-5-5" })
    expect(w.steps).toEqual(["claude-haiku-5-5"])
    expect(r.result.answer).toBe("from claude-haiku-5-5")
  })

  test("its agents are registered at start, on their models", async ($, on) => {
    const w = world(on)
    await start($)
    expect(w.registered.at(-1).name).toBe("deep")
    expect(w.registered.at(-1).model).toBe("deepseek/v4-flash")
    expect(w.registered.at(-1).description).toBe("Bulk reading.")
    expect(w.registered.at(-1).prompt).toContain("You are an agent for Claude Code")
    expect(w.ran).toEqual([])
  })

  test("a change is picked up at the next turn's start; an unchanged file is not read again", async ($, on) => {
    const w = world(on)
    await start($)
    const before = w.registered.length
    await $.turn.start({ text: "hi", turnId: "t1" })
    expect(w.registered.filter((r) => r.name === "second").length).toBe(0)
    w.touch({ ...FILE, agents: [...FILE.agents, { name: "second", model: "kimi/k2" }] })
    await $.turn.start({ text: "hi", turnId: "t2" })
    expect(w.registered.length).toBeGreaterThan(before)
    expect(w.registered.some((r) => r.name === "second" && r.model === "kimi/k2")).toBe(true)
  })

  test("a file that stops parsing keeps the last good one in force, and says so", async ($, on) => {
    const w = world(on)
    await start($)
    w.touch("{ not json")
    await $.turn.start({ text: "hi", turnId: "t1" })
    expect(
      w.logs.some((l) => l.includes("not JSON") && l.includes("keeping the previous config")),
    ).toBe(true)
    expect(
      (
        await $.agent.offer({
          agent: "lasso:deep",
          description: "",
          source: "plugin",
          provider: { plugin: "lasso", tier: "user" },
        })
      ).isOffered,
    ).toBe(true)
  })
})

describe("agent offers", () => {
  const offer = ($: any, agent: string) =>
    $.agent.offer({
      agent,
      description: "",
      source: "plugin",
      provider: { plugin: "lasso", tier: "user" },
    })

  test("a configured agent is offered as lasso:<name>; one the file dropped is not; others are left alone", async ($, on) => {
    const w = world(on)
    await start($)
    expect(await offer($, "lasso:deep")).toEqual({ isOffered: true })
    expect(await offer($, "lasso:gone")).toEqual({ isOffered: false })
    expect(await offer($, "Explore")).toEqual({ isOffered: true })
    w.touch({ ...FILE, agents: [] })
    await $.turn.start({ text: "hi", turnId: "t1" })
    expect(await offer($, "lasso:deep")).toEqual({ isOffered: false })
  })
})

describe("lasso's channel tools", () => {
  const describeTool = ($: any, tool: string) =>
    $.tool.describe({
      tool,
      description: "d",
      isDeferred: true,
      provider: { plugin: "mcp:x", tier: "user" },
    })

  test("an mcp__lasso-chat__ tool is described not deferred; any other tool stays where the engine put it", async ($, on) => {
    world(on)
    await start($)
    expect(await describeTool($, "mcp__lasso-chat__reply")).toEqual({
      description: "d",
      isDeferred: false,
    })
    expect(await describeTool($, "mcp__lasso-chat__ask")).toEqual({
      description: "d",
      isDeferred: false,
    })
    expect(await describeTool($, "mcp__other__reply")).toEqual({
      description: "d",
      isDeferred: true,
    })
    expect(await describeTool($, "mcp__lasso-chatx")).toEqual({
      description: "d",
      isDeferred: true,
    })
  })
})

describe("a step, through the engine", () => {
  const run = ($: any, args: string) =>
    $.command.run({ command: "lasso", args, origin: { kind: "person" }, presentation: "inline" })

  test("a step's request is never rewritten: the session's, a subagent's, a lasso agent's", async ($, on) => {
    const w = world(on)
    await start($)
    for (const [i, e] of [
      { model: "claude-haiku-5-5" },
      { model: "claude-opus-5-5" },
      { model: "claude-haiku-5-5", agentId: "a2" },
      { model: "deepseek/v4-flash", agentId: "a1" },
    ].entries()) {
      const r = await step($, { turnId: `t${i}`, ...e })
      expect(r.result.answer).toBe(`from ${e.model}`)
      expect(r.chunks.map((c: any) => c.kind)).toEqual(["text", "stop"])
    }
    expect(w.steps).toEqual([
      "claude-haiku-5-5",
      "claude-opus-5-5",
      "claude-haiku-5-5",
      "deepseek/v4-flash",
    ])
    expect(w.status.filter(Boolean)).toEqual([])
  })

  test("a failure with nothing recorded for it (an interrupt, an error of the client's) is not retried", async ($, on) => {
    const w = world(on, { down: ["claude-haiku-5-5"] })
    await start($)
    const r = await step($, { turnId: "t1", model: "claude-haiku-5-5" })
    expect(w.steps).toEqual(["claude-haiku-5-5"])
    expect(r.result.stopReason).toBe(null)
    expect(w.status.filter(Boolean)).toEqual([])
  })

  test("a file from before profiles left the mod keeps its agents and ignores the rest", async ($, on) => {
    const w = world(on, {
      file: {
        profiles: { default: { session: ["kimi/k2"], subagent: [], fast: [] } },
        active: "default",
        agents: FILE.agents,
      },
      env: { LASSO_MODEL_PROFILE: "default" },
    })
    await start($)
    expect(w.registered.at(-1).name).toBe("deep")
    const r = await step($, { turnId: "t1", model: "claude-haiku-5-5" })
    expect(w.steps).toEqual(["claude-haiku-5-5"])
    expect(r.result.answer).toBe("from claude-haiku-5-5")
    expect(w.logs).toEqual([])
  })
})

describe("a gateway model's context window", () => {
  const settle = () => new Promise<void>((r) => setTimeout(() => r(), 60))
  const WINDOW = "CLAUDE_CODE_AUTO_COMPACT_WINDOW"

  test("a lasso agent on a model whose window the gateway gives compacts at it; one without a window is left alone", async ($, on) => {
    const w = world(on, {
      file: { ...FILE, agents: [...FILE.agents, { name: "second", model: "kimi/k2" }] },
    })
    await start($)
    await settle()
    const last = (name: string) => w.registered.filter((r) => r.name === name).at(-1)
    expect(last("deep").autoCompactWindow).toBe(131072)
    expect(last("second").autoCompactWindow).toBe(undefined)
  })

  test("a session on a gateway model compacts at its window; back on a Claude model the setting is removed", async ($, on) => {
    let model = "deepseek/v4-flash"
    const w = world(on, { sessionModel: () => model })
    await start($)
    await settle()
    expect(w.env.get(WINDOW)).toBe("131072")
    model = "claude-fable-5-2"
    await $.turn.start({ text: "hi", turnId: "t1" })
    await settle()
    expect(w.env.has(WINDOW)).toBe(false)
    model = "kimi/k2"
    await $.turn.start({ text: "hi", turnId: "t2" })
    await settle()
    expect(w.env.has(WINDOW)).toBe(false)
  })

  test("a Claude session's window is never touched, nor one the person set themselves", async ($, on) => {
    const w = world(on)
    await start($)
    await settle()
    expect(w.env.has(WINDOW)).toBe(false)
  })

  test("the person's own CLAUDE_CODE_AUTO_COMPACT_WINDOW stands on a gateway session", async ($, on) => {
    const w = world(on, {
      env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "150000" },
      sessionModel: "deepseek/v4-flash",
    })
    await start($)
    await settle()
    expect(w.env.get(WINDOW)).toBe("150000")
  })

  test("a gateway that does not answer: no window set, the agent registered without one, nothing logged", async ($, on) => {
    const w = world(on, { gateway: "down", sessionModel: "deepseek/v4-flash" })
    await start($)
    await settle()
    expect(w.env.has(WINDOW)).toBe(false)
    expect(w.registered.at(-1).autoCompactWindow).toBe(undefined)
    expect(w.logs).toEqual([])
  })

  test("the list is read again when the file reloads", async ($, on) => {
    const w = world(on)
    await start($)
    await settle()
    const before = w.sent.filter((s) => s.url.endsWith("/v1/models")).length
    w.touch({ ...FILE, active: "cheap" })
    await $.turn.start({ text: "hi", turnId: "t1" })
    await settle()
    expect(w.sent.filter((s) => s.url.endsWith("/v1/models")).length).toBe(before + 1)
  })
})

describe("the skills note in the system prompt", () => {
  const run = ($: any, args: string) =>
    $.command.run({ command: "lasso", args, origin: { kind: "person" }, presentation: "inline" })
  const compose = async ($: any, model: string) =>
    (
      await $.prompt.compose({
        model,
        promptModel: model,
        surfaces: ["terminal"],
        tools: ["Skill"],
        outputStyle: null,
        traits: ["skills"],
      })
    ).sections
      .map((s: any) => s.id)
      // The asks note is every lasso session's (the test below); these are about the skills note.
      .filter((id: string) => id !== "lasso:asks")

  test("every session in lasso is told how to ask the person, with the ask tools its own", async ($, on) => {
    world(on)
    await start($)
    const composed = await $.prompt.compose({
      model: "claude-haiku-5-5",
      promptModel: "claude-haiku-5-5",
      surfaces: ["terminal"],
      tools: ["Skill"],
      outputStyle: null,
      traits: ["skills"],
    })
    const note = composed.sections.find((s: any) => s.id === "lasso:asks")
    expect(note?.text).toContain("ask_user")
    expect(note?.text).toContain("lasso-ask-wait")
  })

  test("a gateway model's prompt ends with it; a Claude model's is as the engine composed it", async ($, on) => {
    world(on)
    await start($)
    expect(await compose($, "deepseek/v4-flash")).toEqual(["intro", "env", "lasso:skills-first"])
    expect(await compose($, "kimi/k2")).toEqual(["intro", "env", "lasso:skills-first"])
    expect(await compose($, "claude-haiku-5-5")).toEqual(["intro", "env"])
    expect(await compose($, "claude-fable-5-2")).toEqual(["intro", "env"])
    const s = (
      await $.prompt.compose({
        model: "deepseek/v4-flash",
        promptModel: "deepseek/v4-flash",
        surfaces: [],
        tools: [],
        outputStyle: null,
        traits: [],
      })
    ).sections.at(-1)!
    expect(s.scope).toBe("session")
    expect(s.text).toContain("load every one whose description covers what you are about to do")
  })

  test("while the main loop's turn is on a gateway model the prompt has it; the next turn, back on Claude, does not", async ($, on) => {
    world(on)
    await start($)
    await $.turn.start({ text: "hi", turnId: "t1" })
    expect(await compose($, "claude-haiku-5-5")).toEqual(["intro", "env"])
    // the turn's request is now on a gateway model, as after a fallback
    await step($, { turnId: "t1", model: "deepseek/v4-flash" })
    expect(await compose($, "claude-haiku-5-5")).toEqual(["intro", "env", "lasso:skills-first"])
    await $.turn.complete({
      turnId: "t1",
      answer: "",
      durationMs: 1,
      isAborted: false,
      reason: "answer",
    })
    await $.turn.start({ text: "again", turnId: "t2" })
    expect(await compose($, "claude-haiku-5-5")).toEqual(["intro", "env"])
    await step($, { turnId: "t2", model: "claude-haiku-5-5" })
    expect(await compose($, "claude-haiku-5-5")).toEqual(["intro", "env"])
  })

  test("a subagent's step on a gateway model does not put it in a Claude main loop's prompt", async ($, on) => {
    world(on)
    await start($)
    await $.turn.start({ text: "hi", turnId: "t1" })
    await step($, { turnId: "s1", model: "deepseek/v4-flash", agentId: "a1" })
    expect(await compose($, "claude-haiku-5-5")).toEqual(["intro", "env"])
  })

  test("status says whether it applies to this session", async ($, on) => {
    world(on, { sessionModel: "deepseek/v4-flash" })
    await start($)
    expect((await run($, "status")).text).toContain(
      "Skills note: in this session's system prompt (its model is served by the gateway).",
    )
  })

  test("status on a Claude session says it does not", async ($, on) => {
    world(on)
    await start($)
    expect((await run($, "status")).text).toContain(
      "Skills note: not in this session's system prompt (its model is Anthropic's).",
    )
  })
})

describe("/lasso", () => {
  const run = ($: any, args: string) =>
    $.command.run({ command: "lasso", args, origin: { kind: "person" }, presentation: "inline" })

  test("status names the gateway and the agents", async ($, on) => {
    world(on)
    await start($)
    const { text } = await run($, "status")
    expect(text).toContain(`Model gateway: ${GATEWAY} (LASSO_GATEWAY_URL) answers, 2 models.`)
    expect(text).toContain("lasso:deep (deepseek/v4-flash)")
    expect(text).toContain(PATH)
  })

  test("the gateway in use: lasso's own server by default, or LASSO_GATEWAY_URL; its key is never shown", async ($, on) => {
    const w = world(on, {
      file: { ...FILE, gateway: { url: "https://an-old-file.example" } },
      env: { LASSO_GATEWAY_URL: "", LASSO_GATEWAY_KEY: "gw-secret" },
    })
    await start($)
    const { text } = await run($, "status")
    expect(text).toContain(
      "Model gateway: http://127.0.0.1:8390/llm (the default, lasso's own server) answers, 2 models.",
    )
    expect(text).not.toContain("gw-secret")
    const asked = w.sent.filter((s) => s.url.endsWith("/v1/models"))
    expect(
      asked.every(
        (s) =>
          s.url === "http://127.0.0.1:8390/llm/v1/models" &&
          s.headers.authorization === "Bearer gw-secret",
      ),
    ).toBe(true)
  })

  test("LASSO_GATEWAY_URL names where lasso's gateway is", async ($, on) => {
    const w = world(on, { env: { LASSO_GATEWAY_URL: "http://127.0.0.1:9999/llm/" } })
    await start($)
    expect((await run($, "status")).text).toContain(
      "Model gateway: http://127.0.0.1:9999/llm (LASSO_GATEWAY_URL) answers, 2 models.",
    )
    expect(
      w.sent
        .filter((s) => s.url.endsWith("/v1/models"))
        .every(
          (s) =>
            s.url === "http://127.0.0.1:9999/llm/v1/models" &&
            s.headers.authorization === undefined,
        ),
    ).toBe(true)
  })

  test("a gateway that does not answer is said so, and nothing else fails", async ($, on) => {
    const w = world(on, { gateway: "down" })
    await start($)
    expect((await run($, "status")).text).toContain(
      `Model gateway: ${GATEWAY} (LASSO_GATEWAY_URL) does not answer (`,
    )
    expect(w.logs).toEqual([])
    const r = await step($, { turnId: "t1", model: "claude-haiku-5-5" })
    expect(r.result.answer).toBe("from claude-haiku-5-5")
  })

  test("the pane: the agents and the gateway, with its ids offered for an agent's model", async ($, on) => {
    const w = world(on)
    await start($)
    await run($, "status")
    for (const surface of ["terminal", "desktop"] as const) {
      const ui = await $.ui.mount({
        plugin: "lasso",
        component: "Pane",
        requestId: "lasso",
        surface,
        props: {
          title: "Lasso models",
          isFocused: true,
          bodyColumns: 80,
          placement: "dock",
          scroll: { offset: 0, bodyRows: 40 },
          view: {},
        },
      })
      expect(await ui.find({ key: "agent:deep" })).toBeTruthy()
      expect(await ui.find({ type: "Text", text: /Answers: 2 models\./ })).toBeTruthy()
      await ui.press({ key: "agent:deep" })
      expect(await ui.find({ key: "agent-model-pick" })).toBeTruthy()
      await ui.press({ key: "agent-save" })
      expect(JSON.parse(w.files.get(PATH)!.text).agents).toEqual(FILE.agents)
      await ui.unmount()
      w.touch(FILE)
      await run($, "status")
    }
  })
})

describe("outside lasso", () => {
  test("with no lasso said or answering, the mod does nothing: no file, no command, no agents, one probe", async ($, on) => {
    const w = world(on, { file: null, env: { LASSO_GATEWAY_URL: "" }, gateway: "down" })
    await start($)
    expect(w.files.has(PATH)).toBe(false)
    expect(w.registered).toEqual([])
    expect(w.sent.map((one) => one.url)).toEqual(["http://127.0.0.1:8390/llm/v1/models"])
    // A step on a gateway-shaped model is left to the engine: nothing routed, no note.
    const { result } = await step($, { turnId: "t1", model: "deepseek/v4-flash" })
    expect(result.answer).toBe("from deepseek/v4-flash")
    expect(w.logs).toEqual([])
  })

  test("lasso answering on this machine's loopback is a lasso: the mod works as in a session lasso started", async ($, on) => {
    const w = world(on, { file: null, env: { LASSO_GATEWAY_URL: "" } })
    await start($)
    expect(w.files.has(PATH)).toBe(true)
    expect(w.ran.length).toBeGreaterThan(0)
  })

  test("LASSO_SESSION alone says lasso started it", async ($, on) => {
    const w = world(on, { env: { LASSO_GATEWAY_URL: "", LASSO_SESSION: "1" }, gateway: "down" })
    await start($)
    expect(w.registered.map((one) => one.name)).toContain("deep")
  })
})
