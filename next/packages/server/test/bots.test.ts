import { expect, test } from "bun:test"
import type { Fleet, Terminal } from "@lasso/protocol"
import { BotError, Bots, botArgv, type Core, type Environment } from "../src/bots.ts"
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
  // Each bot's fnox store, faked: its entries, and whether it can go into a sandbox.
  const stores = new Map<string, Map<string, { value: string; secret: boolean }>>()
  const unportable = new Map<string, string>()
  const environment = (name: string): Environment => {
    const entries = () => {
      const found = stores.get(name) ?? new Map()
      stores.set(name, found)
      return found
    }
    return {
      exists: () => stores.has(name),
      list: async () =>
        [...entries()].map(([key, one]) => ({
          name: key,
          secret: one.secret,
          provider: one.secret ? "lasso" : "plain",
        })),
      set: async (key, value, secret = true) => {
        entries().set(key, { value, secret })
        return { name: key, secret, provider: secret ? "lasso" : "plain" }
      },
      get: async (key) => {
        const one = stores.get(name)?.get(key)
        if (!one) throw new Error(`no ${key}`)
        return one.value
      },
      remove: async (key) => {
        stores.get(name)?.delete(key)
      },
      launch: async () =>
        stores.has(name)
          ? { argv: ["fnox", "exec", "--"], env: { FNOX_AGE_KEY_FILE: `/keys/${name}.txt` } }
          : undefined,
      portable: async () => unportable.get(name),
    }
  }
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
    environment: (spec) =>
      spec.machine !== null && !spec.sandbox ? undefined : environment(spec.name),
    resolveOnce: async (reference) => `resolved(${reference})`,
  }
  const db = openStore(":memory:")
  const bots = new Bots(db, core, () => clock, 5)
  return {
    bots,
    db,
    stores,
    unportable,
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

test("a sandboxed bot runs in its sandbox's folder, under fnox once it has a store", async () => {
  const { bots, runs, stores } = world()
  const saved = bots.save({
    name: "boxed",
    folder: "/home/x/bots/boxed",
    machine: "ignored",
    sandbox: true,
    forwards: [28787],
  })
  expect(saved.machine).toBe("lasso-bot-boxed")
  await bots.tick()
  expect(runs[0]).toMatchObject({ on: "lasso-bot-boxed", cwd: "/home/dev/bot", argv: mine })
  expect(runs[0]?.env).toBeUndefined()
  await bots.environment("boxed").set("CLAUDE_CODE_OAUTH_TOKEN", "tok")
  await bots.restart("boxed")
  expect(runs[1]?.argv).toEqual(["fnox", "exec", "--", "claude", "--continue", ...mine.slice(1)])
  expect(runs[1]?.env).toEqual({ FNOX_AGE_KEY_FILE: "/keys/boxed.txt" })
  expect(JSON.stringify(runs)).not.toContain("tok")
  expect(stores.get("boxed")?.get("CLAUDE_CODE_OAUTH_TOKEN")?.value).toBe("tok")
  expect(() => bots.save({ name: "x", folder: "/b", forwards: [0] })).toThrow()
})

test("references a bot had are moved into its store at its first launch, and dropped", async () => {
  const { bots, db, runs, stores } = world()
  bots.save({ name: "old", folder: "/bots/old" })
  bots.save({ name: "old", folder: "/bots/old", model: "opus" })
  db.query("UPDATE bots SET env = ? WHERE name = 'old'").run(
    JSON.stringify({
      GH_TOKEN: "fnox:GH_TOKEN",
      COPY: "fnox:GH_TOKEN",
      OAUTH: "op://vault/item/token",
      HOME_URL: "env:HOME_URL",
      MODE: "quiet",
    }),
  )
  stores.set("old", new Map([["GH_TOKEN", { value: "gh", secret: true }]]))
  await bots.tick()
  expect(Object.fromEntries(stores.get("old") ?? [])).toEqual({
    GH_TOKEN: { value: "gh", secret: true },
    COPY: { value: "gh", secret: true },
    OAUTH: { value: "resolved(op://vault/item/token)", secret: true },
    HOME_URL: { value: "resolved(env:HOME_URL)", secret: true },
    MODE: { value: "quiet", secret: false },
  })
  expect(db.query<{ env: string }, []>("SELECT env FROM bots WHERE name = 'old'").get()?.env).toBe(
    "{}",
  )
  expect(runs[0]?.argv).toEqual([
    "fnox",
    "exec",
    "--",
    "claude",
    "--model",
    "opus",
    ...mine.slice(1),
  ])
  // A settings save never touches the store nor what is waiting to move.
  expect(JSON.stringify(bots.list())).not.toContain("resolved(")
})

test("a bot elsewhere with references left is not started, and says why", async () => {
  const { bots, db, runs } = world()
  bots.save({ name: "far", folder: "/home/me/far", machine: "box" })
  db.query("UPDATE bots SET env = ? WHERE name = 'far'").run(JSON.stringify({ A: "env:A" }))
  await bots.tick()
  expect(runs.length).toBe(0)
  expect(bots.get("far").error).toContain("from before its environment was its fnox store")
  expect(() => bots.environment("far")).toThrow(BotError)
})

test("a host bot moves into a sandbox only with a store a sandbox can decrypt", async () => {
  const { bots, unportable, terminals } = world()
  bots.save({ name: "home", folder: "/bots/home" })
  await bots.tick()
  expect(terminals.length).toBe(1)
  unportable.set("home", "its provider op (1password) cannot go")
  await expect(bots.toSandbox("home")).rejects.toThrow("cannot go")
  expect(terminals.length).toBe(1)
  unportable.delete("home")
  const moved = await bots.toSandbox("home")
  expect(moved).toMatchObject({ sandbox: true, machine: "lasso-bot-home" })
  expect(bots.get("home")).toMatchObject({ held: true, terminal: null })
  await expect(bots.toSandbox("home")).rejects.toThrow("already")
  bots.save({ name: "far", folder: "/f", machine: "box" })
  await expect(bots.toSandbox("far")).rejects.toThrow("only a bot on this machine")
})

test("a launch that fails is said on the bot until one takes", async () => {
  const { bots, setFail, advance } = world()
  bots.save(spec)
  setFail(true)
  await bots.tick()
  expect(bots.get("jess").error).toBe("cannot start")
  setFail(false)
  advance(5_000)
  await bots.tick()
  expect(bots.get("jess")).toMatchObject({ error: null, terminal: "t1" })
})

test("a restart ends the session and resumes it, also for a held bot", async () => {
  const { bots, runs, terminals } = world()
  bots.save(spec)
  await bots.tick()
  await bots.stop("jess")
  expect(terminals.length).toBe(0)
  await bots.restart("jess")
  expect(terminals.length).toBe(1)
  expect(runs.at(-1)?.argv).toContain("--continue")
  expect(bots.get("jess").held).toBe(false)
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
