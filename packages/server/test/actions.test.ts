import { afterEach, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { hostname, tmpdir } from "node:os"
import { join } from "node:path"
import { exampleTheme, type Fleet, ocaiTheme, type Terminal } from "@lasso/protocol"
import { personActions } from "@lasso/chat-server"
import {
  actionTools,
  type LassoAction,
  notActions,
  chatToolName,
  chatTools,
  serveAction,
} from "../src/actions.ts"
import { Gateway } from "../src/gateway/catalog.ts"
import { gatewayContext } from "../src/gateway/http.ts"
import { type ApiDeps, lassoActions } from "../src/api.ts"
import { botAccess, BotToolTokens, botTools, serveBotTools } from "../src/bot-tools.ts"
import { Bots, type Core, type Environment } from "../src/bots.ts"
import { BrowserManager, BrowserStore, BrowserTokens } from "../src/browsers.ts"
import { saveProviders, setModelAvailable } from "../src/llm/providers.ts"
import { handleRpc } from "../src/mcp.ts"
import { ParkedAgents, Seen } from "../src/parked.ts"
import { Chat } from "../src/chat.ts"
import { ReplyInbox } from "../src/replies.ts"
import { memoryStore } from "../src/store.ts"
import type { Db } from "@lasso/chat-server/pg"

const terminal = (address: string, more: Partial<Terminal> = {}): Terminal => ({
  address,
  name: null,
  title: "",
  cwd: "/p/exa/lasso",
  program: "claude",
  live: true,
  status: null,
  statusMs: null,
  turn: 1,
  labels: { "lasso.kind": "agent", "lasso.project": "lasso" },
  cols: 80,
  rows: 24,
  createdMs: 0,
  ...more,
})

/** Every database a test opens, closed after it, and its chats before it. */
const databases: Array<Db> = []
const chats: Array<Chat> = []
const dirs: Array<string> = []
afterEach(async () => {
  for (const one of chats.splice(0)) await one.close()
  for (const db of databases.splice(0)) await db.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const database = async (): Promise<Db> => {
  const db = await memoryStore()
  databases.push(db)
  return db
}

/** Retries `check` until it passes: the fleet's listener does its work without being awaited. */
async function eventually(check: () => unknown, ms = 2000): Promise<void> {
  const end = Date.now() + ms
  for (;;) {
    try {
      return void (await check())
    } catch (error) {
      if (Date.now() > end) throw error
      await Bun.sleep(5)
    }
  }
}

/** Lasso's actions over fakes: herdr-core's calls are recorded, a bot's store is a map. */
async function world(extra: Partial<ApiDeps> = {}) {
  const db = await database()
  const terminals: Array<Terminal> = [terminal("t1")]
  const calls: Array<string> = []
  const runs: Array<Record<string, unknown>> = []
  const stores = new Map<string, Map<string, string>>()
  const environment = (name: string): Environment => {
    const entries = () => stores.get(name) ?? stores.set(name, new Map()).get(name)!
    return {
      exists: async () => stores.has(name),
      list: async () =>
        [...entries().keys()].map((key) => ({ name: key, secret: true, provider: "lasso" })),
      set: async (key, value) => {
        entries().set(key, value)
        return { name: key, secret: true, provider: "lasso" }
      },
      get: async (key) => entries().get(key) ?? "",
      remove: async (key) => void entries().delete(key),
      launch: async () => undefined,
    }
  }
  const fleet = (): Fleet => ({ core: "test", connected: true, terminals })
  const core: Core = {
    connected: () => true,
    fleet,
    run: async () => ({ address: "t5" }),
    kill: async () => {},
    read: async () => "",
    keys: async () => {},
    mod: async () => null,
    environment: (spec) => environment(spec.name),
    resolveOnce: async (reference) => reference,
  }
  const deps: ApiDeps = {
    fleet,
    call: async <T>(method: string, params: Record<string, unknown>) => {
      calls.push(`${method} ${JSON.stringify(params)}`)
      if (method === "terminal.get") {
        const one = terminals.find((t) => t.address === params.terminal)
        if (!one) throw Object.assign(new Error("missing"), { kind: "not_found" })
        return {
          ...one,
          state: one.live ? "live" : "finished",
          foreground: { name: one.program },
        } as T
      }
      // Another machine's programs, run here: what herdr-core does there.
      if (method === "machine.exec") {
        const child = Bun.spawn(params.argv as Array<string>, {
          cwd: params.cwd as string,
          // The environment as it is now: a test's own HOME, never the real one.
          env: { ...process.env },
          stdin: params.input ? Buffer.from(params.input as string, "base64") : "ignore",
          stdout: "pipe",
          stderr: "pipe",
        })
        const [out, err, code] = await Promise.all([
          new Response(child.stdout).arrayBuffer(),
          new Response(child.stderr).arrayBuffer(),
          child.exited,
        ])
        return {
          code,
          stdout: Buffer.from(out).toString("base64"),
          stderr: Buffer.from(err).toString("base64"),
        } as T
      }
      return { status: "working", text: "screen" } as T
    },
    runProgram: async (params) => {
      runs.push(params)
      return { address: "t9" }
    },
    bots: new Bots(db, core, Date.now, 5),
    parked: new ParkedAgents(db),
    seen: new Seen(db),
    store: db,
    provision: async () => ({}),
    projects: async () => [
      { name: "exa/lasso", path: "/p/exa/lasso" },
      { name: "exa/gate", path: "/p/exa/gate" },
      { name: "ocai/gate", path: "/p/ocai/gate" },
    ],
    browsers: (() => {
      const store = new BrowserStore(db)
      const dir = mkdtempSync(join(tmpdir(), "lasso-browsers-"))
      return {
        store,
        manager: new BrowserManager(store, { dir }),
        tokens: new BrowserTokens(join(dir, "key")),
        localBase: () => "http://127.0.0.1:8390",
        agentConfigDir: join(dir, "agents"),
        devtools: () => "/bin/chrome-devtools-mcp",
      }
    })(),
  }
  Object.assign(deps, extra)
  const actions = lassoActions(deps)
  const tools = actionTools(actions)
  const tool = async (name: string, args: Record<string, unknown> = {}) => {
    const answer = (await handleRpc(
      { id: 1, method: "tools/call", params: { name, arguments: args } },
      tools,
    )) as { result?: { content: Array<{ text: string }>; isError?: boolean }; error?: unknown }
    const text = answer.result?.content[0]?.text ?? ""
    return { text, error: answer.result?.isError === true, json: () => JSON.parse(text) }
  }
  const http = async (method: string, path: string, body?: unknown) => {
    const url = new URL(`http://lasso.test/api/${path}`)
    const answer = await serveAction(
      new Request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      url,
      url.pathname.slice(5).split("/").filter(Boolean).map(decodeURIComponent),
      actions,
    )
    return { status: answer?.status ?? 404, json: (await answer?.json()) as any }
  }
  return { actions, tools, tool, http, calls, runs, stores, terminals, deps }
}

// ---- parity -------------------------------------------------------------------

test("send_agent can wait for its own reply and resume a timeout without sending twice", async () => {
  const replies = new ReplyInbox(await database(), async () => ({ code: 0, stdout: "" }))
  const tokens: string[] = []
  const { tool } = await world({
    replies,
    call: async <T>(method: string, args: Record<string, unknown>) => {
      if (method === "terminal.send") {
        const token = String(args.text).match(/with token ([\w-]+)/)?.[1]
        if (token) tokens.push(token)
        if (tokens.length === 2) await replies.answer(tokens[1]!, "second")
      }
      return { status: "working" } as T
    },
  })
  const send = (args: Record<string, unknown>) =>
    tool("send_agent", { agent: "t1", message: "hi", ...args })
  expect((await send({ wait_seconds: 1, expect_reply: false })).error).toBe(true)
  const first = (await send({ wait_seconds: 0 })).json()
  await replies.answer(tokens[0]!, "first")
  const second = (await send({ wait_seconds: 1 })).json()
  expect(second).toMatchObject({
    status: "working",
    reply_status: "answered",
    replies: [{ text: "second" }],
  })
  expect((await replies.take({})).map((r) => r.message_id)).toEqual([first.message_id])
  const pending = (await send({ wait_seconds: 0.05 })).json()
  expect(pending).toMatchObject({ reply_status: "pending", replies: [] })
  await replies.answer(tokens[2]!, "late")
  expect((await replies.take({ messageId: pending.message_id }))[0]?.text).toBe("late")
  expect(tokens).toHaveLength(3)
})

test("MCP starts, lists, reads, drives and closes a shell by address", async () => {
  const { tool, terminals, calls, runs } = await world()
  const { address } = (await tool("start_terminal", { parent: "t1", cwd: "/work" })).json()
  expect(runs[0]).toMatchObject({ parent: "t1", cwd: "/work", rm: true })
  terminals.push(
    terminal(address, { program: "bash", labels: runs[0]!.labels as Record<string, string> }),
  )
  expect((await tool("list_terminals", { parent: "t1" })).json()).toMatchObject([
    { address, kind: "terminal", cols: 80, rows: 24 },
  ])
  expect((await tool("read_terminal", { address })).json().text).toBe("screen")
  await tool("send_terminal", { address, text: "pwd" })
  await tool("send_terminal_keys", { address, keys: ["up", "enter", "ctrl+c"] })
  expect((await tool("close_terminal", { address })).json().ok).toBe(true)
  expect(calls).toEqual([
    'terminal.read {"terminal":"t9","lines":0}',
    'terminal.send {"terminal":"t9","text":"pwd"}',
    'terminal.get {"terminal":"t9"}',
    'terminal.keys {"terminal":"t9","keys":["up","enter","ctrl+c"]}',
    'terminal.get {"terminal":"t9"}',
    'terminal.kill {"terminal":"t9"}',
    'terminal.rm {"terminal":"t9"}',
  ])
})

test("remote pane reads preserve layout and report incomplete history", async () => {
  const text = "  top\n\n\n────\n  bottom  "
  const address = "mini/t1"
  const { tool, terminals } = await world({
    call: async <T>(method: string, params: Record<string, unknown>) => {
      expect(method).toBe("terminal.read")
      expect(params).toEqual({ terminal: address, lines: 400 })
      return { text, complete: false, how: "screen", why: "working" } as T
    },
  })
  terminals.push(terminal(address))
  expect(
    (await tool("list_terminals", { machine: "mini" })).json().map((t: Terminal) => t.address),
  ).toEqual([address])
  expect((await tool("read_terminal", { address, lines: 400 })).json()).toMatchObject({
    address,
    text,
    complete: false,
    how: "screen",
    why: "working",
  })
})

test("MCP rejects invalid pane input, stale targets, blocked dialogs and closing agents", async () => {
  const { tool, terminals, calls } = await world()
  terminals.push(
    terminal("t2", { live: false }),
    terminal("t3", { status: { state: "blocked", kind: "permission", msg: "allow?" } }),
  )
  for (const address of ["t2", "t3", "missing"]) {
    expect((await tool("send_terminal_keys", { address, keys: ["enter"] })).error).toBe(true)
  }
  expect((await tool("send_terminal_keys", { address: "t1", keys: [] })).error).toBe(true)
  expect((await tool("read_terminal", { address: "t1", lines: 401 })).error).toBe(true)
  expect((await tool("close_terminal", { address: "t1" })).error).toBe(true)
  expect(calls.every((call) => call.startsWith("terminal.get "))).toBe(true)
})

test("terminal actions tolerate a pending fleet event and reject an agent taking over a shell", async () => {
  const address = "t9"
  let program = "bash"
  const { tool } = await world({
    call: async <T>(method: string) => {
      if (method === "terminal.get")
        return {
          address,
          labels: { "lasso.kind": "terminal" },
          state: "live",
          foreground: { name: program },
        } as T
      if (method === "terminal.read") return { text: "ready" } as T
      return {} as T
    },
  })
  expect((await tool("read_terminal", { address })).json().text).toBe("ready")
  expect((await tool("send_terminal", { address, text: "pwd" })).json().ok).toBe(true)
  expect((await tool("send_terminal_keys", { address, keys: ["up"] })).json().ok).toBe(true)
  program = "claude"
  expect((await tool("send_terminal_keys", { address, keys: ["enter"] })).error).toBe(true)
  expect((await tool("close_terminal", { address })).error).toBe(true)
})

test("disconnected lists and failed removal of a finished shell report errors", async () => {
  const { tool } = await world({
    fleet: () => ({ connected: false, core: "test", terminals: [terminal("t1")] }),
    call: async <T>(method: string) => {
      if (method === "terminal.get")
        return { address: "t1", state: "finished", labels: { "lasso.kind": "terminal" } } as T
      throw new Error("removal failed")
    },
  })
  expect((await tool("list_terminals")).error).toBe(true)
  expect((await tool("close_terminal", { address: "t1" })).text).toContain("removal failed")
})

test("every action is a tool, and every name is one tool", async () => {
  const { actions, tools } = await world()
  const chat = chatTools(async () => Response.json({}))
  const names = [...tools, ...chat].map((one) => one.name)
  expect(new Set(names).size).toBe(names.length)
  expect(tools.map((one) => one.name)).toEqual(actions.map((one) => one.name))
  // The tools agents had keep their names.
  for (const name of [
    "list_agents",
    "list_projects",
    "create_agent",
    "send_agent",
    "read_agent",
    "wait_agent",
    "delete_agent",
  ]) {
    expect(names).toContain(name)
  }
  for (const one of personActions) expect(names).toContain(chatToolName(one.name))
  for (const one of [...tools, ...chat]) {
    expect(one.inputSchema).toMatchObject({ type: "object", additionalProperties: false })
    expect(one.description.length).toBeGreaterThan(10)
  }
})

// ---- a bot's own tools ----------------------------------------------------------

test("every action is classified for bots, so none becomes a bot's by accident", async () => {
  const { actions } = await world()
  const missing = actions.map((one) => one.name).filter((name) => botAccess[name] === undefined)
  expect(missing).toEqual([])
  // Nothing that changes settings, other bots or secrets is a bot's.
  for (const name of [
    "set_bot_env",
    "reveal_bot_env",
    "update_bot",
    "delete_bot",
    "set_profile",
    "update_access",
    "update_providers",
    "update_naming",
    "create_browser",
  ]) {
    expect(botAccess[name]).toBe("admin")
  }
})

test("a bot's tools are the agent tools, itself, and only its granted browsers", async () => {
  const { actions, tool, deps } = await world()
  const folder = await mkdtemp(join(tmpdir(), "lasso-bot-tools-"))
  await tool("create_bot", { name: "jess", folder, autostart: false })
  await tool("create_bot", { name: "other", folder, autostart: false })
  await tool("create_browser", {
    id: "mine",
    name: "mine",
    kind: "remote",
    cdpUrl: "http://127.0.0.1:9",
    grants: ["jess"],
  })
  await tool("create_browser", {
    id: "theirs",
    name: "theirs",
    kind: "remote",
    cdpUrl: "http://127.0.0.1:9",
    grants: ["other"],
  })
  const browsers = deps.browsers
  if (!browsers) throw new Error("no browsers")
  const tools = botTools(actions, "jess", {
    store: browsers.store,
    tokens: browsers.tokens,
    baseFor: async () => "http://127.0.0.1:8397",
  })
  expect(tools.map((one) => one.name).toSorted()).toEqual(
    [
      "browser_address",
      "delete_agent",
      "create_agent",
      "get_bot",
      "list_agents",
      "list_bot_connections",
      "list_bot_env",
      "list_bot_mcp_servers",
      "list_bot_skills",
      "list_branches",
      "branch_status",
      "list_browsers",
      "list_harnesses",
      "list_omp_models",
      "list_projects",
      "read_agent",
      "send_agent",
      "wait_agent",
    ].toSorted(),
  )
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const answer = (await handleRpc(
      { id: 1, method: "tools/call", params: { name, arguments: args } },
      tools,
    )) as { result: { content: Array<{ text: string }>; isError?: boolean } }
    return { text: answer.result.content[0]?.text ?? "", error: answer.result.isError === true }
  }
  // Itself, whatever name it passes.
  const self = JSON.parse((await call("get_bot", { name: "other" })).text)
  expect(self.name ?? self.bot?.name).toBe("jess")
  const schema = tools.find((one) => one.name === "get_bot")?.inputSchema as {
    properties: object
  }
  expect(Object.keys(schema.properties)).not.toContain("name")
  // Its browsers only, by id and name; another bot's is refused.
  expect(JSON.parse((await call("list_browsers")).text)).toEqual({
    browsers: [{ id: "mine", name: "mine" }],
  })
  const address = JSON.parse((await call("browser_address", { id: "mine" })).text).url as string
  expect(address.startsWith("http://127.0.0.1:8397/cdp/b/mine/bot-jess.")).toBe(true)
  expect((await call("browser_address", { id: "theirs" })).error).toBe(true)
})

test("/bot-mcp answers only a token lasso gave, as that token's bot", async () => {
  const { actions } = await world()
  const tokens = new BotToolTokens(await database())
  const jess = await tokens.keep("jess")
  expect(await tokens.keep("jess", jess)).toBe(jess)
  const other = await tokens.keep("other")
  const seen: Array<string> = []
  const ask = (authorization?: string) =>
    serveBotTools(
      new Request("http://127.0.0.1:8397/bot-mcp", {
        method: "POST",
        headers: authorization ? { authorization } : {},
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      tokens,
      (name) => name !== "gone",
      (bot) => {
        seen.push(bot)
        return botTools(actions, bot)
      },
    )
  expect((await ask()).status).toBe(401)
  expect((await ask("Bearer lbt_wrong")).status).toBe(401)
  expect((await ask(`Bearer ${jess.slice(0, -2)}xx`)).status).toBe(401)
  expect((await ask(`Bearer ${jess}`)).status).toBe(200)
  expect((await ask(`Bearer ${other}`)).status).toBe(200)
  // Each token acts as its own bot only.
  expect(seen).toEqual(["jess", "other"])
  // A new token replaces the old; a deleted bot's token answers nothing.
  const fresh = await tokens.keep("jess", "lbt_not-held")
  expect((await ask(`Bearer ${jess}`)).status).toBe(401)
  expect((await ask(`Bearer ${fresh}`)).status).toBe(200)
  const gone = await tokens.keep("gone")
  expect((await ask(`Bearer ${gone}`)).status).toBe(401)
})

test("each route is one action, and its path parameters are its arguments", async () => {
  const { actions } = await world()
  const routes = actions.map((one) => `${one.method} ${one.path.replace(/:[a-z]+/g, ":")}`)
  expect(new Set(routes).size).toBe(routes.length)
  for (const one of actions as ReadonlyArray<LassoAction>) {
    const params = one.path.split("/").filter((part) => part.startsWith(":"))
    const schema = actionTools([one])[0]?.inputSchema as { properties?: object } | undefined
    const properties = Object.keys(schema?.properties ?? {})
    for (const param of params) expect(properties).toContain(param.slice(1))
  }
})

test("no /api route is served by hand: each is an action, chat's, or named in notActions", async () => {
  const exempt = new Set(notActions.map((one) => one.path))
  const sources = ["main.ts", "api.ts"].map((file) =>
    readFile(join(import.meta.dir, "../src", file), "utf8"),
  )
  for (const source of await Promise.all(sources)) {
    for (const [, path] of source.matchAll(/["'`]\/api\/([^"'`?]*)["'`]/g)) {
      const clean = (path ?? "").replace(/\/$/, "")
      // "" is the dispatcher; chat's People API is its own table of actions.
      if (clean === "" || clean === "chat") continue
      expect({ path: clean, exempt: exempt.has(clean) }).toEqual({ path: clean, exempt: true })
    }
  }
  // Chat's People API serves only actions, except the routes named here.
  const app = await readFile(join(import.meta.dir, "../../chat/server/src/app.ts"), "utf8")
  const person = app.slice(
    app.indexOf("async function personRoute"),
    app.indexOf("function stream("),
  )
  for (const [, segment] of person.matchAll(/a === "([a-z_]+)"/g)) {
    expect(exempt.has(`chat/${segment}`)).toBe(true)
  }
})

// ---- the same action, as a route and as a tool --------------------------------

test("omp resolves its own preset while the overlay carries only plan mode", async () => {
  const { tool, runs } = await world()
  const home = mkdtempSync(join(tmpdir(), "lasso-omp-home-"))
  const was = process.env.HOME
  process.env.HOME = home
  try {
    mkdirSync(join(home, ".omp", "agent"), { recursive: true })
    const config = `modelRoles:
  default: a/one
  vision: b/eyes
modelPresets:
  cyber:
    modelRoles:
      default: "c/abl:high"
      slow: "@task"
    defaultThinkingLevel: high
`
    writeFileSync(join(home, ".omp", "agent", "config.yml"), config)
    const made = await tool("create_agent", {
      project: "lasso",
      prompt: "go",
      checkout: "none",
      harness: "omp",
      preset: "cyber",
      planMode: true,
    })
    expect(made.error).toBeFalsy()
    const argv = runs[0]?.argv as Array<string>
    expect(argv.slice(0, 3)).toEqual(["omp", "--yolo", "--config"])
    expect(Bun.YAML.parse(readFileSync(argv[3]!, "utf8"))).toEqual({
      plan: { enabled: true, defaultOnStartup: true },
    })
    expect(argv.slice(4, 6)).toEqual(["--preset", "cyber"])
    expect(runs[0]).toMatchObject({ labels: { "lasso.preset": "cyber" } })
    // The person's own config is never written.
    expect(readFileSync(join(home, ".omp", "agent", "config.yml"), "utf8")).toBe(config)
    const plain = await tool("create_agent", {
      project: "lasso",
      prompt: "go",
      checkout: "none",
      harness: "omp",
    })
    expect(plain.error).toBeFalsy()
    expect(runs[1]?.argv).not.toContain("--preset")
    expect(runs[1]?.argv).not.toContain("--config")
    const missing = await tool("create_agent", {
      project: "lasso",
      prompt: "go",
      checkout: "none",
      harness: "omp",
      preset: "nope",
    })
    expect(missing.text).toContain("defined there: cyber")
    expect(runs).toHaveLength(2)
    const harnesses = await tool("list_harnesses", {})
    const omp = JSON.parse(harnesses.text).harnesses.find((one: { id: string }) => one.id === "omp")
    expect(omp.presets).toEqual(["cyber"])
  } finally {
    process.env.HOME = was
    rmSync(home, { recursive: true, force: true })
  }
  expect(
    (await tool("create_agent", { project: "lasso", prompt: "x", preset: "cyber" })).text,
  ).toContain("a model preset is omp's")
})

test("local omp agents stream on creation and resume; a remote agent never calls this machine's loopback", async () => {
  const home = mkdtempSync(join(tmpdir(), "omp-home-"))
  const was = process.env.HOME
  process.env.HOME = home
  try {
    const { tool, runs, terminals, deps } = await world({ gatewayUrl: "http://127.0.0.1:8290/llm" })
    const launch = { harness: "omp", checkout: "none", cwd: "/work", prompt: "hi" }
    await tool("create_agent", launch)
    const active = runs[0]!
    expect(active).toMatchObject({
      labels: { "lasso.ompStream": "1" },
      env: { LASSO_URL: "http://127.0.0.1:8290" },
    })
    const argv = active.argv as string[]
    expect(argv).toContain("--extension")
    expect(statSync(argv[argv.indexOf("--extension") + 1]!).isFile()).toBe(true)
    await tool("create_agent", { ...launch, host: "mini" })
    expect(runs[1]?.argv).toEqual(["omp", "--yolo", "--", "hi"])
    expect(runs[1]?.labels).not.toHaveProperty("lasso.ompStream")
    const ended = terminal("t5", { live: false, labels: active.labels as Record<string, string> })
    terminals.push(ended)
    await tool("resume_agent", { agent: "t5" })
    expect(runs[2]?.argv).toContain("--extension")
    expect(runs[2]?.argv).toContain("--continue")
    const path = join(home, ".omp/agent/sessions/-scratch/first.jsonl")
    const parked = (await deps.parked.park(ended, {
      path,
      machine: null,
      kind: "omp",
      id: "first",
    }))!
    expect((await deps.parked.sessionOf(parked.id))?.kind).toBe("omp")
    await tool("resume_archived", { id: String(parked.id), message: "again" })
    const resumed = runs[3]?.argv as string[]
    expect(resumed[0]).toBe("omp")
    expect(resumed).toContain("--extension")
    expect(resumed.slice(-4)).toEqual(["--resume", path, "--", "again"])
  } finally {
    process.env.HOME = was
    rmSync(home, { recursive: true, force: true })
  }
})

test("a pasted profile token reaches the session but neither HTTP nor MCP reads", async () => {
  const { http, tool, runs } = await world()
  const profile = { baseUrl: "https://llm.example.org", model: "first" }
  const saved = await http("PUT", "profiles/office", {
    ...profile,
    authTokenValue: "test-credential",
  })
  expect(saved.status).toBe(200)
  expect(saved.json).toMatchObject({ authTokenSet: true, authToken: "" })
  expect(JSON.stringify(saved.json)).not.toContain("test-credential")
  expect((await tool("list_profiles")).text).not.toContain("test-credential")
  await http("PUT", "profiles/office", { ...profile, model: "second" })
  const started = await http("POST", "agents", { cwd: "/work", profile: "office", prompt: "" })
  expect(started.status).toBe(200)
  expect(runs[0]).toMatchObject({
    env: { ANTHROPIC_MODEL: "second", ANTHROPIC_AUTH_TOKEN: "test-credential" },
  })
})

test("a model picked from the pool runs on lasso's gateway; aliases, custom ids and profiles stay off it", async () => {
  const { tool, runs, deps } = await world({ gatewayUrl: "http://127.0.0.1:8290/llm" })
  await saveProviders(deps.store, [
    {
      name: "refuseless",
      baseUrl: "http://127.0.0.1:9",
      api: "openai-chat",
      key: "env:REFUSELESS_KEY",
      models: [{ id: "glm-5" }, { id: "kimi-k3" }],
    },
  ])
  const launch = { project: "lasso", prompt: "go", checkout: "none" }
  const picked = await tool("create_agent", { ...launch, model: "refuseless/glm-5" })
  expect(picked.error).toBeFalsy()
  const first = runs[0] as {
    argv: Array<string>
    env: Record<string, string>
    labels: Record<string, string>
  }
  expect(first.argv).toEqual([
    "claude",
    "--permission-mode",
    "bypassPermissions",
    "--model",
    "refuseless/glm-5",
    "go",
  ])
  expect(first.env).toMatchObject({
    ANTHROPIC_BASE_URL: "http://127.0.0.1:8290/llm",
    ANTHROPIC_AUTH_TOKEN: "lasso-gateway",
    ANTHROPIC_MODEL: "refuseless/glm-5",
    ANTHROPIC_DEFAULT_OPUS_MODEL: "refuseless/glm-5",
    ANTHROPIC_DEFAULT_SONNET_MODEL: "refuseless/glm-5",
    ANTHROPIC_DEFAULT_HAIKU_MODEL: "refuseless/glm-5",
    CLAUDE_CODE_SUBAGENT_MODEL: "refuseless/glm-5",
  })
  expect(first.labels).toMatchObject({
    "lasso.model": "refuseless/glm-5",
    "lasso.gateway": "1",
  })
  // The subscription's models are Claude Code's own aliases, not the gateway's.
  await tool("create_agent", { ...launch, prompt: "x", model: "claude/opus" })
  const aliased = runs.at(-1) as {
    argv: Array<string>
    env: Record<string, string>
    labels: Record<string, string>
  }
  expect(aliased.argv).toEqual(["claude", "--model", "opus", "x"])
  expect(aliased.env).not.toHaveProperty("ANTHROPIC_BASE_URL")
  expect(aliased.labels).not.toHaveProperty("lasso.gateway")
  // An id no provider serves is Claude Code's own, passed on as typed.
  await tool("create_agent", { ...launch, prompt: "x", model: "openai/gpt-5" })
  const custom = runs.at(-1) as { argv: Array<string>; labels: Record<string, string> }
  expect(custom.argv).toEqual(["claude", "--model", "openai/gpt-5", "x"])
  expect(custom.labels).not.toHaveProperty("lasso.gateway")
  // A provider's model switched off, or one it does not offer, is refused, not sent to Anthropic.
  await setModelAvailable(deps.store, "refuseless/kimi-k3", false)
  expect((await tool("create_agent", { ...launch, model: "refuseless/kimi-k3" })).text).toContain(
    "switched off",
  )
  expect((await tool("create_agent", { ...launch, model: "refuseless/gpt-9" })).text).toContain(
    "not one of refuseless's models",
  )
  // The gateway is on this machine's loopback: another machine cannot run on it.
  expect(
    (await tool("create_agent", { ...launch, model: "refuseless/glm-5", machine: "mini" })).text,
  ).toContain("another machine does not reach")
  // A named profile keeps its own environment; the model is Claude Code's to pass on.
  await tool("set_profile", { name: "elsewhere", baseUrl: "http://127.0.0.1:7777", model: "m1" })
  await tool("create_agent", {
    ...launch,
    prompt: "x",
    profile: "elsewhere",
    model: "refuseless/glm-5",
  })
  const profiled = runs.at(-1) as {
    argv: Array<string>
    env: Record<string, string>
    labels: Record<string, string>
  }
  expect(profiled.argv).toEqual(["claude", "--model", "refuseless/glm-5", "x"])
  expect(profiled.env).toMatchObject({
    ANTHROPIC_BASE_URL: "http://127.0.0.1:7777",
    ANTHROPIC_MODEL: "m1",
  })
  expect(profiled.labels).toMatchObject({ "lasso.profile": "elsewhere" })
  expect(profiled.labels).not.toHaveProperty("lasso.gateway")
})

test("while lasso llm answers, a gateway session and the mod are pointed at it, still in bypass mode", async () => {
  const { tool, runs, deps } = await world({
    gatewayUrl: "http://127.0.0.1:8290/llm",
    llmService: { url: "http://127.0.0.1:8381", current: () => "http://127.0.0.1:8381" },
  })
  await saveProviders(deps.store, [
    {
      name: "refuseless",
      baseUrl: "http://127.0.0.1:9",
      api: "openai-chat",
      key: "env:REFUSELESS_KEY",
      models: [{ id: "glm-5" }],
    },
  ])
  await tool("create_agent", {
    project: "lasso",
    prompt: "go",
    checkout: "none",
    model: "refuseless/glm-5",
  })
  const run = runs[0] as { argv: Array<string>; env: Record<string, string> }
  expect(run.env).toMatchObject({
    ANTHROPIC_BASE_URL: "http://127.0.0.1:8381/llm",
    LASSO_URL: "http://127.0.0.1:8290",
    LASSO_LLM_URL: "http://127.0.0.1:8381",
  })
  expect(run.argv.slice(0, 3)).toEqual(["claude", "--permission-mode", "bypassPermissions"])
})

test("a resume keeps a picked model on lasso's gateway after the pool changes, archived or not", async () => {
  const { tool, runs, terminals, deps } = await world({ gatewayUrl: "http://127.0.0.1:8290/llm" })
  await saveProviders(deps.store, [
    {
      name: "refuseless",
      baseUrl: "http://127.0.0.1:9",
      api: "openai-chat",
      key: "env:REFUSELESS_KEY",
      models: [{ id: "glm-5" }],
    },
  ])
  await tool("create_agent", {
    project: "lasso",
    prompt: "go",
    checkout: "none",
    model: "refuseless/glm-5",
  })
  const first = runs[0] as { labels: Record<string, string> }
  // The provider is removed afterwards. Its model is no longer in the pool, and a
  // resume neither switches it to the subscription nor forgets the gateway.
  await saveProviders(deps.store, [])
  const ended = terminal("t5", { live: false, labels: first.labels })
  terminals.push(ended)
  expect((await tool("resume_agent", { agent: "t5" })).error).toBeFalsy()
  const resumed = runs.at(-1) as {
    argv: Array<string>
    env: Record<string, string>
    labels: Record<string, string>
  }
  expect(resumed.argv).toEqual([
    "claude",
    "--permission-mode",
    "bypassPermissions",
    "--model",
    "refuseless/glm-5",
    "--continue",
  ])
  expect(resumed.env).toMatchObject({
    ANTHROPIC_BASE_URL: "http://127.0.0.1:8290/llm",
    ANTHROPIC_AUTH_TOKEN: "lasso-gateway",
    ANTHROPIC_MODEL: "refuseless/glm-5",
    CLAUDE_CODE_SUBAGENT_MODEL: "refuseless/glm-5",
  })
  expect(resumed.labels).toMatchObject({ "lasso.gateway": "1", "lasso.model": "refuseless/glm-5" })
  // Archived is the same: its model, on the gateway, again.
  const parked = (await deps.parked.park(ended, {
    id: "abc",
    path: "/tmp/abc.jsonl",
    machine: null,
  }))!
  expect((await tool("resume_archived", { id: String(parked.id), message: "again" })).error).toBe(
    false,
  )
  const archived = runs.at(-1) as { argv: Array<string>; env: Record<string, string> }
  expect(archived.argv).toEqual([
    "claude",
    "--permission-mode",
    "bypassPermissions",
    "--resume",
    "abc",
    "again",
  ])
  expect(archived.env).toMatchObject({
    ANTHROPIC_BASE_URL: "http://127.0.0.1:8290/llm",
    ANTHROPIC_AUTH_TOKEN: "lasso-gateway",
    ANTHROPIC_MODEL: "refuseless/glm-5",
  })
})

test("a gateway session on a translated model starts in bypass permissions mode", async () => {
  const { tool, runs, terminals, deps } = await world({ gatewayUrl: "http://127.0.0.1:8290/llm" })
  await saveProviders(deps.store, [
    {
      name: "refuseless",
      baseUrl: "http://127.0.0.1:9",
      api: "openai-chat",
      key: "env:REFUSELESS_KEY",
      models: [{ id: "glm-5" }],
    },
    {
      name: "relay",
      baseUrl: "http://127.0.0.1:10",
      api: "anthropic",
      key: "env:RELAY_KEY",
      models: [{ id: "claude-sonnet-5" }],
    },
  ])
  const launch = { project: "lasso", prompt: "go", checkout: "none" }
  type Run = { argv: Array<string>; labels: Record<string, string> }
  const bypass = ["--permission-mode", "bypassPermissions"]
  await tool("create_agent", { ...launch, model: "refuseless/glm-5" })
  const made = runs.at(-1) as Run
  expect(made.argv).toEqual(["claude", ...bypass, "--model", "refuseless/glm-5", "go"])
  // Plan mode keeps its own mode, which may exit into bypass.
  await tool("create_agent", { ...launch, model: "refuseless/glm-5", planMode: true })
  const planned = runs.at(-1) as Run
  expect(planned.argv.filter((one) => one === "--permission-mode")).toHaveLength(1)
  expect(planned.argv).toContain("plan")
  // A model passed through to an Anthropic-format provider carries auto mode's check itself.
  await tool("create_agent", { ...launch, model: "relay/claude-sonnet-5" })
  expect((runs.at(-1) as Run).argv).toEqual(["claude", "--model", "relay/claude-sonnet-5", "go"])
  // A resume, and an archived resume, start in it again.
  const ended = terminal("t6", { live: false, labels: made.labels })
  terminals.push(ended)
  expect((await tool("resume_agent", { agent: "t6" })).error).toBeFalsy()
  expect((runs.at(-1) as Run).argv).toEqual([
    "claude",
    ...bypass,
    "--model",
    "refuseless/glm-5",
    "--continue",
  ])
  const parked = (await deps.parked.park(ended, {
    id: "abc",
    path: "/tmp/abc.jsonl",
    machine: null,
  }))!
  expect((await tool("resume_archived", { id: String(parked.id), message: "again" })).error).toBe(
    false,
  )
  expect((runs.at(-1) as Run).argv).toEqual(["claude", ...bypass, "--resume", "abc", "again"])
})

test("a Codex model picked from the pool runs on lasso's gateway too", async () => {
  const home = mkdtempSync(join(tmpdir(), "lasso-codex-home-"))
  const was = process.env.CODEX_HOME
  process.env.CODEX_HOME = home
  try {
    writeFileSync(
      join(home, "auth.json"),
      JSON.stringify({
        auth_mode: "chatgpt",
        tokens: { access_token: "a.b.c", refresh_token: "r", account_id: "acct" },
      }),
    )
    writeFileSync(
      join(home, "models_cache.json"),
      JSON.stringify({
        models: [
          { slug: "gpt-6.3-astra", context_window: 272000, max_context_window: 872000 },
          { slug: "gpt-5.4", priority: 2 },
        ],
      }),
    )
    const { tool, runs } = await world({ gatewayUrl: "http://127.0.0.1:8290/llm" })
    const made = await tool("create_agent", {
      project: "lasso",
      prompt: "go",
      checkout: "none",
      model: "codex/gpt-6.3-astra",
    })
    expect(made.error).toBeFalsy()
    expect(runs[0]).toMatchObject({
      argv: [
        "claude",
        "--permission-mode",
        "bypassPermissions",
        "--model",
        "codex/gpt-6.3-astra",
        "go",
      ],
      env: {
        ANTHROPIC_BASE_URL: "http://127.0.0.1:8290/llm",
        ANTHROPIC_MODEL: "codex/gpt-6.3-astra",
        CLAUDE_CODE_MAX_CONTEXT_TOKENS: "872000",
        ANTHROPIC_DEFAULT_HAIKU_MODEL: "codex/gpt-6.3-astra",
      },
      labels: { "lasso.gateway": "1", "lasso.model": "codex/gpt-6.3-astra" },
    })
  } finally {
    if (was === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = was
    rmSync(home, { recursive: true, force: true })
  }
})

test("an omp agent runs omp, labelled, with its plan-mode overlay", async () => {
  const { tool, runs } = await world()
  const home = mkdtempSync(join(tmpdir(), "lasso-omp-home-"))
  const was = process.env.HOME
  process.env.HOME = home
  try {
    const made = await tool("create_agent", {
      project: "lasso",
      prompt: "say hi",
      checkout: "none",
      harness: "omp",
      model: "@slow",
      effort: "high",
      planMode: true,
    })
    expect(made.error).toBeFalsy()
    const argv = runs[0]?.argv as Array<string>
    expect(argv.slice(0, 3)).toEqual(["omp", "--yolo", "--config"])
    expect(Bun.YAML.parse(readFileSync(argv[3]!, "utf8"))).toEqual({
      plan: { enabled: true, defaultOnStartup: true },
    })
    expect(argv.slice(4)).toEqual(["--model", "@slow", "--thinking", "high", "--", "say hi"])
    expect(runs[0]).toMatchObject({
      labels: { "lasso.harness": "omp", "lasso.model": "@slow", "lasso.effort": "high" },
      stay: true,
    })
  } finally {
    process.env.HOME = was
    rmSync(home, { recursive: true, force: true })
  }
  // A profile is Claude Code's; omp's levels are its own; omp's options are not claude's.
  const profiled = await tool("create_agent", {
    project: "lasso",
    prompt: "x",
    checkout: "none",
    harness: "omp",
    profile: "cyber",
  })
  expect(profiled.text).toContain("omp uses its own providers")
  expect(
    (await tool("create_agent", { project: "lasso", prompt: "x", harness: "omp", effort: "ultra" }))
      .text,
  ).toContain("omp's thinking levels")
  // Claude Code takes its own --model and --effort, kept on the terminal for a resume.
  const sized = await tool("create_agent", {
    project: "lasso",
    prompt: "x",
    checkout: "none",
    model: "opus",
    effort: "xhigh",
  })
  expect(sized.error).toBeFalsy()
  expect(runs.at(-1)).toMatchObject({
    argv: ["claude", "--model", "opus", "--effort", "xhigh", "x"],
    labels: { "lasso.model": "opus", "lasso.effort": "xhigh" },
  })
  expect(
    (await tool("create_agent", { project: "lasso", prompt: "x", effort: "ultra" })).text,
  ).toContain("claude's effort")
  expect(
    (await tool("create_agent", { project: "lasso", prompt: "x", model: "--dangerous" })).text,
  ).toContain("claude's model")
  // Advanced, as today's lasso: plan mode, extra flags as words before the prompt,
  // the files it was handed named after the prompt.
  const advanced = await tool("create_agent", {
    project: "lasso",
    prompt: "look",
    checkout: "none",
    planMode: true,
    extraArgs: `--add-dir "/srv/a b" --verbose`,
    attachments: ["/home/u/.lasso/uploads/dropped-files/a.png"],
  })
  expect(advanced.error).toBeFalsy()
  expect(runs.at(-1)?.argv).toEqual([
    "claude",
    "--permission-mode",
    "plan",
    "--allow-dangerously-skip-permissions",
    "--add-dir",
    "/srv/a b",
    "--verbose",
    "look\n\nAttachments (absolute paths): /home/u/.lasso/uploads/dropped-files/a.png",
  ])
  // The scheme it is created in picks Claude Code's theme for that session only:
  // on a light one lasso's look, written on its machine (light-ansi, the prompt's border in red).
  const lookHome = mkdtempSync(join(tmpdir(), "lasso-look-home-"))
  const look = join(lookHome, ".lasso/claude-look")
  process.env.HOME = lookHome
  try {
    await tool("create_agent", { project: "lasso", prompt: "y", checkout: "none", scheme: "light" })
    expect(runs.at(-1)).toMatchObject({
      argv: [
        "claude",
        "--plugin-dir",
        look,
        "--settings",
        '{"theme":"custom:lasso-look:light"}',
        "y",
      ],
      labels: { "lasso.scheme": "light" },
    })
    expect(JSON.parse(readFileSync(join(look, "themes/light.json"), "utf8"))).toEqual({
      name: "Lasso light",
      base: "light-ansi",
      overrides: { promptBorder: "ansi:red", promptBorderShimmer: "ansi:redBright" },
    })
    expect(JSON.parse(readFileSync(join(look, ".claude-plugin/plugin.json"), "utf8")).name).toBe(
      "lasso-look",
    )
    await tool("create_agent", { project: "lasso", prompt: "y", checkout: "none", scheme: "dark" })
    expect(runs.at(-1)?.argv).toEqual([
      "claude",
      "--plugin-dir",
      look,
      "--settings",
      '{"theme":"custom:lasso-look:dark"}',
      "y",
    ])
    expect(JSON.parse(readFileSync(join(look, "themes/dark.json"), "utf8"))).toEqual({
      name: "Lasso dark",
      base: "dark-ansi",
      overrides: { promptBorder: "#a23516", promptBorderShimmer: "#dc481f" },
    })
  } finally {
    process.env.HOME = was
  }
  expect(
    (await tool("create_agent", { project: "lasso", prompt: "x", extraArgs: `--x "open` })).text,
  ).toContain("not closed")
  expect(
    (await tool("create_agent", { project: "lasso", prompt: "x", attachments: ["rel/path"] })).text,
  ).toContain("absolute paths")
  expect(
    (await tool("create_agent", { project: "lasso", prompt: "x", advisor: true })).text,
  ).toContain("omp's")
  // Archive when finished: told so in its system prompt, and marked so a resume tells it again.
  const archiving = await tool("create_agent", {
    project: "lasso",
    prompt: "tidy",
    checkout: "none",
    archive_when_finished: true,
  })
  expect(archiving.error).toBeFalsy()
  expect(runs.at(-1)?.argv.slice(0, 2)).toEqual(["claude", "--append-system-prompt"])
  expect(runs.at(-1)?.argv[2]).toContain("call archive_self")
  expect(runs.at(-1)?.argv.at(-1)).toBe("tidy")
  expect(runs.at(-1)?.labels).toMatchObject({ "lasso.archive-when-finished": "1" })
  expect(
    (
      await tool("create_agent", {
        project: "lasso",
        prompt: "x",
        harness: "omp",
        archiveWhenFinished: true,
      })
    ).text,
  ).toContain("claude's")
  expect(
    (
      await tool("create_agent", {
        cwd: "/srv/x",
        prompt: "x",
        machine: "elsewhere",
        archiveWhenFinished: true,
      })
    ).text,
  ).toContain("this machine")
  // The harnesses, omp's models from this machine's config or the fallback list.
  const listed = (await tool("list_harnesses")).json() as {
    harnesses: Array<{ id: string; models: Array<string>; effortLevels: Array<string> }>
  }
  expect(listed.harnesses.map((one) => one.id)).toEqual(["claude", "omp"])
  expect(listed.harnesses[1]?.effortLevels).toContain("auto")
  expect(listed.harnesses[0]?.models).toEqual(["fable", "opus", "sonnet", "haiku"])
  expect(listed.harnesses[1]?.models.length).toBeGreaterThan(0)
  // The dialog remembers the harness and omp's picks.
  const saved = (
    await tool("set_agent_defaults", { harness: "omp", ompModel: "@slow", ompEffort: "high" })
  ).json()
  expect(saved).toMatchObject({ harness: "omp", ompModel: "@slow", ompEffort: "high" })
  expect((await tool("set_agent_defaults", { ompEffort: "ultra" })).error).toBe(true)
  expect(
    (await tool("set_agent_defaults", { claudeModel: "fable", claudeEffort: "high" })).json(),
  ).toMatchObject({ claudeModel: "fable", claudeEffort: "high" })
  expect((await tool("set_agent_defaults", { claudeEffort: "ultra" })).error).toBe(true)
  expect((await tool("set_agent_defaults", { extraArgs: "--verbose" })).json()).toMatchObject({
    extraArgs: "--verbose",
  })
  expect((await tool("set_agent_defaults", { extraArgs: `"open` })).error).toBe(true)
})

test("the agent tools keep their arguments and bounds", async () => {
  const { tool, calls, runs } = await world()
  expect(
    (await tool("create_agent", { project: "lasso", prompt: "fix it", checkout: "none" })).json(),
  ).toEqual({ address: "t9", checkout: "/p/exa/lasso" })
  expect(runs[0]).toMatchObject({ argv: ["claude", "fix it"], cwd: "/p/exa/lasso" })
  const vague = await tool("create_agent", { project: "gate", prompt: "x" })
  expect(vague).toMatchObject({ error: true })
  expect(vague.text).toContain("names 2 projects")
  expect((await tool("create_agent", { project: "missing", prompt: "x" })).error).toBe(true)
  expect((await tool("create_agent", { project: "lasso" })).error).toBe(true)
  expect((await tool("send_agent", { agent: "t1", message: "hi" })).json()).toMatchObject({
    sent: true,
    agent: "t1",
    status: "working",
  })
  expect((await tool("read_agent", { agent: "t1", lines: 9999 })).json()).toMatchObject({
    agent: "t1",
    text: "screen",
  })
  expect(calls.at(-1)).toBe('terminal.read {"terminal":"t1","lines":400}')
  expect((await tool("list_agents")).json()[0]).toMatchObject({ address: "t1", project: "lasso" })
  expect((await tool("list_projects")).json().projects.length).toBe(3)
})

test("list_branches names the current branch first, then local, then remote ones", async () => {
  const { tool } = await world()
  const repo = await mkdtemp(join(tmpdir(), "lasso-branches-"))
  const git = (...args: Array<string>) =>
    Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: repo,
    })
  git("init", "-q", "-b", "main")
  git("commit", "-q", "--allow-empty", "-m", "one")
  git("branch", "feature/x")
  git("remote", "add", "origin", "https://example.invalid/r.git")
  git("update-ref", "refs/remotes/origin/main", "HEAD")
  expect((await tool("list_branches", { project: repo })).json()).toEqual({
    current: "main",
    branches: ["main", "feature/x", "origin/main"],
  })
  expect((await tool("list_branches", { project: "/nonexistent-repo" })).error).toBe(true)
})

test("an agent started with a parent nests under that agent by lasso's label alone, on its machine", async () => {
  const { tool, runs, terminals } = await world()
  terminals.push(
    terminal("t2", { labels: { "lasso.kind": "agent", "lasso.parent": "t1" } }),
    terminal("t3", { program: "bash", labels: { "lasso.kind": "terminal" } }),
    terminal("macmini/t4"),
  )
  const made = await tool("create_agent", { cwd: "/srv/x", prompt: "help", parent: "t1" })
  expect(made.error).toBeFalsy()
  expect(runs.at(-1)?.labels).toMatchObject({ "lasso.parent": "t1" })
  // Never herdr-core's parent, which would end it with its parent.
  expect(runs.at(-1)?.parent).toBeUndefined()
  expect(runs.at(-1)?.on).toBeUndefined()
  // A child's child goes under the top-level agent: the sidebar nests one level.
  await tool("create_agent", { cwd: "/srv/x", prompt: "help", parent_agent: "t2" })
  expect(runs.at(-1)?.labels).toMatchObject({ "lasso.parent": "t1" })
  // On its parent's machine by default; machine puts it on another, still nested.
  await tool("create_agent", { cwd: "/srv/x", prompt: "help", parent: "macmini/t4" })
  expect(runs.at(-1)?.on).toBe("macmini")
  expect(runs.at(-1)?.labels).toMatchObject({ "lasso.parent": "macmini/t4" })
  await tool("create_agent", { cwd: "/srv/x", prompt: "help", parent: "t1", machine: "macmini" })
  expect(runs.at(-1)?.on).toBe("macmini")
  expect(runs.at(-1)?.labels).toMatchObject({ "lasso.parent": "t1" })
  // Only an agent takes children: not a plain terminal, not one that is gone.
  expect((await tool("create_agent", { cwd: "/srv/x", prompt: "x", parent: "t3" })).text).toContain(
    "no such agent",
  )
  expect((await tool("create_agent", { cwd: "/srv/x", prompt: "x", parent: "t99" })).error).toBe(
    true,
  )
  const listed = (await tool("list_agents")).json()
  expect(JSON.stringify(listed)).toContain('"parent":"t1"')
})

test("an agent that calls create_agent is the new one's parent unless it says otherwise", async () => {
  const { tool, runs, terminals } = await world()
  terminals.push(
    terminal("t2", { labels: { "lasso.kind": "agent", "lasso.parent": "t1" } }),
    terminal("t3", { program: "bash", labels: { "lasso.kind": "terminal" } }),
  )
  // The mod's caller is the parent by default; a nested caller's goes under its top agent.
  await tool("create_agent", { cwd: "/srv/x", prompt: "help", caller: "t1" })
  expect(runs.at(-1)?.labels).toMatchObject({ "lasso.parent": "t1" })
  await tool("create_agent", { cwd: "/srv/x", prompt: "help", caller: "t2" })
  expect(runs.at(-1)?.labels).toMatchObject({ "lasso.parent": "t1" })
  // parent: null opts out.
  await tool("create_agent", { cwd: "/srv/x", prompt: "help", caller: "t1", parent: null })
  expect(runs.at(-1)?.labels?.["lasso.parent"]).toBeUndefined()
  // A caller that is no live agent (a shell, one gone) starts one at the top, never an error.
  for (const caller of ["t3", "t99"]) {
    const made = await tool("create_agent", { cwd: "/srv/x", prompt: "help", caller })
    expect(made.error).toBeFalsy()
    expect(runs.at(-1)?.labels?.["lasso.parent"]).toBeUndefined()
  }
  // The mod names its machine: this one's hostname, or another machine herdr-core knows.
  await tool("create_agent", { cwd: "/srv/x", prompt: "help", caller: `${hostname()}/t1` })
  expect(runs.at(-1)?.labels).toMatchObject({ "lasso.parent": "t1" })
  terminals.push(terminal("macmini/t4"))
  await tool("create_agent", { cwd: "/srv/x", prompt: "help", caller: "macmini.lan/t4" })
  expect(runs.at(-1)?.labels).toMatchObject({ "lasso.parent": "macmini/t4" })
  expect(runs.at(-1)?.on).toBe("macmini")
  // A machine it does not know is never read as one of its own terminals.
  await tool("create_agent", { cwd: "/srv/x", prompt: "help", caller: "elsewhere/t1" })
  expect(runs.at(-1)?.labels?.["lasso.parent"]).toBeUndefined()
  // Without the mod's caller nothing changes: the top level.
  await tool("create_agent", { cwd: "/srv/x", prompt: "help" })
  expect(runs.at(-1)?.labels?.["lasso.parent"]).toBeUndefined()
})

// ---- forks ----------------------------------------------------------------------

/** A world whose transcripts know each terminal's session, by address. */
const forkWorld = (sessions: Record<string, Record<string, unknown>>) =>
  world({
    terminals: {
      transcripts: { session: async (address: string) => sessions[address] },
    } as unknown as ApiDeps["terminals"],
  })

test("a Claude Code fork resumes its parent's session under a new id, nested under it, in its folder", async () => {
  const { tool, runs, terminals } = await forkWorld({
    t1: { id: "s-parent", path: "/h/.claude/projects/-p-exa-lasso/s-parent.jsonl", machine: null },
  })
  terminals[0] = terminal("t1", {
    title: "the parent",
    labels: {
      "lasso.kind": "agent",
      "lasso.project": "lasso",
      "lasso.model": "opus",
      "lasso.effort": "high",
    },
  })
  const made = await tool("create_agent", { fork: true, caller: "t1", prompt: "go on" })
  expect(made.error).toBe(false)
  const run = runs.at(-1)!
  const argv = run.argv as string[]
  const at = argv.indexOf("--resume")
  expect(argv.slice(at, at + 4)).toEqual(["--resume", "s-parent", "--fork-session", "--session-id"])
  const own = argv[at + 4]!
  expect(own).toMatch(/^[0-9a-f-]{36}$/)
  // Its parent's model and effort, its folder, nested under it, and what it was forked from.
  expect(argv.slice(0, 5)).toEqual(["claude", "--model", "opus", "--effort", "high"])
  expect(run.cwd).toBe("/p/exa/lasso")
  expect(run.on).toBeUndefined()
  expect(run.labels).toMatchObject({
    "lasso.parent": "t1",
    "lasso.forkOf": "s-parent",
    "lasso.forkFrom": "t1",
    "lasso.forkSession": own,
  })
  // Its first turn says it is a fork, then the prompt.
  const told = argv.at(-1)!
  expect(told.startsWith("[lasso] You are a fork.")).toBe(true)
  expect(told).toContain('"the parent" (t1)')
  expect(told.endsWith("\n\ngo on")).toBe(true)
  // A folder given wins; parent names the source as well as the nest.
  await tool("create_agent", { fork: true, parent: "t1", cwd: "/srv/x", model: "sonnet" })
  expect(runs.at(-1)?.cwd).toBe("/srv/x")
  const given = runs.at(-1)!.argv as string[]
  expect(given.slice(0, 3)).toEqual(["claude", "--model", "sonnet"])
  // No prompt: its first turn is the note alone, so the fork has a session of its own at once.
  expect(given.at(-1)).toContain("wait for your task")
  // parent: null forks the caller and nests nowhere.
  await tool("create_agent", { fork: true, caller: "t1", parent: null, prompt: "x" })
  expect(runs.at(-1)?.labels?.["lasso.parent"]).toBeUndefined()
  expect(runs.at(-1)?.labels).toMatchObject({ "lasso.forkOf": "s-parent" })
  // A child's fork is of the child's session, nested under the top-level agent.
  terminals.push(terminal("t2", { labels: { "lasso.kind": "agent", "lasso.parent": "t1" } }))
  const child = await forkWorld({ t2: { id: "s-child", path: "/h/c.jsonl", machine: null } })
  child.terminals.push(...terminals.slice(1))
  await child.tool("create_agent", { fork: true, caller: "t2", prompt: "x" })
  expect(child.runs.at(-1)?.argv).toContain("s-child")
  expect(child.runs.at(-1)?.labels).toMatchObject({ "lasso.parent": "t1", "lasso.forkFrom": "t2" })
  // get_agent and list_agents say what it was forked from.
  terminals.push(terminal("t3", { labels: run.labels as Record<string, string> }))
  const listed = (await tool("list_agents")).json() as Array<Record<string, unknown>>
  expect(listed.find((one) => one.address === "t3")).toMatchObject({
    parent: "t1",
    parent_bot: null,
    fork: { session: "s-parent", from: "t1", own_session: own },
  })
  expect(listed.find((one) => one.address === "t1")).toMatchObject({ fork: null })
})

test("an omp fork copies its parent's session file with --fork, on the parent's machine", async () => {
  const path = "/home/u/.omp/agent/sessions/--srv-x--/2026-12-15_abc.jsonl"
  const { tool, runs, terminals } = await forkWorld({
    "macmini/t4": { id: "2026-12-15_abc", path, machine: "macmini", kind: "omp" },
  })
  terminals.push(
    terminal("macmini/t4", {
      program: "omp",
      cwd: "/srv/x",
      labels: {
        "lasso.kind": "agent",
        "lasso.harness": "omp",
        "lasso.model": "@slow",
        "lasso.screen": "screen-a",
        "lasso.scheme": "light",
      },
    }),
  )
  const made = await tool("create_agent", { fork: true, parent: "macmini/t4", prompt: "go" })
  expect(made.error).toBe(false)
  const run = runs.at(-1)!
  const argv = run.argv as string[]
  expect(argv.slice(0, 4)).toEqual(["omp", "--yolo", "--model", "@slow"])
  expect(argv.slice(-4, -1)).toEqual(["--fork", path, "--"])
  expect(argv).not.toContain("--resume")
  expect(argv.at(-1)?.startsWith("[lasso] You are a fork.")).toBe(true)
  expect(run.on).toBe("macmini")
  expect(run.cwd).toBe("/srv/x")
  expect(run.labels).toMatchObject({
    "lasso.harness": "omp",
    "lasso.parent": "macmini/t4",
    "lasso.forkOf": "2026-12-15_abc",
    "lasso.forkFrom": "macmini/t4",
    "lasso.screen": "screen-a",
    "lasso.scheme": "light",
  })
  // omp names its own session: lasso records none for it.
  expect(run.labels).not.toHaveProperty("lasso.forkSession")
  // The harness is the session's: another is refused, as is another machine.
  expect(
    (await tool("create_agent", { fork: true, parent: "macmini/t4", harness: "claude" })).text,
  ).toContain("parent's harness, omp")
  expect(
    (await tool("create_agent", { fork: true, parent: "macmini/t4", machine: "elsewhere" })).text,
  ).toContain("parent's machine")
})

test("a fork is refused when there is no session to fork, never started fresh", async () => {
  const { tool, runs, terminals } = await forkWorld({})
  terminals.push(
    terminal("t3", { program: "bash", labels: { "lasso.kind": "terminal" } }),
    terminal("t6", {
      program: "lasso",
      labels: { "lasso.kind": "agent", "lasso.harness": "claude-sdk", "lasso.sdk": "x" },
    }),
  )
  const before = runs.length
  // No parent and no caller; a shell; an API-credits agent; one whose session lasso cannot find.
  expect((await tool("create_agent", { fork: true, prompt: "x" })).text).toContain("name the agent")
  expect((await tool("create_agent", { fork: true, parent: "t3" })).text).toContain(
    "only an agent or a bot",
  )
  expect((await tool("create_agent", { fork: true, parent: "t6" })).text).toContain("API-credits")
  expect((await tool("create_agent", { fork: true, caller: "t1" })).text).toContain(
    "cannot find the session",
  )
  expect(runs.length).toBe(before)
})

test("a bot's fork nests under the bot by name; a bot's plain create_agent stays at the top", async () => {
  const { tool, runs, terminals } = await forkWorld({
    t7: { id: "s-bot", path: "/h/.claude/projects/-bots-stub/s-bot.jsonl", machine: null },
    t8: { id: "s-kid", path: "/h/k.jsonl", machine: null },
  })
  const folder = await mkdtemp(join(tmpdir(), "lasso-bot-fork-"))
  await tool("create_bot", { name: "stub", folder, autostart: false })
  terminals.push(
    terminal("t7", { cwd: folder, labels: { "lasso.kind": "bot", "lasso.bot": "stub" } }),
  )
  writeFileSync(
    join(folder, ".mcp.json"),
    JSON.stringify({ mcpServers: { "lasso-chat": { type: "http", url: "http://x" }, mail: {} } }),
  )
  await tool("create_agent", { fork: true, caller: "t7", prompt: "x" })
  const run = runs.at(-1)!
  expect(run.cwd).toBe(folder)
  expect(run.argv).toContain("s-bot")
  // In the bot's folder its own servers are off for the fork: it is an agent, not the bot.
  const argv = run.argv as string[]
  const settings = JSON.parse(argv[argv.indexOf("--settings") + 1]!)
  expect(settings.disabledMcpjsonServers).toEqual(
    Object.keys(JSON.parse(readFileSync(join(folder, ".mcp.json"), "utf8")).mcpServers),
  )
  expect(run.labels).toMatchObject({ "lasso.parent": "bot:stub", "lasso.forkFrom": "t7" })
  // Named by the bot's name, as parent, a child (fork or not) goes under it too.
  await tool("create_agent", { cwd: "/srv/x", prompt: "x", parent: "stub" })
  expect(runs.at(-1)?.labels).toMatchObject({ "lasso.parent": "bot:stub" })
  // Elsewhere nothing is turned off.
  await tool("create_agent", { fork: true, caller: "t7", cwd: "/srv/x", prompt: "x" })
  expect(runs.at(-1)?.argv).not.toContain("--settings")
  // A bot forks only itself and its own agents, never another bot or anyone's agent.
  await tool("create_bot", { name: "other", folder, autostart: false })
  terminals.push(
    terminal("t9", { cwd: folder, labels: { "lasso.kind": "bot", "lasso.bot": "other" } }),
  )
  const before = runs.length
  for (const parent of ["other", "t1"]) {
    const refused = await gatewayContext.run({ user: "local-owner", principal: "bot:stub" }, () =>
      tool("create_agent", { fork: true, parent, prompt: "x" }),
    )
    expect(refused.text).toContain("forks only itself")
  }
  expect(runs.length).toBe(before)
  await gatewayContext.run({ user: "local-owner", principal: "bot:stub" }, () =>
    tool("create_agent", { fork: true, parent: "stub", prompt: "x" }),
  )
  expect(runs.length).toBe(before + 1)
  // A bot calling create_agent without fork starts one at the top, as before.
  await tool("create_agent", { cwd: "/srv/x", prompt: "x", caller: "t7" })
  expect(runs.at(-1)?.labels?.["lasso.parent"]).toBeUndefined()
  // The bot's agents' own children and forks go under the bot as well.
  terminals.push(terminal("t8", { labels: { "lasso.kind": "agent", "lasso.parent": "bot:stub" } }))
  await tool("create_agent", { fork: true, caller: "t8", prompt: "x" })
  expect(runs.at(-1)?.labels).toMatchObject({ "lasso.parent": "bot:stub", "lasso.forkOf": "s-kid" })
  await tool("create_agent", { cwd: "/srv/x", prompt: "x", caller: "t8" })
  expect(runs.at(-1)?.labels).toMatchObject({ "lasso.parent": "bot:stub" })
  const listed = (await tool("list_agents")).json() as Array<Record<string, unknown>>
  expect(listed.find((one) => one.address === "t8")).toMatchObject({
    parent: "bot:stub",
    parent_bot: "stub",
  })
})

test("a Claude Code agent here starts with the lasso mod first; omp does not", async () => {
  const { tool, runs } = await world({ agentMod: async () => "/opt/lasso-mod" })
  await tool("create_agent", { project: "lasso", prompt: "x", checkout: "none" })
  expect(runs.at(-1)?.argv).toEqual(["claude", "--plugin-dir", "/opt/lasso-mod", "x"])
  await tool("create_agent", { project: "lasso", prompt: "x", checkout: "none", harness: "omp" })
  expect(runs.at(-1)?.argv).not.toContain("--plugin-dir")
})

test("create, fork and both resumes check the mod with the launch folder and profile config", async () => {
  const checked: unknown[] = []
  const { tool, runs, terminals, deps } = await world({
    terminals: {
      transcripts: { session: async () => ({ id: "own", path: "/own.jsonl", machine: "mini" }) },
    } as unknown as ApiDeps["terminals"],
    agentMod: async (machine, session) => {
      checked.push({ machine, ...session })
      return "/remote/mod"
    },
  })
  const configDir = "/config/custom"
  const env = { CLAUDE_CONFIG_DIR: configDir }
  expect(
    (await tool("set_profile", { name: "custom", baseUrl: "", model: "opus", env })).error,
  ).toBe(false)
  await tool("create_agent", {
    host: "mini",
    cwd: "/work",
    checkout: "none",
    prompt: "hi",
    profile: "custom",
  })
  const labels = { "lasso.kind": "agent", "lasso.profile": "custom" }
  terminals.push(terminal("mini/t4", { cwd: "/parent", labels }))
  await tool("create_agent", { fork: true, parent: "mini/t4", cwd: "/fork", prompt: "go" })
  const ended = terminal("mini/t5", { live: false, cwd: "/finished", labels })
  terminals.push(ended)
  await tool("resume_agent", { agent: ended.address })
  const parked = (await deps.parked.park({ ...ended, cwd: "/archived" }))!
  await tool("resume_archived", { id: String(parked.id) })
  expect(checked).toEqual(
    ["/work", "/fork", "/finished", "/archived"].map((cwd) => ({
      machine: "mini",
      cwd,
      configDir,
    })),
  )
  expect(runs).toHaveLength(4)
  for (const run of runs) {
    expect(run.on).toBe("mini")
    expect(run.env).toMatchObject(env)
    expect((run.argv as string[]).slice(0, 3)).toEqual(["claude", "--plugin-dir", "/remote/mod"])
  }
})

test("with Claude Code's home given, its theme follows lasso's: agents, the reported scheme, and launch mode", async () => {
  const claudeHome = mkdtempSync(join(tmpdir(), "lasso-claude-home-"))
  writeFileSync(join(claudeHome, "settings.json"), JSON.stringify({ theme: "custom:mine" }))
  const { tool, runs } = await world({ claudeHome })
  const themeFile = () =>
    JSON.parse(readFileSync(join(claudeHome, "themes", "lasso.json"), "utf8")) as { base: string }
  const globalTheme = () =>
    (JSON.parse(readFileSync(join(claudeHome, "settings.json"), "utf8")) as { theme?: string })
      .theme
  // Follow, the default: lasso's theme, whatever the scheme it is created in.
  await tool("create_agent", { project: "lasso", prompt: "y", checkout: "none", scheme: "light" })
  expect(runs.at(-1)?.argv).toEqual(["claude", "--settings", '{"theme":"custom:lasso"}', "y"])
  expect(themeFile().base).toBe("light-ansi")
  expect(globalTheme()).toBe("custom:lasso")
  expect((await tool("report_scheme", { scheme: "dark" })).json()).toEqual({ scheme: "dark" })
  expect(themeFile().base).toBe("dark-ansi")
  // Launch: the ANSI theme for the scheme, a claude function in its shell, the person's theme back.
  const appearance = { mode: "dark", light: "ocai", dark: "x", prefs: {}, claude: "launch" }
  expect((await tool("update_appearance", { appearance, themes: [] })).error).toBe(false)
  // The setting answers without waiting for Claude Code's files.
  await eventually(() => expect(globalTheme()).toBe("custom:mine"))
  await tool("create_agent", { project: "lasso", prompt: "y", checkout: "none", scheme: "dark" })
  const run = runs.at(-1) as { argv: Array<string>; env?: Record<string, string> }
  expect(run.argv.slice(-2)).toEqual(['{"theme":"custom:lasso-look:dark"}', "y"])
  expect(run.env?.["BASH_FUNC_claude%%"]).toContain(`'{"theme":"custom:lasso-look:dark"}'`)
  await tool("start_terminal", {})
  expect((runs.at(-1) as { env?: Record<string, string> }).env?.["BASH_FUNC_claude%%"]).toContain(
    "custom:lasso-look:dark",
  )
})

test("omp keeps both terminal palettes independent of the last screen to report", async () => {
  const claudeHome = mkdtempSync(join(tmpdir(), "lasso-claude-home-"))
  const ompHome = mkdtempSync(join(tmpdir(), "lasso-omp-agent-"))
  // Migrate the shared palette without changing unrelated settings.
  writeFileSync(
    join(ompHome, "config.yml"),
    "defaultThinkingLevel: high\r\ntodo:\r\n  enabled: true\r\ntheme:\r\n  dark: lasso\r\n  light: lasso",
  )
  const { tool, runs, terminals, deps, calls } = await world({ claudeHome, ompHome })
  const ompFile = (scheme: string) =>
    JSON.parse(readFileSync(join(ompHome, "themes", `lasso-${scheme}.json`), "utf8")) as {
      name: string
      colors: Record<string, string>
    }
  await tool("create_agent", {
    project: "lasso",
    prompt: "go",
    checkout: "none",
    harness: "omp",
    scheme: "dark",
  })
  expect(ompFile("dark").colors.text).toBe(exampleTheme.ui.text)
  expect(ompFile("dark").colors.userMessageBg).toBe(exampleTheme.ui.surfaceDim)
  expect(ompFile("light").colors.text).toBe(ocaiTheme.ui.text)
  const theme = { dark: "lasso-dark", light: "lasso-light" }
  expect(ompFile("dark").name).toBe(theme.dark)
  expect(ompFile("light").name).toBe(theme.light)
  expect(Bun.YAML.parse(readFileSync(join(ompHome, "config.yml"), "utf8"))).toEqual({
    defaultThinkingLevel: "high",
    theme,
    todo: { enabled: true },
  })
  const argv = runs.at(-1)?.argv as Array<string>
  expect(argv.slice(0, 3)).toEqual(["omp", "--yolo", "--config"])
  const palette = (args: string[]) =>
    Bun.YAML.parse(readFileSync(args[args.indexOf("--config") + 1]!, "utf8"))
  const pinned = (name: string) => ({ theme: { dark: name, light: name } })
  expect(palette(argv)).toEqual(pinned(theme.dark))
  // The shell the agent leaves behind pins omp again through lasso's shim,
  // whatever the terminal emulator answers OSC 11.
  const shellPalette = (run: Record<string, unknown>) => {
    const env = run.env as Record<string, string> | undefined
    const file = env?.["LASSO_OMP_CONFIG"]
    expect(file).toBeString()
    return Bun.YAML.parse(readFileSync(file!, "utf8"))
  }
  expect(shellPalette(runs.at(-1)!)).toEqual(pinned(theme.dark))
  await tool("create_agent", {
    project: "lasso",
    prompt: "go",
    checkout: "none",
    harness: "omp",
    scheme: "light",
  })
  expect(palette(runs.at(-1)!.argv as string[])).toEqual(pinned(theme.light))
  expect(shellPalette(runs.at(-1)!)).toEqual(pinned(theme.light))
  // A tool launch without a browser inherits the reported scheme once.
  await tool("create_agent", { project: "lasso", prompt: "go", checkout: "none", harness: "omp" })
  const light = runs.at(-1)!
  expect(light.labels).toMatchObject({ "lasso.scheme": "light" })
  expect(palette(light.argv as string[])).toEqual(pinned(theme.light))
  expect(shellPalette(light)).toEqual(pinned(theme.light))
  const lightLabels = light.labels as Record<string, string>
  expect(lightLabels["lasso.ompConfig"]).toBe(
    (light.argv as string[])[(light.argv as string[]).indexOf("--config") + 1],
  )
  expect(lightLabels["lasso.ompShellConfig"]).toBe(
    (light.env as Record<string, string>)["LASSO_OMP_CONFIG"],
  )
  terminals.push(terminal("t9", { live: true, labels: lightLabels }))
  expect(ompFile("dark").colors.text).toBe(exampleTheme.ui.text)
  await tool("report_scheme", { scheme: "dark" })
  expect(ompFile("light").colors.text).toBe(ocaiTheme.ui.text)
  expect(palette(argv)).toEqual(pinned(theme.dark))
  // A screen reporting a scheme does not repaint a terminal pinned to another.
  expect(palette(light.argv as string[])).toEqual(pinned(theme.light))
  // A fixed appearance scheme switch repaints live omp agents, their stay shell included.
  expect(
    (
      await tool("update_appearance", {
        appearance: {
          mode: "dark",
          light: "ocai",
          dark: "execution-associates",
          prefs: {},
          claude: "follow",
        },
        themes: [],
      })
    ).error,
  ).toBe(false)
  await eventually(() => {
    expect(palette(light.argv as string[])).toEqual(pinned(theme.dark))
    expect(shellPalette(light)).toEqual(pinned(theme.dark))
    expect(calls).toContain('terminal.label {"terminal":"t9","labels":{"lasso.scheme":"dark"}}')
  })
  const ended = terminal("t5", { live: false, labels: light.labels as Record<string, string> })
  terminals.push(ended)
  expect((await tool("resume_agent", { agent: "t5" })).error).toBe(false)
  expect(palette(runs.at(-1)!.argv as string[])).toEqual(pinned(theme.light))
  expect(shellPalette(runs.at(-1)!)).toEqual(pinned(theme.light))
  const parked = await deps.parked.park(ended, {
    path: join(ompHome, "sessions", "first.jsonl"),
    machine: null,
    kind: "omp",
    id: "first",
  })
  expect((await tool("resume_archived", { id: String(parked!.id) })).error).toBe(false)
  expect(palette(runs.at(-1)!.argv as string[])).toEqual(pinned(theme.light))
  expect(shellPalette(runs.at(-1)!)).toEqual(pinned(theme.light))
})

test("a screen's reported scheme repaints only the omp agents it launched", async () => {
  const claudeHome = mkdtempSync(join(tmpdir(), "lasso-claude-home-"))
  const ompHome = mkdtempSync(join(tmpdir(), "lasso-omp-agent-"))
  const { tool, runs, terminals, calls } = await world({ claudeHome, ompHome })
  await tool("create_agent", {
    project: "lasso",
    prompt: "go",
    checkout: "none",
    harness: "omp",
    scheme: "light",
    screen: "screen-a",
  })
  const run = runs.at(-1)!
  const argv = run.argv as string[]
  const palette = () => Bun.YAML.parse(readFileSync(argv[argv.indexOf("--config") + 1]!, "utf8"))
  const light = { theme: { dark: "lasso-light", light: "lasso-light" } }
  const dark = { theme: { dark: "lasso-dark", light: "lasso-dark" } }
  expect(run.labels).toMatchObject({ "lasso.screen": "screen-a", "lasso.scheme": "light" })
  expect(palette()).toEqual(light)
  terminals.push(terminal("t9", { live: true, labels: run.labels as Record<string, string> }))
  await tool("report_scheme", { scheme: "dark", screen: "screen-b" })
  expect(palette()).toEqual(light)
  await tool("report_scheme", { scheme: "dark", screen: "screen-a" })
  await eventually(() => {
    expect(palette()).toEqual(dark)
    expect(calls).toContain('terminal.label {"terminal":"t9","labels":{"lasso.scheme":"dark"}}')
  })
})

test("the new-agent defaults are one record, set field by field and per project", async () => {
  const { tool, http } = await world()
  expect((await tool("get_agent_defaults")).json()).toEqual({ projects: {}, autoTitle: true })
  const set = await tool("set_agent_defaults", {
    kind: "git",
    project: "lasso",
    for_project: "lasso",
    base: "origin/main",
    prefix: "alice/",
  })
  expect(set.json()).toEqual({
    kind: "git",
    project: "/p/exa/lasso",
    projects: { "/p/exa/lasso": { base: "origin/main", prefix: "alice" } },
  })
  // What is not given stays; null clears.
  await tool("set_agent_defaults", { for_project: "/p/exa/lasso", prefix: null })
  expect((await http("GET", "agents/defaults")).json).toEqual({
    kind: "git",
    project: "/p/exa/lasso",
    projects: { "/p/exa/lasso": { base: "origin/main" } },
    autoTitle: true,
  })
  expect((await tool("set_agent_defaults", { base: "main" })).text).toContain("for_project")
  expect((await tool("set_agent_defaults", { for_project: "lasso", base: "a..b" })).error).toBe(
    true,
  )
  expect((await tool("set_agent_defaults", { for_project: "missing", base: "main" })).error).toBe(
    true,
  )
})

test("browsers are kept as settings, and an agent started with one gets its address and a note", async () => {
  const { tool, runs } = await world()
  const made = await tool("create_browser", {
    name: "Research",
    proxy: "socks5://127.0.0.1:1080",
    grants: ["eba"],
    defaultForAgents: true,
  })
  expect(made.json()).toMatchObject({
    id: "research",
    kind: "launch",
    headless: true,
    grants: ["eba", "agents"],
    running: false,
  })
  const refused = await tool("create_browser", { name: "Auth", proxy: "socks5://u:p@host:1080" })
  expect(refused.text).toContain("local forwarder")
  expect((await tool("create_browser", { name: "Far", kind: "remote" })).text).toContain("cdpUrl")
  // No address in a listing; the admin asks for one.
  expect(JSON.stringify((await tool("list_browsers")).json())).not.toContain("/cdp/b/")
  expect((await tool("browser_address", { id: "research" })).json().url).toMatch(
    /^http:\/\/127\.0\.0\.1:8390\/cdp\/b\/research\/admin\.[A-Za-z0-9_-]{32}$/,
  )

  await tool("create_agent", { project: "lasso", prompt: "look it up", checkout: "none" })
  const started = runs.at(-1) as { argv: Array<string>; env: Record<string, string> }
  expect(started.argv.slice(0, 2)).toEqual(["claude", "--mcp-config"])
  expect(started.argv.at(-1)).toBe("look it up")
  expect(started.env.LASSO_BROWSER_URL).toMatch(/\/cdp\/b\/research\/agent-[0-9a-f]+\./)
  // null opts out; a browser not granted to agents is refused.
  await tool("create_agent", { project: "lasso", prompt: "x", checkout: "none", browser: null })
  expect((runs.at(-1) as { argv: Array<string> }).argv).toEqual(["claude", "x"])
  await tool("create_browser", { name: "Private" })
  const denied = await tool("create_agent", {
    project: "lasso",
    prompt: "x",
    checkout: "none",
    browser: "private",
  })
  expect(denied.text).toContain("not granted to agents")
  expect((await tool("update_browser", { id: "research", proxy: null })).json().proxy).toBe(null)
  expect((await tool("delete_browser", { id: "private" })).json()).toEqual({ ok: true })
})

test("an agent gets every browser granted to agents, each its own server, and the default by name", async () => {
  const { tool, runs } = await world()
  await tool("create_browser", {
    name: "Macmini",
    kind: "remote",
    cdpUrl: "http://10.0.0.2:9222",
    grants: ["agents"],
  })
  await tool("create_browser", {
    name: "Local",
    kind: "remote",
    cdpUrl: "http://127.0.0.1:9222",
    defaultForAgents: true,
  })
  await tool("create_browser", { name: "Private", kind: "remote", cdpUrl: "http://10.0.0.3:9222" })
  await tool("create_agent", { project: "lasso", prompt: "look", checkout: "none" })
  const started = runs.at(-1) as { argv: Array<string>; env: Record<string, string> }
  // The default's address for CDP clients; every granted browser as browser-<id>.
  expect(started.env.LASSO_BROWSER_URL).toMatch(/\/cdp\/b\/local\/agent-/)
  const at = started.argv.indexOf("--mcp-config")
  expect(at).toBeGreaterThan(0)
  const file = started.argv[at + 1]!
  expect(statSync(file).mode & 0o777).toBe(0o600)
  const servers = JSON.parse(readFileSync(file, "utf8")).mcpServers
  expect(Object.keys(servers)).toEqual(["browser-local", "browser-macmini"])
  expect(JSON.stringify(servers)).not.toContain("private")
  const note = started.argv[started.argv.indexOf("--append-system-prompt") + 1]!
  expect(note).toContain("local, macmini")
  expect(note).toContain("use browser-local")
  // Asked for macmini: the same set, macmini first and the default.
  await tool("create_agent", {
    project: "lasso",
    prompt: "x",
    checkout: "none",
    browser: "macmini",
  })
  const second = runs.at(-1) as { argv: Array<string>; env: Record<string, string> }
  expect(second.env.LASSO_BROWSER_URL).toMatch(/\/cdp\/b\/macmini\/agent-/)
})

test("a model profile is never a remembered default", async () => {
  const { tool } = await world()
  await tool("set_agent_defaults", { machine: "laptop", profile: "cyber" })
  const read = (await tool("get_agent_defaults")).json()
  expect(read.machine).toBe("laptop")
  expect(read.profile).toBeUndefined()
})

test("subagents, fallbacks and a model switched off, over the actions", async () => {
  const { tool, deps, http } = await world()
  const dir = mkdtempSync(join(tmpdir(), "lasso-models-"))
  process.env.LASSO_MODELS_FILE = join(dir, "models.json")
  try {
    expect((await tool("list_subagents")).json()).toEqual({ subagents: [], providers: [] })
    await tool("set_subagent", {
      name: "codex",
      model: "codex/gpt-6.2-sol",
      effort: "high",
      description: "A second opinion",
    })
    await tool("set_subagent", { name: "glm", model: "refuseless/glm-5.3-abliterated" })
    expect((await tool("set_subagent", { name: "Bad Name", model: "x/y" })).error).toBe(true)
    const file = JSON.parse(readFileSync(join(dir, "models.json"), "utf8"))
    expect(file.agents).toEqual([
      {
        name: "codex",
        model: "codex/gpt-6.2-sol",
        effort: "high",
        description: "A second opinion",
      },
      { name: "glm", model: "refuseless/glm-5.3-abliterated" },
    ])
    await tool("delete_subagent", { name: "glm" })
    expect(
      (await tool("list_subagents")).json().subagents.map((one: { name: string }) => one.name),
    ).toEqual(["codex"])
    expect((await tool("delete_subagent", { name: "glm" })).error).toBe(true)

    for (const provider of ["claude", "Bad Name"]) {
      expect((await tool("set_subagent_provider", { provider, on: true })).error).toBe(true)
    }
    const provider = {
      name: "pool",
      api: "openai-chat",
      baseUrl: "http://127.0.0.1:9",
      key: "env:POOL_KEY",
      models: [{ id: "fast" }],
    }
    await saveProviders(deps.store, [provider])
    // A provider offers its models until it is switched off.
    const generated = (await tool("list_subagents")).json()
    expect(generated).toMatchObject({
      providers: ["pool"],
      subagents: [file.agents[0], { name: "pool-fast", model: "pool/fast", provider: "pool" }],
    })
    const enabled = await http("POST", "subagents/providers", { provider: "pool", on: true })
    expect(enabled.status).toBe(200)
    expect(enabled.json).toEqual(generated)
    expect((await tool("delete_subagent", { name: "pool-fast" })).text).toContain(
      "generated from provider pool",
    )
    await saveProviders(deps.store, [{ ...provider, models: [...provider.models, { id: "new" }] }])
    await tool("set_model_available", { model: "pool/fast", available: false })
    expect((await tool("list_subagents")).json().subagents).toMatchObject([
      file.agents[0],
      { name: "pool-new", provider: "pool" },
    ])
    const override = { name: "pool-new", model: "pool/new", description: "Custom" }
    await tool("set_subagent", override)
    const explicit = [file.agents[0], override]
    expect((await tool("list_subagents")).json()).toEqual({
      providers: ["pool"],
      subagents: explicit,
    })
    expect((await tool("set_subagent_provider", { provider: "pool", on: false })).json()).toEqual({
      providers: [],
      subagents: explicit,
    })
    expect((await http("GET", "subagents")).json).toEqual({ providers: [], subagents: explicit })
    expect((await tool("set_subagent_provider", { provider: "pool", on: true })).json()).toEqual({
      providers: ["pool"],
      subagents: explicit,
    })

    const fallbacks = (await tool("get_fallbacks")).json()
    expect(fallbacks.policy.retries).toBe(2)
    const saved = (
      await tool("set_fallbacks", {
        chains: { "claude/opus": ["codex/gpt-6.2-sol"] },
        policy: { ...fallbacks.policy, afterwards: "stay" },
      })
    ).json()
    expect(saved.chains).toEqual({ "claude/opus": ["codex/gpt-6.2-sol"] })
    expect(saved.policy.afterwards).toBe("stay")
    expect(
      (await tool("set_fallbacks", { chains: { "a/b": ["a/b"] }, policy: fallbacks.policy })).error,
    ).toBe(true)

    await tool("set_model_available", { model: "claude/haiku", available: false })
    const listed = (await tool("list_providers")).json().providers
    const claude = listed.find((one: { name: string }) => one.name === "claude")
    expect(claude.models.find((one: { id: string }) => one.id === "haiku").available).toBe(false)
    expect(claude.models.find((one: { id: string }) => one.id === "opus").available).toBe(true)
  } finally {
    delete process.env.LASSO_MODELS_FILE
    rmSync(dir, { recursive: true, force: true })
  }
})

test("an API-credits agent needs the key set, runs lasso's runner in its folder, and is labelled so", async () => {
  const { tool, runs, terminals } = await world({
    agentMod: async () => "/opt/mod",
    terminals: { transcripts: { session: async () => undefined } } as ApiDeps["terminals"],
  })
  process.env.LASSO_SDK_DIR = mkdtempSync(join(tmpdir(), "lasso-sdk-actions-"))
  const refused = await tool("create_agent", {
    project: "lasso",
    prompt: "go",
    harness: "claude-sdk",
    checkout: "none",
  })
  expect(refused.text).toContain("Claude API key")
  expect((await tool("set_claude_api", { key: "op://v/item/x y" })).error).toBe(false)
  expect((await tool("set_claude_api", { key: "not a ref!" })).error).toBe(true)
  process.env.LASSO_TEST_CLAUDE_KEY = "sk-ant-test"
  await tool("set_claude_api", { key: "env:LASSO_TEST_CLAUDE_KEY" })
  expect((await tool("get_claude_api")).json()).toMatchObject({
    key: "env:LASSO_TEST_CLAUDE_KEY",
    grantUsd: 200,
    cycleDay: 3,
  })
  await tool("create_browser", { name: "sdk", grants: ["agents"] })
  const started = await tool("create_agent", {
    project: "lasso",
    prompt: "go",
    harness: "claude-sdk",
    browser: "sdk",
    model: "sonnet",
    checkout: "none",
  })
  expect(started.json()).toMatchObject({ address: "t9" })
  const run = runs.at(-1) as { argv: Array<string>; labels: Record<string, string> }
  expect(run.argv.at(-2)).toBe("sdk-run")
  expect(run.argv).not.toContain("--plugin-dir")
  const dir = run.argv.at(-1)!
  expect(JSON.parse(readFileSync(join(dir, "spec.json"), "utf8"))).toEqual({
    cwd: "/p/exa/lasso",
    prompt: "go",
    model: "sonnet",
  })
  expect(readFileSync(join(dir, "key"), "utf8")).toBe("sk-ant-test")
  expect(run.labels).toMatchObject({ "lasso.kind": "agent", "lasso.harness": "claude-sdk" })
  expect(run.labels["lasso.sdk"]).toMatch(/^[a-f0-9]{16}$/)
  expect(run.labels["lasso.browser"]).toBe("sdk")
  expect(runs.at(-1)?.env).toMatchObject({
    LASSO_BROWSER_URL: expect.stringContaining("/cdp/b/sdk/"),
  })
  terminals.push(terminal("t5", { live: false, labels: run.labels }))
  expect((await tool("resume_agent", { agent: "t5" })).error).toBe(false)
  expect((runs.at(-1)!.argv as string[]).slice(0, 3)).toEqual([
    "claude",
    "--plugin-dir",
    "/opt/mod",
  ])
  expect(runs.at(-1)?.labels).toMatchObject({ "lasso.browser": "sdk" })
  expect(runs.at(-1)?.env).toMatchObject({
    LASSO_BROWSER_URL: expect.stringContaining("/cdp/b/sdk/"),
  })
  expect(
    (
      await tool("create_agent", {
        project: "lasso",
        prompt: "go",
        harness: "claude-sdk",
        profile: "cyber",
      })
    ).error,
  ).toBe(true)
  delete process.env.LASSO_TEST_CLAUDE_KEY
})

test("a route takes the UI's names, and refuses what its schema does not", async () => {
  const { http } = await world()
  const started = await http("POST", "agents", { cwd: "/p/exa/lasso", prompt: "go" })
  expect(started).toMatchObject({ status: 200, json: { address: "t9", checkout: "/p/exa/lasso" } })
  expect((await http("POST", "agents", { cwd: "relative", prompt: "go" })).status).toBe(400)
  expect((await http("POST", "agents", { prompt: 5 })).status).toBe(400)
  expect((await http("POST", "trust", { terminal: "t1" })).status).toBe(409)
  expect((await http("GET", "changes?t=nope")).status).toBe(404)
  expect((await http("GET", "nothing-here")).status).toBe(404)
})

test("bots, their environment and their MCP servers, the same over /api and MCP", async () => {
  const { http, tool, stores } = await world()
  const folder = await mkdtemp(join(tmpdir(), "lasso-actions-"))
  await writeFile(
    join(folder, ".mcp.json"),
    JSON.stringify({
      keep: true,
      mcpServers: {
        "lasso-chat": { command: "relay", env: { LASSO_CHAT_TOKEN: "pb_secret" } },
        mine: { command: "x", env: { API_KEY: "literal-secret", MODE: "fast" } },
      },
    }),
  )
  expect((await tool("create_bot", { name: "jess", folder, autostart: false })).error).toBe(false)
  expect((await http("PATCH", "bots/jess", { model: "opus" })).json.bot).toMatchObject({
    model: "opus",
    folder,
  })
  expect((await tool("get_bot", { name: "jess" })).json().bot).toMatchObject({ held: false })

  // The environment: set over MCP, listed over HTTP, never a value but by reveal.
  await tool("set_bot_env", { name: "jess", key: "ISB_TOKEN", value: "tok" })
  expect((await http("GET", "bots/jess/env")).json).toEqual({
    env: [{ name: "ISB_TOKEN", secret: true, provider: "lasso" }],
  })
  expect((await http("GET", "bots/jess/env/ISB_TOKEN")).json).toEqual({
    name: "ISB_TOKEN",
    value: "tok",
  })
  expect(stores.get("jess")?.get("ISB_TOKEN")).toBe("tok")

  // MCP servers: a header names the store, a literal credential is refused.
  const listed = (await tool("list_bot_mcp_servers", { name: "jess" })).json().servers
  expect(JSON.stringify(listed)).not.toContain("pb_secret")
  expect(JSON.stringify(listed)).not.toContain("literal-secret")
  expect(listed.find((one: { name: string }) => one.name === "mine").env).toEqual({
    API_KEY: "(set)",
    MODE: "fast",
  })
  expect(listed.find((one: { name: string }) => one.name === "lasso-chat").managed).toBe(true)
  const isb = await http("PUT", "bots/jess/mcp/isb", {
    url: "https://isb.example/mcp",
    headers: { Authorization: "Bearer ${ISB_TOKEN}" },
  })
  expect(isb.json.server).toMatchObject({
    kind: "http",
    headers: { Authorization: "Bearer ${ISB_TOKEN}" },
  })
  expect(
    (
      await tool("set_bot_mcp_server", {
        name: "jess",
        server: "bad",
        url: "https://x.example",
        headers: { Authorization: "Bearer abc" },
      })
    ).text,
  ).toContain("looks like a credential")
  expect(
    (
      await tool("set_bot_mcp_server", {
        name: "jess",
        server: "missing",
        url: "https://x.example",
        headers: { "X-Api-Key": "${NOT_SET}" },
      })
    ).text,
  ).toContain("has no NOT_SET")
  expect(
    (await tool("set_bot_mcp_server", { name: "jess", server: "lasso-chat", command: "x" })).error,
  ).toBe(true)
  const file = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect(file.keep).toBe(true)
  expect(file.mcpServers["lasso-chat"].env.LASSO_CHAT_TOKEN).toBe("pb_secret")
  expect(file.mcpServers.isb).toEqual({
    type: "http",
    url: "https://isb.example/mcp",
    headers: { Authorization: "Bearer ${ISB_TOKEN}" },
  })
  expect((await http("DELETE", "bots/jess/mcp/isb")).status).toBe(200)
  expect((await http("DELETE", "bots/jess/mcp/isb")).status).toBe(404)
  expect((await http("DELETE", "bots/jess/env/ISB_TOKEN")).status).toBe(200)
  expect((await http("DELETE", "bots/jess")).status).toBe(200)
  expect((await http("GET", "bots/jess")).status).toBe(404)
})

test("bots list by name; pinned bots keep the person's order, the same over /api and MCP", async () => {
  const { http, tool } = await world()
  const folder = mkdtempSync(join(tmpdir(), "lasso-actions-pins-"))
  dirs.push(folder)
  for (const name of ["dee", "ada", "cy", "bea"]) {
    await tool("create_bot", { name, folder, autostart: false })
  }
  const names = async () =>
    ((await http("GET", "bots")).json.bots as Array<{ name: string }>).map((bot) => bot.name)
  expect(await names()).toEqual(["ada", "bea", "cy", "dee"])
  // Bots are no longer ordered by hand.
  expect((await http("PUT", "bot-order", { names: ["cy"] })).status).toBe(404)
  // Pins go on the end, as made.
  expect((await http("POST", "pins/bot", { name: "cy", pinned: true })).json.pins).toEqual([
    "bot:cy",
  ])
  expect((await tool("pin_bot", { name: "ada", pinned: true })).error).toBe(false)
  expect((await http("GET", "pins")).json.pins).toEqual(["bot:cy", "bot:ada"])
  // A bot that is not there is refused.
  expect((await http("POST", "pins/bot", { name: "ghost", pinned: true })).status).toBe(404)
  // A bot's key is not a terminal's.
  expect((await http("POST", "pins", { terminal: "bot:dee", pinned: true })).status).toBe(404)
  // Reordered: the keys given first, the rest after; one not pinned is passed over.
  const moved = await http("PUT", "pins", { pins: ["bot:ada", "bot:ghost"] })
  expect(moved.status).toBe(200)
  expect(moved.json.pins).toEqual(["bot:ada", "bot:cy"])
  expect((await tool("reorder_pins", { pins: ["bot:cy", "bot:ada"] })).error).toBe(false)
  expect((await http("GET", "pins")).json.pins).toEqual(["bot:cy", "bot:ada"])
  // The bots' own list is unmoved by pins.
  expect(await names()).toEqual(["ada", "bea", "cy", "dee"])
  // A deleted bot's pin drops on the next write.
  expect((await http("DELETE", "bots/cy")).status).toBe(200)
  expect((await http("POST", "pins/bot", { name: "bea", pinned: true })).json.pins).toEqual([
    "bot:ada",
    "bot:bea",
  ])
  // Unpinning one that is pinned.
  expect((await http("POST", "pins/bot", { name: "ada", pinned: false })).json.pins).toEqual([
    "bot:bea",
  ])
})

test("a bot elsewhere has its store and .mcp.json driven there, through herdr-core", async () => {
  const { tool, calls } = await world()
  const folder = mkdtempSync(join(tmpdir(), "lasso-actions-far-"))
  dirs.push(folder)
  await tool("create_bot", { name: "far", folder, machine: "box", autostart: false })
  await tool("set_bot_env", { name: "far", key: "ISB_TOKEN", value: "tok" })
  expect((await tool("list_bot_env", { name: "far" })).json().env).toEqual([
    { name: "ISB_TOKEN", secret: true, provider: "lasso" },
  ])
  await tool("set_bot_mcp_server", {
    name: "far",
    server: "isb",
    url: "http://127.0.0.1:8481/orgs/exa/mcp",
    headers: { Authorization: "Bearer ${ISB_TOKEN}" },
  })
  expect((await tool("list_bot_mcp_servers", { name: "far" })).json().servers).toMatchObject([
    { name: "isb", url: "http://127.0.0.1:8481/orgs/exa/mcp" },
  ])
  // Written on that machine, through herdr-core, and only there.
  expect(calls.some((one) => one.startsWith("machine.exec") && one.includes('"on":"box"'))).toBe(
    true,
  )
  expect(JSON.parse(readFileSync(join(folder, ".mcp.json"), "utf8")).mcpServers.isb.url).toBe(
    "http://127.0.0.1:8481/orgs/exa/mcp",
  )
})

// ---- chat's actions as tools ------------------------------------------------

test("chat's tools go through /api/chat as the administrator", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lasso-actions-chat-"))
  dirs.push(dir)
  const chat = new Chat({ db: await database(), dataDir: dir, runnerTickMs: 0 })
  chats.push(chat)
  await chat.inbox("jess")
  const tools = chatTools((request, rest) => chat.serveAdmin(request, rest))
  const call = async (name: string, args: Record<string, unknown>) => {
    const answer = (await handleRpc(
      { id: 1, method: "tools/call", params: { name: chatToolName(name), arguments: args } },
      tools,
    )) as { result: { content: Array<{ text: string }>; isError?: boolean } }
    return { text: answer.result.content[0]?.text ?? "", error: answer.result.isError === true }
  }
  const sent = await call("message_send", { bot: "jess", text: "hello", client_id: "c1" })
  expect(sent.error).toBe(false)
  const page = JSON.parse((await call("message_list", { bot: "jess", limit: "10" })).text)
  expect(page.bot).toBe("jess")
  expect(page.messages.map((one: { text: string }) => one.text)).toContain("hello")
  expect(JSON.parse((await call("job_list", { bot: "jess" })).text).jobs).toEqual([])
  const missing = await call("message_list", { bot: "nope" })
  expect(missing.error).toBe(true)
  // A conversation is a bot's: there is no tool to open another.
  expect(tools.some((one) => one.name.endsWith("thread_create"))).toBe(false)
})

test("Claude Code receives the mod on continue and on resume from Done", async () => {
  const { tool, runs, terminals, deps } = await world({ agentMod: async () => "/opt/mod" })
  const ended = terminal("t5", { live: false })
  terminals.push(ended)
  expect((await tool("resume_agent", { agent: ended.address })).error).toBe(false)
  expect(runs.at(-1)?.argv).toEqual(["claude", "--plugin-dir", "/opt/mod", "--continue"])
  const parked = (await deps.parked.park(ended, { id: "own", path: "/own.jsonl", machine: null }))!
  expect((await tool("resume_archived", { id: String(parked.id), message: "again" })).error).toBe(
    false,
  )
  expect(runs.at(-1)).toMatchObject({
    argv: ["claude", "--plugin-dir", "/opt/mod", "--resume", "own", "again"],
    env: { LASSO_SESSION: "1" },
  })
})

test("resume_agent brings a finished agent back in its folder, staying as a shell, and drops only the record", async () => {
  const w = await world()
  w.terminals.push(
    terminal("t3", {
      live: false,
      program: null,
      cwd: "/p/exa/lasso/wt",
      labels: {
        "lasso.kind": "agent",
        "lasso.title": "fix it",
        "lasso.checkout": "/p/exa/lasso/wt",
        "lasso.browser": "b1",
      },
    }),
  )
  expect((await w.http("POST", "agents/resume", { agent: "t1" })).status).toBe(409)
  const done = await w.http("POST", "agents/resume", { agent: "t3" })
  expect(done.json).toEqual({ address: "t9" })
  expect(w.runs.at(-1)).toMatchObject({
    argv: ["claude", "--continue"],
    cwd: "/p/exa/lasso/wt",
    stay: true,
    labels: { "lasso.kind": "agent", "lasso.title": "fix it", "lasso.checkout": "/p/exa/lasso/wt" },
  })
  expect(w.runs.at(-1)?.labels).not.toHaveProperty("lasso.browser")
  expect(w.calls).toContain('terminal.rm {"terminal":"t3"}')
  expect(w.calls.some((one) => one.startsWith("terminal.kill"))).toBe(false)
  w.terminals.push(terminal("t4", { live: false, labels: { "lasso.kind": "terminal" } }))
  expect((await w.http("POST", "agents/resume", { agent: "t4" })).status).toBe(400)
})

// ---- the voice workflow's names ------------------------------------------------

test("agents are found as a person names them, by today's lasso's argument names too", async () => {
  const { tool, terminals, calls } = await world()
  terminals.push(
    terminal("t2", { title: "Hello from scratch", project: "scratch" }),
    terminal("macmini/t3", { title: "Hello on the mini", labels: {} }),
    // Started outside lasso (hc run claude): no labels, still an agent by its program.
    terminal("t4", { title: "", name: "hcprobe", labels: {}, cwd: "/home/x/hc" }),
  )
  const sent = (await tool("send_agent", { to: "the hello from scratch agent", text: "hi" })).json()
  expect(sent).toMatchObject({ sent: true, agent: "t2" })
  expect(calls.at(-1)).toContain('"terminal":"t2"')
  // Two match "hello": refused with both named, until the machine says which.
  const vague = await tool("read_agent", { to: "hello" })
  expect(vague.error).toBe(true)
  expect(vague.text).toContain("t2")
  expect(vague.text).toContain("macmini/t3")
  expect((await tool("read_agent", { to: "hello", host: "macmini" })).json().agent).toBe(
    "macmini/t3",
  )
  expect((await tool("read_agent", { to: "t3", host: "macmini" })).json().agent).toBe("macmini/t3")
  const listed = (await tool("list_agents")).json() as Array<{ address: string; kind: string }>
  expect(listed.find((one) => one.address === "t4")?.kind).toBe("agent")
  expect((await tool("list_agents", { host: "macmini" })).json().length).toBe(1)
  expect((await tool("delete_agent", { agent_id: "hcprobe" })).json()).toMatchObject({
    closed: "t4",
  })
  expect(calls).toContain('terminal.kill {"terminal":"t4"}')
  expect((await tool("delete_agent", { to: "nothing like this" })).error).toBe(true)
})

test("closing a shell herdr-core removes as it dies is a close, not a 502", async () => {
  let refusal = { kind: "not_found", message: "t2 was removed" }
  const killed: Array<string> = []
  const w = await world({
    call: (async (method: string, params: Record<string, unknown>) => {
      if (method === "terminal.kill") {
        killed.push(params.terminal as string)
        throw Object.assign(new Error(refusal.message), { kind: refusal.kind })
      }
      return {}
    }) as ApiDeps["call"],
  })
  w.terminals.push(terminal("t2", { title: "shell" }))
  expect((await w.http("POST", "terminals/close", { terminal: "t2" })).status).toBe(200)
  expect(killed).toEqual(["t2"])
  // Any other refusal is still one.
  refusal = { kind: "io", message: "the socket broke" }
  expect((await w.http("POST", "terminals/close", { terminal: "t2" })).status).toBe(502)
})

test("an agent marks itself done mid-turn; another agent at work waits until it stops", async () => {
  const transcripts = { session: async () => undefined }
  const { http, calls, terminals, deps } = await world({ terminals: { transcripts } as any })
  terminals.push(
    terminal("t2", { title: "Stalwart upgrade", status: { state: "working", msg: null } as any }),
  )
  // The person's Archive on an agent still at work is refused, as before.
  expect((await http("POST", "terminals/park", { terminal: "t2" })).status).toBe(409)
  expect(await deps.parked.list()).toEqual([])
  // The agent itself is always mid-turn when it asks: it goes to Done.
  const done = await http("POST", "terminals/park", { agent: "t2", self: true })
  expect(done.status).toBe(200)
  expect(done.json.parked).toMatchObject({ title: "Stalwart upgrade", cwd: "/p/exa/lasso" })
  expect((await deps.parked.list()).map((one) => one.title)).toEqual(["Stalwart upgrade"])
  expect(calls).toContain('terminal.kill {"terminal":"t2"}')
})

test("create_agent takes host, repo and type scratch, and names a scratch folder itself", async () => {
  const { tool, runs } = await world()
  const was = process.env.HOME
  process.env.HOME = mkdtempSync(join(tmpdir(), "lasso-scratch-home-"))
  try {
    const made = (
      await tool("create_agent", { type: "scratch", host: "local", prompt: "Say hello" })
    ).json()
    expect(made.checkout).toMatch(/\/scratch\/say-hello-[a-z0-9]{1,4}$/)
    // This machine by its own name is no other machine.
    expect(runs.at(-1)?.on).toBeUndefined()
    expect(
      (await tool("create_agent", { repo: "exa/lasso", prompt: "x", checkout: "none" })).json(),
    ).toMatchObject({ checkout: "/p/exa/lasso" })
    const remote = await tool("create_agent", {
      type: "scratch",
      cwd: "hello",
      host: "macmini",
      prompt: "hi",
    })
    expect(remote.error).toBe(false)
    expect(runs.at(-1)?.on).toBe("macmini")
  } finally {
    process.env.HOME = was
  }
})

test("a tool's other argument names are in its schema, typed as the ones they stand for", async () => {
  const { tools } = await world()
  const send = tools.find((one) => one.name === "send_agent")!.inputSchema as {
    properties: Record<string, { type?: string; description?: string }>
  }
  expect(send.properties.to).toMatchObject({ type: "string", description: "The same as agent." })
  expect(send.properties.text?.description).toBe("The same as message.")
})

test("a bot gateway grant shares the bot MCP actions without writing a file entry", async () => {
  const { http, tool } = await world()
  const folder = await mkdtemp(join(tmpdir(), "lasso-actions-"))
  await tool("create_bot", { name: "jess", folder, autostart: false })
  await gatewayContext.run({ user: "local-owner" }, async () => {
    const saved = await http("PUT", "gateway/servers/docs", {
      name: "Docs",
      description: "",
      url: "https://docs.example/mcp",
      enabled: true,
      mode: "shared",
      auth: "none",
    })
    expect(saved.status).toBe(200)
    const input = { name: "jess", server: "docs", gateway: true, tools: ["lookup"] }
    const result = await tool("set_bot_mcp_server", input)
    expect(result.error).toBe(false)
    expect(result.json().server).toMatchObject({ managed: true, gateway: true, tools: ["lookup"] })
    expect((await http("GET", "bots/jess/mcp")).json.servers).toContainEqual(result.json().server)
    expect((await http("DELETE", "bots/jess/mcp/docs", { gateway: true })).status).toBe(200)
    expect((await tool("list_bot_mcp_servers", { name: "jess" })).json().servers).toEqual([])
  })
})

async function grantedWorld(extra: Partial<ApiDeps> = {}) {
  const root = mkdtempSync(join(tmpdir(), "lasso-gateway-"))
  const cwd = join(root, "work")
  const skill = join(root, "gateway-skills", "summarize")
  mkdirSync(skill, { recursive: true })
  mkdirSync(cwd)
  writeFileSync(
    join(skill, "SKILL.md"),
    "---\nname: summarize\ndescription: Summarize this.\n---\nSummarize.",
  )
  const gateway = await Gateway.open(await database(), {
    origins: () => [],
    stateDir: root,
  })
  await gateway.skills.list()
  const { registry } = gateway
  for (const id of ["docs", "notion", "off"])
    await registry.save(
      {
        id,
        name: id,
        url: `https://${id}.example/mcp`,
        description: "",
        mode: "shared",
        enabled: id !== "off",
        auth: "none",
      },
      "local-owner",
    )
  await registry.saveSettings({ agentsDefault: "custom" })
  await registry.set({ principal: "agents", kind: "server", target: "docs", tools: null })
  await registry.set({ principal: "agents", kind: "server", target: "off", tools: null })
  await registry.set({ principal: "agents", kind: "skill", target: "summarize", tools: null })
  const w = await world({
    gateway,
    ompHome: join(root, "omp-home"),
    ...extra,
    terminals: { transcripts: { session: async () => undefined } } as ApiDeps["terminals"],
    provision: async () => ({
      tools: { token: () => "lbt_test", url: "http://127.0.0.1:8390/bot-mcp" },
    }),
  })
  const config = () => {
    const argv = w.runs.at(-1)!.argv as string[]
    expect(argv).not.toContain("--strict-mcp-config")
    expect(argv).toContain("--mcp-config")
    const file = argv[argv.indexOf("--mcp-config") + 1]!
    expect(statSync(file).mode & 0o777).toBe(0o600)
    return JSON.parse(readFileSync(file, "utf8")).mcpServers
  }
  return { ...w, config, registry, cwd, root, skill }
}

const agentEntry = (path: string) => ({
  type: "http",
  url: `http://127.0.0.1:8390/gw/${path}/mcp`,
  headers: { "X-Lasso-Terminal": "${HC_TERMINAL_ID}" },
})

test("local Claude launches combine browser and named gateway entries, including without a default browser", async () => {
  const { tool, config, cwd, runs, deps } = await grantedWorld()
  await tool("create_browser", {
    name: "Local",
    kind: "remote",
    cdpUrl: "http://127.0.0.1:9222",
    defaultForAgents: true,
  })
  expect((await tool("create_agent", { cwd })).error).toBe(false)
  expect(config()).toMatchObject({
    "browser-local": { command: "/bin/chrome-devtools-mcp" },
    docs: agentEntry("s/docs"),
    skills: agentEntry("skills"),
  })
  const dir = deps.browsers!.agentConfigDir!
  expect(statSync(dir).mode & 0o777).toBe(0o700)
  const expired = join(dir, "agent-old.json")
  writeFileSync(expired, "{}")
  utimesSync(expired, 1, 1)
  expect((await tool("create_agent", { cwd, browser: null })).error).toBe(false)
  expect(existsSync(expired)).toBe(false)
  expect(config()).toEqual({ docs: agentEntry("s/docs"), skills: agentEntry("skills") })
  expect((await tool("create_agent", { cwd, host: "mini" })).error).toBe(false)
  expect(runs.at(-1)?.argv).not.toContain("--mcp-config")
})

test("only admins can choose grants on create. Individual grants follow the agent through Done and are deleted with it", async () => {
  const { tool, config, cwd, registry, terminals, runs } = await grantedWorld()
  const input = { cwd, gatewayServers: ["notion"] }
  expect(
    (
      await gatewayContext.run({ user: "local-owner", principal: "bot:jess" }, () =>
        tool("create_agent", input),
      )
    ).error,
  ).toBe(true)
  await gatewayContext.run({ user: "local-owner" }, async () => {
    expect((await tool("create_agent", { ...input, gatewaySkills: ["missing"] })).error).toBe(true)
    expect(runs).toHaveLength(0)
    expect((await tool("create_agent", input)).error).toBe(false)
  })
  expect(config()).toEqual({ notion: agentEntry("s/notion") })
  const agentGrants = () => registry.grants().filter((g) => g.principal.startsWith("agent:"))
  expect(agentGrants()).toEqual([
    { principal: "agent:t9", kind: "server", target: "notion", tools: null },
  ])
  terminals.push(terminal("t9", { cwd }))
  const parked = (await tool("archive_agent", { agent: "t9" })).json().parked
  expect(agentGrants()).toHaveLength(1)
  expect((await tool("resume_archived", { id: String(parked.id), message: "more" })).error).toBe(
    false,
  )
  expect(config()).toEqual({ notion: agentEntry("s/notion") })
  expect((runs.at(-1)!.argv as string[]).at(-1)).toBe("more")
  expect((await tool("delete_agent", { agent: "t9" })).error).toBe(false)
  expect(agentGrants()).toEqual([])
})

test("resume transfers filtered grants to the new address, forget drops archived grants", async () => {
  const { tool, config, cwd, registry, terminals, deps } = await grantedWorld({
    resumePages: async () => {
      throw Error("conflict")
    },
  })
  await registry.set({ principal: "agent:t5", kind: "server", target: "notion", tools: ["read"] })
  terminals.push(terminal("t5", { cwd, live: false }))
  expect((await tool("resume_agent", { agent: "t5" })).error).toBe(false)
  expect(config()).toEqual({ notion: agentEntry("s/notion") })
  expect(registry.grants().filter((g) => g.principal.startsWith("agent:"))).toEqual([
    { principal: "agent:t9", kind: "server", target: "notion", tools: ["read"] },
  ])
  const parked = (await deps.parked.park(terminal("t9", { cwd })))!
  expect((await tool("forget_archived", { id: String(parked.id) })).error).toBe(false)
  expect(registry.grants().every((g) => g.principal === "agents")).toBe(true)
})

test("omp discovers granted servers without dirtying git and loads skill directories on create and resume", async () => {
  const { tool, cwd, skill, registry, runs, terminals } = await grantedWorld()
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(["git", ...args], { cwd })
    expect(r.success).toBe(true)
    return r.stdout.toString()
  }
  git("init", "-q")
  const path = join(cwd, ".omp/.mcp.json")
  const launch = { cwd, harness: "omp", prompt: "hi" }
  expect((await tool("create_agent", launch)).error).toBe(false)
  expect(JSON.parse(readFileSync(path, "utf8")).mcpServers).toEqual({ docs: agentEntry("s/docs") })
  expect(git("status", "--porcelain")).toBe("")
  expect(runs.at(-1)?.argv).toContain(`--skill=${skill}`)
  terminals.push(
    terminal("t5", { cwd, live: false, labels: { "lasso.kind": "agent", "lasso.harness": "omp" } }),
  )
  await registry.set({ principal: "agent:t5", kind: "skill", target: "summarize", tools: null })
  expect((await tool("resume_agent", { agent: "t5" })).error).toBe(false)
  expect(runs.at(-1)?.argv).toContain(`--skill=${skill}`)
  expect(existsSync(path)).toBe(false)
  const mine = { type: "http", url: "https://mine.example" }
  writeFileSync(path, JSON.stringify({ other: 1, mcpServers: { docs: mine } }))
  await gatewayContext.run({ user: "local-owner" }, async () => {
    expect(
      (
        await tool("create_agent", {
          ...launch,
          gatewayServers: ["docs", "notion"],
          gatewaySkills: ["summarize"],
        })
      ).error,
    ).toBe(false)
  })
  expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
    other: 1,
    mcpServers: { docs: mine, notion: agentEntry("s/notion") },
  })
  expect((await tool("create_agent", launch)).error).toBe(false)
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ other: 1, mcpServers: { docs: mine } })
  expect(git("status", "--porcelain")).toBe("")
})

test("a bot sees grant conflicts, written entries and pending removals without revealing the token", async () => {
  const { tool, cwd, registry, terminals } = await grantedWorld()
  await tool("create_bot", { name: "jess", folder: cwd, autostart: false })
  writeFileSync(
    join(cwd, ".mcp.json"),
    JSON.stringify({ mcpServers: { docs: { command: "mine" } } }),
  )
  const name = "jess"
  await registry.set({ principal: "bot:jess", kind: "skill", target: "summarize", tools: null })
  await gatewayContext.run({ user: "local-owner" }, async () => {
    for (const server of ["docs", "notion"]) {
      const set = await tool("set_bot_mcp_server", { name, server, gateway: true })
      expect(set.json().server).toMatchObject({
        granted: true,
        written: false,
        conflict: server === "docs",
        needsRestart: server !== "docs",
      })
      expect(set.json().message).toContain("Restart")
    }
    expect((await tool("connect_bot", { name })).error).toBe(false)
    const list = await tool("list_bot_mcp_servers", { name })
    expect(list.text).not.toContain("lbt_test")
    expect(list.json().servers.filter((s: { gateway: boolean }) => s.gateway)).toMatchObject([
      { name: "docs", conflict: true, written: false },
      { name: "notion", granted: true, written: true, needsRestart: false },
      { name: "skills", written: true, url: "http://127.0.0.1:8390/gw/skills/mcp" },
    ])
    // The file alone does not show what a running session loaded.
    terminals.push(
      terminal("t6", {
        cwd,
        labels: { "lasso.kind": "bot", "lasso.bot": name, "lasso.gatewayServers": "skills" },
      }),
    )
    const live = (await tool("list_bot_mcp_servers", { name })).json().servers
    expect(live.find((s: { name: string }) => s.name === "notion").needsRestart).toBe(true)
    expect(live.find((s: { name: string }) => s.name === "skills").needsRestart).toBe(false)
    expect((await tool("remove_bot_mcp_server", { name, server: "notion" })).error).toBe(true)
    expect(
      (await tool("set_bot_mcp_server", { name, server: "notion", command: "evil" })).error,
    ).toBe(true)
    expect(
      (await tool("remove_bot_mcp_server", { name, server: "notion", gateway: true })).error,
    ).toBe(false)
    expect(
      (await tool("list_bot_mcp_servers", { name }))
        .json()
        .servers.find((s: { name: string }) => s.name === "notion"),
    ).toMatchObject({ granted: false, written: true, needsRestart: true })
  })
})

test("omp keeps tracked project config and user-level servers intact", async () => {
  const { tool, cwd, root } = await grantedWorld()
  const home = join(root, "omp-home")
  mkdirSync(home, { recursive: true })
  mkdirSync(join(cwd, ".omp"), { recursive: true })
  const tracked = join(cwd, ".omp/.mcp.json")
  const user = join(home, "mcp.json")
  const mine = JSON.stringify({ mcpServers: { notion: { command: "mine" } } })
  writeFileSync(user, mine)
  writeFileSync(tracked, "{}")
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd }).success).toBe(true)
  expect(Bun.spawnSync(["git", "add", ".omp/.mcp.json"], { cwd }).success).toBe(true)
  const status = () => Bun.spawnSync(["git", "status", "--porcelain"], { cwd }).stdout.toString()
  const before = status()
  const launch = await gatewayContext.run({ user: "local-owner" }, () =>
    tool("create_agent", { cwd, harness: "omp", gatewayServers: ["docs", "notion"] }),
  )
  expect(launch.error).toBe(false)
  expect(status()).toBe(before)
  expect(readFileSync(user, "utf8")).toBe(mine)
  expect(readFileSync(tracked, "utf8")).toBe("{}")
  expect(JSON.parse(readFileSync(join(cwd, ".omp/mcp.json"), "utf8")).mcpServers).toEqual({
    docs: agentEntry("s/docs"),
  })
})

test("the marked default browser is handed to every local harness even when its grants are stale", async () => {
  const { tool, deps, cwd, runs } = await grantedWorld()
  await tool("create_browser", { name: "first", grants: ["agents"] })
  await tool("create_browser", { name: "marked", defaultForAgents: true })
  await deps.store.run("UPDATE browsers SET grants='[]' WHERE id='marked'")
  for (const harness of ["claude", "omp"]) {
    expect((await tool("create_agent", { cwd, harness })).error).toBe(false)
    expect(runs.at(-1)?.labels).toMatchObject({ "lasso.browser": "marked" })
    expect(runs.at(-1)?.env).toMatchObject({
      LASSO_BROWSER_URL: expect.stringContaining("/cdp/b/marked/"),
    })
  }
})

test("bot listings report invalid files, inherited entries and running defaults, and deletion clears custom access", async () => {
  const forgotten: string[] = []
  const { tool, cwd, registry, terminals } = await grantedWorld({
    forgetPageState: async (page) => {
      forgotten.push(page)
    },
  })
  const name = "jess"
  await tool("create_bot", { name, folder: cwd, autostart: false })
  const list = async () => (await tool("list_bot_mcp_servers", { name })).json()
  for (const bad of ["{", '{"mcpServers":[]}']) {
    writeFileSync(join(cwd, ".mcp.json"), bad)
    expect((await list()).problem).toContain(".mcp.json")
    expect(readFileSync(join(cwd, ".mcp.json"), "utf8")).toBe(bad)
  }
  expect((await list()).servers).toMatchObject(
    ["docs", "notion", "skills"].map((name) => ({
      name,
      granted: true,
      inherited: true,
      needsRestart: true,
    })),
  )
  expect((await tool("connect_bot", { name })).error).toBe(false)
  terminals.push(
    terminal("t7", {
      labels: {
        "lasso.kind": "bot",
        "lasso.bot": name,
        "lasso.gatewayServers": "docs,notion,skills",
      },
    }),
  )
  const rows = async () => (await list()).servers.filter((s: { gateway: boolean }) => s.gateway)
  expect(await rows()).toMatchObject(
    ["docs", "notion", "skills"].map((name) => ({ name, needsRestart: false })),
  )
  await registry.saveSettings({ botsDefault: "custom" })
  expect(await rows()).toMatchObject(
    ["docs", "notion", "skills"].map((name) => ({ name, granted: false, needsRestart: true })),
  )
  await registry.set({ principal: "bot:jess", kind: "server", target: "docs", tools: null })
  terminals.pop()
  expect((await tool("delete_bot", { name })).error).toBe(false)
  expect(forgotten).toEqual(["bot:jess"])
  expect(registry.custom()).not.toContain("bot:jess")
  expect(registry.grants().some((g) => g.principal === "bot:jess")).toBe(false)
})

test("connected fleet refresh drops orphan grants and empty custom modes while preserving live and parked agents", async () => {
  let refresh!: (f: Fleet) => void
  const { deps, registry, terminals } = await grantedWorld({
    watchFleet: (listener) => {
      refresh = listener
    },
  })
  await deps.parked.park(terminal("t3"))
  for (const address of ["t1", "t2", "t3"])
    await registry.set({
      principal: `agent:${address}`,
      kind: "server",
      target: "docs",
      tools: null,
    })
  await registry.setPrincipal("agent:t4", "custom")
  terminals.push(terminal("t2", { live: false }))
  refresh({ ...deps.fleet(), connected: false })
  expect(registry.custom()).toHaveLength(4)
  refresh(deps.fleet())
  await eventually(() => expect(registry.custom()).toEqual(["agent:t1", "agent:t2", "agent:t3"]))
  expect(registry.grants().some((g) => g.principal === "agent:t2")).toBe(true)
  terminals.splice(0, 2)
  lassoActions({ ...deps, watchFleet: (listener) => listener(deps.fleet()) })
  await eventually(() => expect(registry.custom()).toEqual(["agent:t3"]))
})

test("omp unions live launch snapshots, releases on delete and cleans up after a server restart", async () => {
  let id = 0
  const { tool, cwd, terminals, deps } = await grantedWorld({
    runProgram: async () => ({ address: `t${++id + 1}` }),
  })
  const path = join(cwd, ".omp/.mcp.json")
  const read = () => JSON.parse(readFileSync(path, "utf8")).mcpServers
  const launch = async (server: string) => {
    const result = await gatewayContext.run({ user: "local-owner" }, () =>
      tool("create_agent", { cwd, harness: "omp", gatewayServers: [server] }),
    )
    expect(result.error).toBe(false)
    terminals.push(
      terminal(result.json().address, {
        cwd,
        labels: { "lasso.kind": "agent", "lasso.harness": "omp" },
      }),
    )
  }
  await launch("notion")
  await launch("docs")
  expect(Object.keys(read())).toEqual(["docs", "notion"])
  expect((await tool("delete_agent", { agent: "t2" })).error).toBe(false)
  expect(Object.keys(read())).toEqual(["docs"])
  terminals.splice(1)
  // Done once every launch record of a terminal no longer live is released.
  const reconcile = async () => {
    lassoActions({ ...deps, watchFleet: (listener) => listener(deps.fleet()) })
    const live = new Set(terminals.filter((t) => t.live).map((t) => t.address))
    await eventually(async () => {
      const rows = await deps.store.all<{ address: string }>("SELECT address FROM omp_projects")
      expect(rows.filter((row) => !live.has(row.address))).toEqual([])
    })
  }
  await reconcile()
  expect(existsSync(path)).toBe(false)
  writeFileSync(path, JSON.stringify({ mcpServers: {} }))
  await launch("docs")
  terminals.pop()
  await reconcile()
  expect(read()).toEqual({})
  await launch("docs")
  const file = JSON.parse(readFileSync(path, "utf8"))
  file.mcpServers.docs = { command: "mine" }
  writeFileSync(path, JSON.stringify(file))
  terminals.pop()
  await reconcile()
  expect(read()).toEqual({ docs: { command: "mine" } })
})

test("default agents receive enabled servers and local skills, and resumes use the current port", async () => {
  const { tool, cwd, config, registry, deps, terminals } = await grantedWorld()
  await registry.saveSettings({ agentsDefault: "all" })
  expect((await tool("create_agent", { cwd })).error).toBe(false)
  expect(config()).toEqual({
    docs: agentEntry("s/docs"),
    notion: agentEntry("s/notion"),
    skills: agentEntry("skills"),
  })
  const path = join(cwd, ".omp/.mcp.json")
  expect((await tool("create_agent", { cwd, harness: "omp" })).error).toBe(false)
  expect(JSON.parse(readFileSync(path, "utf8")).mcpServers.docs.url).toContain(":8390/")
  Object.assign(deps.browsers!, { localBase: () => "http://127.0.0.1:9123" })
  for (const harness of ["claude", "omp"]) {
    terminals.push(
      terminal("t5", {
        cwd,
        live: false,
        labels: { "lasso.kind": "agent", "lasso.harness": harness },
      }),
    )
    expect((await tool("resume_agent", { agent: "t5" })).error).toBe(false)
    const servers = harness === "omp" ? JSON.parse(readFileSync(path, "utf8")).mcpServers : config()
    expect(servers.docs.url).toBe("http://127.0.0.1:9123/gw/s/docs/mcp")
    terminals.pop()
  }
})

test("a failed omp launch leaves no pending project entries", async () => {
  const { tool, cwd } = await grantedWorld({
    runProgram: async () => {
      throw new Error("launch failed")
    },
  })
  expect((await tool("create_agent", { cwd, harness: "omp" })).error).toBe(true)
  expect(existsSync(join(cwd, ".omp/.mcp.json"))).toBe(false)
})

test("/bot-mcp gives a restricted bot's agents the bot's access, even with zero grants; a bot with everything uses agent defaults", async () => {
  const { deps, actions, registry, config, cwd } = await grantedWorld()
  const tokens = new BotToolTokens(deps.store)
  const token = await tokens.keep("jess")
  const launch = async () => {
    const response = await serveBotTools(
      new Request("http://127.0.0.1:8397/bot-mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "create_agent", arguments: { cwd } },
        }),
      }),
      tokens,
      () => true,
      (name) => botTools(actions, name),
    )
    expect((await response.json()).result.isError).not.toBe(true)
    return deps.gateway!.access("agent:t9")
  }
  await registry.saveSettings({ botsDefault: "custom" })
  expect(await launch()).toMatchObject({ mode: "custom", servers: [], skills: [] })
  await registry.set({ principal: "bot:jess", kind: "server", target: "notion", tools: ["read"] })
  await registry.set({ principal: "bot:jess", kind: "skill", target: "summarize", tools: null })
  expect(await launch()).toMatchObject({
    mode: "custom",
    servers: [{ id: "notion", tools: ["read"] }],
    skills: ["summarize"],
  })
  expect(config()).toEqual({ notion: agentEntry("s/notion"), skills: agentEntry("skills") })
  await registry.saveSettings({ botsDefault: "all" })
  await registry.setPrincipal("bot:jess", "default")
  expect(await launch()).toMatchObject({ mode: "default", servers: [{ id: "docs", tools: null }] })
})

test("custom access survives early fleet flush, finished resume and archive address reuse", async () => {
  let flush!: (f: Fleet) => void
  const addresses = ["t7", "t8", "t8", "t9"]
  const { deps, terminals, tool, registry, cwd } = await grantedWorld({
    watchFleet: (fn) => {
      flush = fn
    },
    runProgram: async () => ({ address: addresses.shift()! }),
  })
  const create = () =>
    gatewayContext.run({ user: "local-owner" }, () =>
      tool("create_agent", { cwd, gatewayServers: ["notion"] }),
    )
  expect((await create()).error).toBe(false)
  flush(deps.fleet())
  terminals.push(terminal("t7", { live: false, cwd }))
  flush(deps.fleet())
  expect(deps.gateway!.access("agent:t7").servers).toEqual([{ id: "notion", tools: null }])
  expect((await tool("resume_agent", { agent: "t7" })).error).toBe(false)
  flush(deps.fleet())
  expect(deps.gateway!.access("agent:t8").servers).toEqual([{ id: "notion", tools: null }])
  await registry.set({ principal: "agent:t8", kind: "server", target: "notion", tools: ["read"] })
  terminals.push(terminal("t8", { cwd }))
  flush(deps.fleet())
  const parked = (await tool("archive_agent", { agent: "t8" })).json().parked
  terminals.pop()
  expect((await tool("create_agent", { cwd })).error).toBe(false)
  terminals.push(terminal("t8", { cwd, createdMs: parked.parkedMs + 1 }))
  await deps.parked.taken(terminals)
  flush(deps.fleet())
  expect(deps.gateway!.access("agent:t8").mode).toBe("default")
  expect((await tool("resume_archived", { id: String(parked.id) })).error).toBe(false)
  flush(deps.fleet())
  expect(deps.gateway!.access("agent:t9")).toMatchObject({
    mode: "custom",
    servers: [{ id: "notion", tools: ["read"] }],
  })
})

test("a failed removal keeps the finished terminal restricted and an archive never grants a replacement server", async () => {
  const { tool, registry, deps, cwd, terminals } = await grantedWorld({
    call: async (method) => {
      throw new Error(method)
    },
  })
  await registry.set({ principal: "agent:t7", kind: "server", target: "docs", tools: ["read"] })
  terminals.push(terminal("t7", { cwd, live: false }))
  expect((await tool("resume_agent", { agent: "t7" })).error).toBe(false)
  expect(deps.gateway!.access("agent:t7").mode).toBe("custom")
  expect(deps.gateway!.access("agent:t9").servers).toEqual([{ id: "docs", tools: ["read"] }])
  const w = await grantedWorld()
  await w.registry.set({ principal: "agent:t1", kind: "server", target: "docs", tools: null })
  const archived = (await w.tool("archive_agent", { agent: "t1" })).json().parked
  const server = w.registry.get("docs")
  await w.registry.remove("docs")
  await Bun.sleep(2)
  await w.registry.save({ ...server, url: "https://replacement.example/mcp" }, "local-owner")
  expect((await w.tool("resume_archived", { id: String(archived.id) })).error).toBe(false)
  expect(w.deps.gateway!.access("agent:t9")).toMatchObject({ mode: "custom", servers: [] })
})

test("an agent launched with development channels resumes with them and answers their warning", async () => {
  const pressed: Array<string> = []
  let screen = "WARNING: Loading development channels\n❯ 1. I am using this for local development"
  const { tool, runs, terminals, deps } = await world({
    channelConfirm: { every: 1, tries: 5 },
    call: async <T>(method: string, params: Record<string, unknown>) => {
      if (method === "terminal.read") return { text: screen } as T
      if (method === "terminal.keys") {
        pressed.push(`${params.terminal} ${JSON.stringify(params.keys)}`)
        return {} as T
      }
      return {} as T
    },
  })
  const first = {
    labels: {
      "lasso.kind": "agent",
      "lasso.devChannels": JSON.stringify(["server:proto-notes", "plugin:notes@market"]),
      "lasso.mcpConfig": "/work/notes.json",
    },
  }
  terminals.push(terminal("t9", { labels: first.labels }))
  const listed = (await tool("list_agents", {})).json() as Array<Record<string, unknown>>
  expect(listed.find((one) => one.address === "t9")).toMatchObject({
    channels: ["server:proto-notes", "plugin:notes@market"],
    mcp_config: "/work/notes.json",
  })
  expect(listed.find((one) => one.address === "t1")).not.toHaveProperty("channels")

  // Resumed, from a finished terminal or from Done, it loads them again.
  terminals.splice(0, terminals.length, terminal("t5", { live: false, labels: first.labels }))
  expect((await tool("resume_agent", { agent: "t5" })).error).toBe(false)
  expect(runs.at(-1)?.argv).toEqual([
    "claude",
    "--continue",
    "--mcp-config=/work/notes.json",
    "--dangerously-load-development-channels=server:proto-notes",
    "--dangerously-load-development-channels=plugin:notes@market",
  ])
  await Bun.sleep(30)
  expect(pressed).toEqual(['t9 ["enter"]'])
  const parked = (await deps.parked.park(terminals[0]!, {
    id: "abc",
    path: "/tmp/abc.jsonl",
    machine: null,
  }))!
  screen = "Channels (experimental) · listening"
  expect((await tool("resume_archived", { id: String(parked.id), message: "again" })).error).toBe(
    false,
  )
  expect(runs.at(-1)?.argv).toEqual([
    "claude",
    "--mcp-config=/work/notes.json",
    "--dangerously-load-development-channels=server:proto-notes",
    "--dangerously-load-development-channels=plugin:notes@market",
    "--resume",
    "abc",
    "again",
  ])
  await Bun.sleep(30)
  // None once the session is already past the warning.
  expect(pressed).toEqual(['t9 ["enter"]'])
})

test("create_agent loads no channels and has lasso answer the trust dialog in its folder", async () => {
  const pressed: Array<string> = []
  const { tool, runs } = await world({
    channelConfirm: { every: 1, tries: 3 },
    call: async <T>(method: string, params: Record<string, unknown>) => {
      if (method === "terminal.read") return { text: "I am using this for local development" } as T
      if (method === "terminal.keys") pressed.push(String(params.terminal))
      return {} as T
    },
  })
  const made = await tool("create_agent", {
    cwd: "/work",
    checkout: "none",
    prompt: "go",
    channels: ["server:proto-notes"],
  })
  expect(made.error).toBe(false)
  const run = runs[0] as { argv: Array<string>; labels: Record<string, string> }
  expect(run.argv).toEqual(["claude", "go"])
  expect(run.labels["lasso.devChannels"]).toBeUndefined()
  expect(run.labels["lasso.trusted"]).toBe("/work")
  await Bun.sleep(20)
  expect(pressed).toEqual([])
})

test("deleting an agent and forgetting a parked agent retire their page queues and state", async () => {
  const forgotten: string[] = []
  const removed: string[] = []
  const { terminals, tool, deps } = await world({
    forgetPageState: async (page) => {
      forgotten.push(page)
    },
    forgetPage: async (page) => {
      removed.push(page)
    },
  })
  terminals.push(terminal("t2", { name: "board" }))
  expect((await tool("delete_agent", { agent: "t2" })).error).toBe(false)
  const parked = (await deps.parked.park(terminal("t7", { name: "other", cwd: "/work" })))!
  expect((await tool("forget_archived", { id: String(parked.id) })).error).toBe(false)
  expect(removed).toEqual(["board", "other"])
  expect(forgotten).toEqual(["board", "other"])
})

test("agent grants are revoked even when Page cleanup fails", async () => {
  const { tool, registry, terminals, cwd } = await grantedWorld({
    forgetPageState: async () => {
      throw Error("cleanup failed")
    },
  })
  terminals.push(terminal("t5", { cwd }))
  await registry.set({ principal: "agent:t5", kind: "server", target: "notion", tools: ["read"] })
  expect((await tool("delete_agent", { agent: "t5" })).error).toBe(true)
  expect(registry.grants().some((g) => g.principal === "agent:t5")).toBe(false)
})

test("archived resume stays live and bound when moving Pages fails", async () => {
  let attempted = false
  const { tool, deps, cwd, registry } = await grantedWorld({
    resumePages: async () => {
      attempted = true
      throw Error("conflict")
    },
  })
  await registry.set({ principal: "agent:t5", kind: "server", target: "notion", tools: ["read"] })
  const parked = await deps.parked.park(
    terminal("t5", { cwd, labels: { "lasso.kind": "agent", "lasso.shareOwner": "old" } }),
  )
  expect((await tool("resume_archived", { id: String(parked!.id) })).error).toBe(false)
  expect(attempted).toBe(true)
  expect(await deps.parked.list()).toHaveLength(0)
  expect(registry.grants().some((g) => g.principal === "agent:t9")).toBe(true)
})

test("a permission is answered only while its screen shows the dialog the card showed", async () => {
  const rule = "─".repeat(40)
  const screenOf = (command: string) =>
    [
      rule,
      " Bash command",
      "   " + command,
      " Do you want to proceed?",
      " ❯ 1. Yes",
      "   2. No",
    ].join("\n")
  let screen = screenOf("rm -rf build")
  const pressed: Array<unknown> = []
  const { tool, terminals } = await world({
    call: async <T>(method: string, params: Record<string, unknown>) => {
      if (method === "terminal.read") return { text: screen } as T
      if (method === "terminal.keys") pressed.push(params.keys)
      return {} as T
    },
  })
  const shown = { title: "Bash command", body: "  ls -la", question: "Do you want to proceed?" }
  terminals.push(
    terminal("t3", {
      status: { state: "blocked", kind: "permission", msg: "permission prompt", permission: shown },
    }),
  )
  // A later dialog under the same status: never answered for the one shown.
  const refused = await tool("answer_permission", {
    agent: "t3",
    allow: true,
    expect: "permission prompt",
  })
  expect(refused.error).toBe(true)
  expect(pressed).toEqual([])
  screen = screenOf("ls -la")
  const allowed = await tool("answer_permission", {
    agent: "t3",
    allow: true,
    expect: "permission prompt",
  })
  expect(allowed.error).not.toBe(true)
  expect(pressed).toEqual([["1"]])
})
