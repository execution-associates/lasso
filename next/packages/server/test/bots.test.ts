import { expect, test } from "bun:test"
import type { Fleet, Terminal } from "@lasso/protocol"
import { BotError, Bots, botArgv, type Core, shellSandboxSettings } from "../src/bots.ts"
import { openStore } from "../src/store.ts"

const terminal = (address: string, bot: string): Terminal => ({
  address,
  name: null,
  title: "",
  cwd: "/bots/x",
  program: "claude",
  live: true,
  status: null,
  statusMs: null,
  turn: 0,
  labels: { "lasso.kind": "bot", "lasso.bot": bot },
  cols: 80,
  rows: 24,
  createdMs: 0,
})

function world() {
  let clock = 1_000_000
  let connected = true
  let fail = false
  let next = 1
  let gate: Promise<void> | null = null
  const terminals: Array<Terminal> = []
  const runs: Array<Record<string, unknown>> = []
  const core: Core = {
    connected: () => connected,
    fleet: (): Fleet => ({ core: "test", connected, terminals }),
    run: async (params) => {
      runs.push(params)
      if (gate) await gate
      if (fail) throw new Error("cannot start")
      const machine = typeof params.on === "string" ? `${params.on}/` : ""
      const address = `${machine}t${next++}`
      terminals.push(
        terminal(address, (params.labels as Record<string, string>)["lasso.bot"] ?? ""),
      )
      return { address }
    },
    kill: async (address) => {
      const index = terminals.findIndex((one) => one.address === address)
      if (index >= 0) terminals.splice(index, 1)
    },
    read: async () => "",
    keys: async () => {},
    sandbox: async (bot) => `lasso-bot-${bot.name}`,
    mod: async (bot) => (bot.name === "modded" ? "/opt/mod" : null),
    resolve: async (env) =>
      Object.fromEntries(Object.entries(env).map(([key, value]) => [key, `resolved(${value})`])),
  }
  const bots = new Bots(openStore(":memory:"), core, () => clock, 5)
  return {
    bots,
    runs,
    terminals,
    advance: (ms: number) => (clock += ms),
    setConnected: (value: boolean) => (connected = value),
    setFail: (value: boolean) => (fail = value),
    crash: () => terminals.splice(0),
    // Holds every launch at herdr-core until the returned function is called.
    hold: () => {
      let open = () => {}
      gate = new Promise((resolve) => (open = resolve))
      return () => {
        gate = null
        open()
      }
    },
  }
}

const spec = { name: "jess", folder: "/bots/jess" }
// A bot loads only its own folder's MCP servers unless told otherwise.
const mine = ["claude", "--strict-mcp-config", "--mcp-config", ".mcp.json"]

test("the launch resumes only a bot that has run, and carries model, channel and args", () => {
  const full = {
    name: "j",
    folder: "/b",
    machine: null,
    model: "opus",
    profile: null,
    channel: "parley",
    args: ["--verbose"],
    autostart: true,
    sandbox: false,
    forwards: [],
    env: {},
    shellSandbox: false,
    shellHosts: [],
    ownMcpOnly: false,
  }
  expect(botArgv(full, false)).toEqual([
    "claude",
    "--model",
    "opus",
    "--dangerously-load-development-channels",
    "server:parley",
    "--verbose",
  ])
  expect(botArgv(full, true)[1]).toBe("--continue")
})

test("a bad name, a relative folder and a bad channel are refused", () => {
  const { bots } = world()
  expect(() => bots.save({ name: "Bad Name", folder: "/b" })).toThrow(BotError)
  expect(() => bots.save({ name: "ok", folder: "relative" })).toThrow(BotError)
  expect(() => bots.save({ name: "ok", folder: "/b", channel: "a b" })).toThrow(BotError)
})

test("the supervisor starts a bot once, and brings it back resumed after a crash", async () => {
  const { bots, runs, crash, advance } = world()
  bots.save(spec)
  await bots.tick()
  await bots.tick()
  expect(runs.length).toBe(1)
  expect(runs[0]?.argv).toEqual(mine)
  expect(bots.list()[0]?.terminal).toBe("t1")

  advance(120_000)
  await bots.tick()
  crash()
  await bots.tick()
  expect(runs.length).toBe(2)
  expect(runs[1]?.argv).toEqual(["claude", "--continue", ...mine.slice(1)])
})

test("a resume that dies at once is retried fresh, after the backoff", async () => {
  const { bots, runs, crash, advance } = world()
  bots.save(spec)
  await bots.tick()
  advance(120_000)
  await bots.tick()
  crash()
  await bots.tick()
  crash()
  await bots.tick()
  expect(runs.length).toBe(2)
  advance(5_000)
  await bots.tick()
  expect(runs.length).toBe(3)
  expect(runs[2]?.argv).toEqual(mine)
})

test("a bot that cannot start backs off instead of spinning", async () => {
  const { bots, runs, setFail, advance } = world()
  bots.save(spec)
  setFail(true)
  for (let pass = 0; pass < 10; pass++) await bots.tick()
  expect(runs.length).toBe(1)
  advance(2_100)
  await bots.tick()
  expect(runs.length).toBe(2)
  advance(2_100)
  await bots.tick()
  expect(runs.length).toBe(2)
  advance(2_100)
  await bots.tick()
  expect(runs.length).toBe(3)
})

test("a stopped bot is held, and starting it lets the supervisor have it again", async () => {
  const { bots, runs, advance } = world()
  bots.save(spec)
  await bots.tick()
  await bots.stop("jess")
  expect(bots.list()[0]).toMatchObject({ held: true, terminal: null })
  advance(600_000)
  await bots.tick()
  expect(runs.length).toBe(1)
  await bots.start("jess")
  expect(bots.list()[0]).toMatchObject({ held: false, terminal: "t2" })
})

test("nothing starts while herdr-core is away, or for a bot that is not autostart", async () => {
  const { bots, runs, setConnected } = world()
  bots.save(spec)
  bots.save({ name: "manual", folder: "/bots/manual", autostart: false })
  setConnected(false)
  await bots.tick()
  expect(runs.length).toBe(0)
  setConnected(true)
  await bots.tick()
  expect(runs.length).toBe(1)
})

test("a bot on a machine runs there, and is found only there", async () => {
  const { bots, runs, terminals } = world()
  bots.save({ name: "boxed", folder: "/home/dev/bot", machine: "sandbox" })
  terminals.push(terminal("t99", "boxed"))
  await bots.tick()
  expect(runs[0]?.on).toBe("sandbox")
  expect(bots.list()[0]?.terminal).toBe("sandbox/t1")
})

test("a sandboxed bot runs in its sandbox's folder with its env resolved at launch only", async () => {
  const { bots, runs } = world()
  const saved = bots.save({
    name: "boxed",
    folder: "/home/x/bots/boxed",
    machine: "ignored",
    sandbox: true,
    forwards: [28787],
    env: { CLAUDE_CODE_OAUTH_TOKEN: "op://vault/item/token" },
  })
  expect(saved.machine).toBe("lasso-bot-boxed")
  expect(saved.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: "op://vault/item/token" })
  await bots.tick()
  expect(runs[0]).toMatchObject({
    on: "lasso-bot-boxed",
    cwd: "/home/dev/bot",
    env: { CLAUDE_CODE_OAUTH_TOKEN: "resolved(op://vault/item/token)" },
  })
  expect(JSON.stringify(bots.list())).not.toContain("resolved(")
  expect(() => bots.save({ name: "x", folder: "/b", env: { "BAD NAME": "v" } })).toThrow()
  expect(() => bots.save({ name: "x", folder: "/b", forwards: [0] })).toThrow()
})

test("a shell-sandboxed bot is launched with settings that cannot be talked out of", () => {
  const { bots } = world()
  const saved = bots.save({
    name: "guarded",
    folder: "/bots/guarded",
    shellSandbox: true,
    shellHosts: ["github.com", "*.npmjs.org"],
    env: { GH_TOKEN: "fnox:GH_TOKEN" },
  })
  const argv = botArgv(saved, false)
  const settings = JSON.parse(argv[argv.indexOf("--settings") + 1] ?? "{}")
  expect(settings).toEqual(shellSandboxSettings(saved))
  expect(settings.sandbox).toMatchObject({
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    network: { strictAllowlist: true, allowedDomains: ["github.com", "*.npmjs.org"] },
    credentials: { envVars: [{ name: "GH_TOKEN", mode: "deny" }] },
  })
  expect(settings.sandbox.filesystem.denyRead).toContain("~/.ssh")
  expect(botArgv({ ...saved, shellSandbox: false }, false)).not.toContain("--settings")
  expect(() => bots.save({ name: "x", folder: "/b", shellHosts: ["*"] })).toThrow()
  expect(() => bots.save({ name: "x", folder: "/b", shellHosts: ["evil.com/path"] })).toThrow()
})

test("a bot inherits the person's connectors only when that is turned off on purpose", () => {
  const { bots } = world()
  expect(botArgv(bots.save({ name: "a", folder: "/b" }), false)).toEqual(mine)
  expect(botArgv(bots.save({ name: "a", folder: "/b", ownMcpOnly: false }), false)).toEqual([
    "claude",
  ])
})

test("a bot is launched with the lasso mod when it is installed", async () => {
  const { bots, runs } = world()
  bots.save({ name: "modded", folder: "/bots/modded" })
  await bots.tick()
  expect(runs[0]?.argv).toEqual(["claude", "--plugin-dir", "/opt/mod", ...mine.slice(1)])
})

test("a bot's profile reaches its session's environment", async () => {
  const { bots, runs } = world()
  bots.save({ name: "cheap", folder: "/bots/cheap", profile: "economy" })
  bots.save({ name: "plain", folder: "/bots/plain" })
  await bots.tick()
  const env = (name: string) =>
    runs.find((run) => (run.labels as Record<string, string>)["lasso.bot"] === name)?.env
  expect(env("cheap")).toEqual({ LASSO_MODEL_PROFILE: "economy" })
  expect(env("plain")).toBeUndefined()
  expect(() => bots.save({ name: "x", folder: "/b", profile: "Bad Name" })).toThrow()
})

test("a bot with several channels loads them all, its main one first, each once", () => {
  const { bots } = world()
  const saved = bots.save({
    name: "many",
    folder: "/bots/many",
    channel: "parley",
    channels: ["gmail-channel", "parley", "hotline"],
    ownMcpOnly: false,
  })
  expect(botArgv(saved, false)).toEqual([
    "claude",
    "--dangerously-load-development-channels",
    "server:parley",
    "server:gmail-channel",
    "server:hotline",
  ])
  expect(() => bots.save({ name: "x", folder: "/b", channels: ["bad name"] })).toThrow()
})

test("a start by hand whose resume dies at once starts fresh", async () => {
  const w = world()
  w.bots.save({ ...spec, autostart: false })
  await w.bots.start("jess")
  w.crash()
  await w.bots.start("jess")
  expect(w.runs[1]?.argv).toContain("--continue")
  w.crash()
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(w.runs.length).toBe(3)
  expect(w.runs[2]?.argv).not.toContain("--continue")
  expect(w.terminals.length).toBe(1)
})

test("a start by hand that takes is left alone", async () => {
  const w = world()
  w.bots.save({ ...spec, autostart: false })
  await w.bots.start("jess")
  w.crash()
  await w.bots.start("jess")
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(w.runs.length).toBe(2)
})

const resumes = (run: Record<string, unknown> | undefined) =>
  ((run?.argv ?? []) as ReadonlyArray<string>).includes("--continue")

test("a resume that dies at once starts fresh even once the backoff is past the window", async () => {
  const w = world()
  w.bots.save(spec)
  await w.bots.tick()
  w.advance(120_000)
  await w.bots.tick()
  // herdr-core refuses a few starts, so the backoff grows past 20 s.
  w.setFail(true)
  w.crash()
  for (let pass = 0; pass < 6; pass++) {
    await w.bots.tick()
    w.advance(64_000)
  }
  w.setFail(false)
  // Now every resume dies at once, seen gone on the next pass five seconds later.
  for (let pass = 0; pass < 6; pass++) {
    await w.bots.tick()
    w.crash()
    w.advance(5_000)
    await w.bots.tick()
    w.advance(64_000)
  }
  const after = w.runs.slice(7)
  expect(after.length).toBeGreaterThan(2)
  expect(after.some((run) => !resumes(run))).toBe(true)
})

test("a bot stopped while its launch is on its way does not stay up", async () => {
  const w = world()
  w.bots.save(spec)
  const open = w.hold()
  const pass = w.bots.tick()
  await new Promise((resolve) => setTimeout(resolve, 5))
  await w.bots.stop("jess")
  open()
  await pass
  await w.bots.tick()
  expect(w.terminals.length).toBe(0)
})

test("a start by hand while the supervisor is launching starts the bot once", async () => {
  const w = world()
  w.bots.save(spec)
  const open = w.hold()
  const pass = w.bots.tick()
  await new Promise((resolve) => setTimeout(resolve, 5))
  const started = w.bots.start("jess")
  await new Promise((resolve) => setTimeout(resolve, 5))
  open()
  await Promise.all([pass, started])
  expect(w.terminals.length).toBe(1)
  expect(w.runs.length).toBe(1)
})
