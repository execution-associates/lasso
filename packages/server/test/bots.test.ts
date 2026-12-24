import { makeSessionMod } from "../src/session-mod.ts"
import { afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import type { Fleet, Terminal } from "@throne/protocol"
import {
  BotError,
  Bots,
  botArgv,
  botTrustNote,
  type Core,
  type Environment,
  ompBotArgs,
} from "../src/bots.ts"
import { InvalidMcpFile } from "../src/provision.ts"
import { memoryStore } from "../src/store.ts"

const dbs: Db[] = []
afterEach(async () => {
  await Promise.all(dbs.splice(0).map((db) => db.close()))
})

/** Waits until `done`, for what a pass does before herdr-core is reached. */
const until = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 500 && !done(); i++) await new Promise((r) => setTimeout(r, 5))
}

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
  labels: { "throne.kind": "bot", "throne.bot": bot },
  cols: 80,
  rows: 24,
  createdMs: 0,
})

async function world(
  gatewayServers?: Core["gatewayServers"],
  mod: Core["mod"] = async () => null,
  chat?: Core["chat"],
  tidyFolder?: Core["tidyFolder"],
) {
  let clock = 1_000_000
  let connected = true
  let fail = false
  let next = 1
  let gate: Promise<void> | null = null
  let tapped: Record<string, string> | undefined
  const terminals: Array<Terminal> = []
  const runs: Array<Record<string, unknown>> = []
  /** Each Claude Code session an omp launch asked to bring over: [bot, session named]. */
  const imports: Array<[string, string | null]> = []
  /** The Claude Code folder each import was told to read. */
  const configs: Array<string | undefined> = []
  // Each bot's fnox store, faked: its entries.
  const stores = new Map<string, Map<string, { value: string; secret: boolean }>>()
  const environment = (name: string): Environment => {
    const entries = () => {
      const found = stores.get(name) ?? new Map()
      stores.set(name, found)
      return found
    }
    return {
      exists: async () => stores.has(name),
      list: async () => {
        if (name === "unlisted") throw new Error("fnox could not list the store")
        return [...entries()].map(([key, one]) => ({
          name: key,
          secret: one.secret,
          provider: one.secret ? "throne" : "plain",
        }))
      },
      set: async (key, value, secret = true) => {
        entries().set(key, { value, secret })
        return { name: key, secret, provider: secret ? "throne" : "plain" }
      },
      get: async (key) => {
        if (name === "unreadable") throw new Error("fnox unavailable")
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
    }
  }
  const core: Core = {
    ...(gatewayServers ? { gatewayServers } : {}),
    ...(chat ? { chat } : {}),
    ...(tidyFolder ? { tidyFolder } : {}),
    connected: () => connected,
    fleet: (): Fleet => ({ core: "test", connected, terminals }),
    run: async (params) => {
      runs.push(params)
      if (gate) await gate
      if (fail) throw new Error("cannot start")
      const machine = typeof params.on === "string" ? `${params.on}/` : ""
      const address = `${machine}t${next++}`
      terminals.push(
        terminal(address, (params.labels as Record<string, string>)["throne.bot"] ?? ""),
      )
      return { address }
    },
    kill: async (address) => {
      const index = terminals.findIndex((one) => one.address === address)
      if (index >= 0) terminals.splice(index, 1)
    },
    read: async () => "",
    keys: async () => {},
    mod,
    environment: (spec) => environment(spec.name),
    resolveOnce: async (reference) => `resolved(${reference})`,
    profileEnv: async (spec) => {
      if (spec.profile === "gateway") return { ANTHROPIC_BASE_URL: "http://127.0.0.1:8290/llm" }
      if (spec.profile !== "economy") throw new Error(`no model profile ${spec.profile}`)
      return { ANTHROPIC_MODEL: "deepseek/v4-flash" }
    },
    tap: async (spec) => (spec.machine ? undefined : tapped),
    omp: async () => ({
      extension: "/home/.throne/omp/chat/throne.js",
      overlay: "/home/.throne/omp/bot.yml",
      note: "how channels reach you",
      env: { THRONE_URL: "http://127.0.0.1:8390" },
    }),
    importClaude: async (spec, configDir, session) => {
      imports.push([spec.name, session])
      configs.push(configDir)
      return spec.name === "never-claude" ? null : `/omp/sessions/${spec.name}-imported.jsonl`
    },
    mcpNames: async () => ["throne-chat", "whatsapp-channel"],
    pushEnv: async (spec) => {
      if (spec.name === "unprovisioned") throw new Error("no .mcp.json")
      return {
        THRONE_URL: "http://127.0.0.1:8787",
        THRONE_BOT: spec.name,
        THRONE_CHANNEL_TOKEN: `token-${spec.name}`,
      }
    },
  }
  const db = await memoryStore()
  dbs.push(db)
  const bots = new Bots(db, core, () => clock, 5)
  return {
    bots,
    db,
    stores,
    runs,
    imports,
    configs,
    terminals,
    advance: (ms: number) => (clock += ms),
    setConnected: (value: boolean) => (connected = value),
    setFail: (value: boolean) => (fail = value),
    setTap: (env: Record<string, string> | undefined) => (tapped = env),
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
// Every bot is told what throne's lines are.
const note = ["--append-system-prompt", botTrustNote]
// A bot loads only its own folder's MCP servers unless told otherwise.
const mine = ["claude", "--strict-mcp-config", "--mcp-config", ".mcp.json", ...note]

test("the launch resumes only a bot that has run, and carries model, channel and args", async () => {
  const full = {
    name: "j",
    folder: "/b",
    machine: null,
    model: "opus",
    profile: null,
    channel: "throne-chat",
    args: ["--verbose"],
    autostart: true,
    ownMcpOnly: false,
  }
  expect(botArgv(full, false)).toEqual(["claude", "--model", "opus", "--verbose", ...note])
  expect(botArgv(full, true)[1]).toBe("--continue")
})

test("a bad name, a relative folder and a bad channel are refused", async () => {
  const { bots } = await world()
  await expect(bots.save({ name: "Bad Name", folder: "/b" })).rejects.toThrow(BotError)
  await expect(bots.save({ name: "ok", folder: "relative" })).rejects.toThrow(BotError)
  await expect(bots.save({ name: "ok", folder: "/b", channel: "a b" })).rejects.toThrow(BotError)
})

test("the supervisor starts a bot once, and brings it back resumed after a crash", async () => {
  const { bots, runs, crash, advance } = await world()
  await bots.save(spec)
  await bots.tick()
  await bots.tick()
  expect(runs.length).toBe(1)
  expect(runs[0]?.argv).toEqual(mine)
  expect((await bots.list())[0]?.terminal).toBe("t1")

  advance(120_000)
  await bots.tick()
  crash()
  await bots.tick()
  expect(runs.length).toBe(2)
  expect(runs[1]?.argv).toEqual(["claude", "--continue", ...mine.slice(1)])
})

test("a resume that dies at once is retried fresh, after the backoff", async () => {
  const { bots, runs, crash, advance } = await world()
  await bots.save(spec)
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
  const { bots, runs, setFail, advance } = await world()
  await bots.save(spec)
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
  const { bots, runs, advance } = await world()
  await bots.save(spec)
  await bots.tick()
  await bots.stop("jess")
  expect((await bots.list())[0]).toMatchObject({ held: true, terminal: null })
  advance(600_000)
  await bots.tick()
  expect(runs.length).toBe(1)
  await bots.start("jess")
  expect((await bots.list())[0]).toMatchObject({ held: false, terminal: "t2" })
})

test("nothing starts while herdr-core is away, or for a bot that is not autostart", async () => {
  const { bots, runs, setConnected } = await world()
  await bots.save(spec)
  await bots.save({ name: "manual", folder: "/bots/manual", autostart: false })
  setConnected(false)
  await bots.tick()
  expect(runs.length).toBe(0)
  setConnected(true)
  await bots.tick()
  expect(runs.length).toBe(1)
})

test("a bot's folder is tidied before it starts, and a failure to does not stop it", async () => {
  const tidied: Array<[string, number]> = []
  let runs: Array<unknown> = []
  const w = await world(undefined, undefined, undefined, async (bot) => {
    tidied.push([bot.folder, runs.length])
    throw new Error("unreadable")
  })
  runs = w.runs
  await w.bots.save(spec)
  await w.bots.tick()
  expect(tidied).toEqual([["/bots/jess", 0]])
  expect(w.runs.length).toBe(1)
})

test("a bot on a machine runs there, and is found only there", async () => {
  const { bots, runs, terminals } = await world()
  await bots.save({ name: "boxed", folder: "/home/dev/bot", machine: "sandbox" })
  terminals.push(terminal("t99", "boxed"))
  await bots.tick()
  expect(runs[0]?.on).toBe("sandbox")
  expect((await bots.list())[0]?.terminal).toBe("sandbox/t1")
})

const claudeEnv = { THRONE_SESSION: "1", MCP_PROTOCOL_NEGOTIATION: "auto" }

test("a bot on another machine runs in its folder there, under fnox driven there once it has a store", async () => {
  const { bots, runs, stores } = await world()
  const saved = await bots.save({ name: "boxed", folder: "/home/dev/bot", machine: "eba-box" })
  expect(saved.machine).toBe("eba-box")
  await bots.tick()
  expect(runs[0]).toMatchObject({ on: "eba-box", cwd: "/home/dev/bot", argv: mine })
  expect(runs[0]?.env).toEqual(claudeEnv)
  await (await bots.environment("boxed")).set("CLAUDE_CODE_OAUTH_TOKEN", "sk-oat-9f2c")
  await bots.restart("boxed")
  expect(runs[1]?.argv).toEqual(["fnox", "exec", "--", "claude", "--continue", ...mine.slice(1)])
  expect(JSON.stringify(runs)).not.toContain("sk-oat-9f2c")
  expect(stores.get("boxed")?.get("CLAUDE_CODE_OAUTH_TOKEN")?.value).toBe("sk-oat-9f2c")
})

test("references a bot had are moved into its store at its first launch, and dropped", async () => {
  const { bots, db, runs, stores } = await world()
  await bots.save({ name: "old", folder: "/bots/old" })
  await bots.save({ name: "old", folder: "/bots/old", model: "opus" })
  await db.run(
    "UPDATE bots SET env = ? WHERE name = 'old'",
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
  expect((await db.get<{ env: string }>("SELECT env FROM bots WHERE name = 'old'"))?.env).toBe("{}")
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
  expect(JSON.stringify(await bots.list())).not.toContain("resolved(")
})

test("a bot elsewhere has the references it had moved into its store there, like any other", async () => {
  const { bots, db, runs, stores } = await world()
  await bots.save({ name: "far", folder: "/home/me/far", machine: "box" })
  await db.run("UPDATE bots SET env = ? WHERE name = 'far'", JSON.stringify({ A: "env:A" }))
  await bots.tick()
  expect(stores.get("far")?.get("A")?.value).toBe("resolved(env:A)")
  expect(runs[0]).toMatchObject({ on: "box", cwd: "/home/me/far" })
})

test("a launch that fails is said on the bot until one takes", async () => {
  const { bots, setFail, advance } = await world()
  await bots.save(spec)
  setFail(true)
  await bots.tick()
  expect((await bots.get("jess")).error).toBe("cannot start")
  setFail(false)
  advance(5_000)
  await bots.tick()
  expect(await bots.get("jess")).toMatchObject({ error: null, terminal: "t1" })
})

test("a restart ends the session and resumes it, also for a held bot", async () => {
  const { bots, runs, terminals } = await world()
  await bots.save(spec)
  await bots.tick()
  await bots.stop("jess")
  expect(terminals.length).toBe(0)
  await bots.restart("jess")
  expect(terminals.length).toBe(1)
  expect(runs.at(-1)?.argv).toContain("--continue")
  expect((await bots.get("jess")).held).toBe(false)
})

test("a bot inherits the person's connectors only when that is turned off on purpose", async () => {
  const { bots } = await world()
  expect(botArgv(await bots.save({ name: "a", folder: "/b" }), false)).toEqual(mine)
  expect(botArgv(await bots.save({ name: "a", folder: "/b", ownMcpOnly: false }), false)).toEqual([
    "claude",
    ...note,
  ])
})

test("a bot is launched with the throne mod when it is installed", async () => {
  const { bots, runs } = await world(undefined, async () => "/opt/mod")
  const spec = await bots.save({ name: "modded", folder: "/bots/modded" })
  expect(botArgv(spec, true, "/opt/mod", "session")).toEqual([
    "claude",
    "--resume",
    "session",
    "--plugin-dir",
    "/opt/mod",
    ...mine.slice(1),
  ])
  await bots.tick()
  expect(runs[0]?.argv).toEqual(["claude", "--plugin-dir", "/opt/mod", ...mine.slice(1)])
})

test("a bot's profile adds to the Claude session environment", async () => {
  const { bots, runs } = await world()
  await bots.save({ name: "cheap", folder: "/bots/cheap", profile: "economy" })
  await bots.save({ name: "plain", folder: "/bots/plain" })
  await bots.save({ name: "lost", folder: "/bots/lost", profile: "gone" })
  await bots.tick()
  const env = (name: string) =>
    runs.find((run) => (run.labels as Record<string, string>)["throne.bot"] === name)?.env
  expect(env("cheap")).toEqual({ ...claudeEnv, ANTHROPIC_MODEL: "deepseek/v4-flash" })
  expect(env("plain")).toEqual(claudeEnv)
  // A profile that does not exist fails the launch, saying why.
  expect(env("lost")).toBeUndefined()
  expect((await bots.list()).find((one) => one.name === "lost")?.error).toBe(
    "no model profile gone",
  )
  await expect(bots.save({ name: "x", folder: "/b", profile: "Bad Name" })).rejects.toThrow()
})

test("a store naming a variable its profile sets fails the launch, since fnox exec would win", async () => {
  const { bots, runs, stores } = await world()
  stores.set(
    "moved",
    new Map([
      ["ANTHROPIC_MODEL", { value: "old-model", secret: false }],
      ["GH_TOKEN", { value: "t", secret: true }],
    ]),
  )
  await bots.save({ name: "moved", folder: "/bots/moved", profile: "economy" })
  await bots.tick()
  expect(runs).toHaveLength(0)
  expect((await bots.list()).find((one) => one.name === "moved")?.error).toContain(
    "ANTHROPIC_MODEL",
  )
  // Once it is gone from the store, the bot starts on its profile.
  stores.get("moved")?.delete("ANTHROPIC_MODEL")
  await bots.start("moved")
  expect(runs[0]?.env).toMatchObject({ ANTHROPIC_MODEL: "deepseek/v4-flash" })
})

test("a bot's channels load once each, and throne-chat, which throne types into the session, is none", async () => {
  const { bots } = await world()
  const saved = await bots.save({
    name: "many",
    folder: "/bots/many",
    channel: "throne-chat",
    channels: ["gmail-channel", "throne-chat", "hotline"],
    ownMcpOnly: false,
  })
  expect(botArgv(saved, false)).toEqual([
    "claude",
    "--dangerously-load-development-channels=server:gmail-channel",
    "--dangerously-load-development-channels=server:hotline",
    ...note,
  ])
  await expect(bots.save({ name: "x", folder: "/b", channels: ["bad name"] })).rejects.toThrow()
})

test("a start by hand whose resume dies at once starts fresh", async () => {
  const w = await world()
  await w.bots.save({ ...spec, autostart: false })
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
  const w = await world()
  await w.bots.save({ ...spec, autostart: false })
  await w.bots.start("jess")
  w.crash()
  await w.bots.start("jess")
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(w.runs.length).toBe(2)
})

const resumes = (run: Record<string, unknown> | undefined) =>
  ((run?.argv ?? []) as ReadonlyArray<string>).includes("--continue")

test("a resume that dies at once starts fresh even once the backoff is past the window", async () => {
  const w = await world()
  await w.bots.save(spec)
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
  const w = await world()
  await w.bots.save(spec)
  const open = w.hold()
  const pass = w.bots.tick()
  await until(() => w.runs.length > 0)
  await w.bots.stop("jess")
  open()
  await pass
  await w.bots.tick()
  expect(w.terminals.length).toBe(0)
})

test("a start by hand while the supervisor is launching starts the bot once", async () => {
  const w = await world()
  await w.bots.save(spec)
  const open = w.hold()
  const pass = w.bots.tick()
  await until(() => w.runs.length > 0)
  const started = w.bots.start("jess")
  await new Promise((resolve) => setTimeout(resolve, 50))
  open()
  await Promise.all([pass, started])
  expect(w.terminals.length).toBe(1)
  expect(w.runs.length).toBe(1)
})

test("a hold keeps the supervisor from bringing a bot back, without stopping it", async () => {
  const w = await world()
  await w.bots.save(spec)
  await w.bots.tick()
  expect(w.runs.length).toBe(1)
  // Held for an hour (alerts.ts): still running, and not brought back once gone.
  const holdUntil = Math.floor((1_000_000 + 3_600_000) / 1000)
  await w.db.run(
    "UPDATE bots SET hold_until = ?, hold_reason = 'deploy' WHERE name = 'jess'",
    holdUntil,
  )
  expect((await w.bots.get("jess")).hold).toEqual({
    until: new Date(holdUntil * 1000).toISOString(),
    reason: "deploy",
  })
  expect(w.terminals.length).toBe(1)
  w.crash()
  w.advance(120_000)
  await w.bots.tick()
  expect(w.runs.length).toBe(1)
  // Once it lapses, the supervisor brings it back.
  w.advance(3_600_000)
  await w.bots.tick()
  expect(w.runs.length).toBe(2)
  expect((await w.bots.get("jess")).hold).toBeNull()
})

const tapEnvFake = {
  HTTPS_PROXY: "http://127.0.0.1:8380",
  https_proxy: "http://127.0.0.1:8380",
  NO_PROXY: "localhost,127.0.0.1,::1",
  no_proxy: "localhost,127.0.0.1,::1",
  NODE_EXTRA_CA_CERTS: "/state/tap/trust.pem",
}

test("a bot on this machine goes out through the tap while it is up, labelled so", async () => {
  const { bots, runs, setTap } = await world()
  await bots.save({ name: "direct", folder: "/bots/direct" })
  await bots.tick()
  expect(runs[0]?.env).toEqual(claudeEnv)
  expect(runs[0]?.labels).not.toHaveProperty("throne.tap")
  setTap(tapEnvFake)
  await bots.save({ name: "tapped", folder: "/bots/tapped" })
  await bots.save({ name: "cheap", folder: "/bots/cheap", profile: "economy" })
  await bots.tick()
  const run = (name: string) =>
    runs.find((one) => (one.labels as Record<string, string>)["throne.bot"] === name)
  expect(run("tapped")?.env).toEqual({ ...claudeEnv, ...tapEnvFake })
  expect(run("tapped")?.labels).toMatchObject({ "throne.tap": "1" })
  // A profile that keeps Anthropic's endpoint goes through it too.
  expect(run("cheap")?.env).toMatchObject({ ...tapEnvFake, ANTHROPIC_MODEL: "deepseek/v4-flash" })
})

test("a bot goes out directly on another endpoint, or when its store sets the tap's variables", async () => {
  const { bots, runs, stores, setTap } = await world()
  setTap(tapEnvFake)
  stores.set("proxied", new Map([["HTTPS_PROXY", { value: "http://corp:3128", secret: false }]]))
  // Not set by the tap now (no host is listed), but one it may set: its store's own wins.
  stores.set("bundled", new Map([["SSL_CERT_FILE", { value: "/etc/corp.pem", secret: false }]]))
  // A store fnox cannot list launches as before, without the tap.
  stores.set("unlisted", new Map())
  stores.set(
    "elsewhere",
    new Map([["ANTHROPIC_BASE_URL", { value: "https://gw.example", secret: false }]]),
  )
  await bots.save({ name: "gw", folder: "/bots/gw", profile: "gateway" })
  await bots.save({ name: "proxied", folder: "/bots/proxied" })
  await bots.save({ name: "elsewhere", folder: "/bots/elsewhere" })
  await bots.save({ name: "far", folder: "/bots/far", machine: "macmini" })
  await bots.save({ name: "bundled", folder: "/bots/bundled" })
  await bots.save({ name: "unlisted", folder: "/bots/unlisted" })
  await bots.tick()
  expect(runs).toHaveLength(6)
  for (const run of runs) {
    expect(run.env as Record<string, string>).not.toHaveProperty("HTTPS_PROXY")
    expect((run.labels as Record<string, string>)["throne.tap"]).toBeUndefined()
  }
})

test("the supervisor reconciles gateway servers on each launch and records the names it handed over", async () => {
  let names = ["notion", "skills"]
  const { bots, runs, advance, crash } = await world(async () => names)
  await bots.save(spec)
  await bots.tick()
  expect(runs[0]?.labels).toMatchObject({ "throne.gatewayServers": "notion,skills" })
  advance(120_000)
  names = []
  crash()
  await bots.tick()
  expect(runs).toHaveLength(2)
  expect(runs[1]?.labels).not.toHaveProperty("throne.gatewayServers")
})

test("a malformed MCP file or failed gateway write does not block strict bot launches", async () => {
  for (const error of [new InvalidMcpFile("invalid .mcp.json", 409), new Error("private detail")]) {
    const { bots, runs } = await world(async () => {
      throw error
    })
    await bots.save(spec)
    await bots.tick()
    expect(runs).toHaveLength(1)
    expect(runs[0]?.labels).not.toHaveProperty("throne.gatewayServers")
    expect(runs[0]?.argv).toContain("--strict-mcp-config")
    if (error instanceof InvalidMcpFile) expect(runs[0]?.argv).toContain('{"mcpServers":{}}')
    expect(bots.gatewayProblems.has(spec.name)).toBe(true)
    expect(bots.gatewayProblems.get(spec.name)).not.toContain("private detail")
  }
})

test("a remote bot selects its mod using its own fnox config on start and restart", async () => {
  const probes: Record<string, unknown>[] = []
  const sessionMod = makeSessionMod(
    async <T>(_: string, params: Record<string, unknown>) => {
      probes.push(params)
      const digest = (params.argv as string[]).at(-3)
      return {
        code: 0,
        stdout: Buffer.from(
          `throne-mod-result:{"home":"/remote","path":"/remote/.throne/mod/${digest}"}`,
        ).toString("base64"),
      } as T
    },
    { THRONE_MOD_DIR: `${import.meta.dir}/../../../mod` },
  )
  const { bots, runs } = await world(undefined, sessionMod)
  await bots.save({ name: "boxed", folder: "/home/dev/bot", machine: "mini" })
  const store = await bots.environment("boxed")
  await store.set("CLAUDE_CONFIG_DIR", "/private/config")
  await store.set("OTHER", "not-for-the-probe")
  await bots.tick()
  await bots.restart("boxed", "own")
  expect(probes).toHaveLength(2)
  for (const probe of probes) {
    expect(probe.on).toBe("mini")
    expect(probe.cwd).toBe("/home/dev/bot")
    expect(probe.env).toEqual({ THRONE_SESSION_CONFIG: "/private/config" })
    expect(JSON.stringify(probe.argv)).not.toContain("/private/config")
    expect(JSON.stringify(probe)).not.toContain("not-for-the-probe")
  }
  expect(runs).toHaveLength(2)
  for (const run of runs) {
    const argv = run.argv as string[]
    expect(argv.slice(0, 4)).toEqual(["fnox", "exec", "--", "claude"])
    expect(argv[argv.indexOf("--plugin-dir") + 1]).toMatch(
      /^\/remote\/\.throne\/mod\/[a-f0-9]{64}$/,
    )
  }
  expect(JSON.stringify(runs)).not.toContain("/private/config")
})

test("a bot checks the default configuration if fnox cannot list or read the config directory", async () => {
  const root = `${import.meta.dir}/../../../mod`
  const logs: string[] = []
  const mod = makeSessionMod(
    async () => {
      throw new Error("unexpected remote")
    },
    { THRONE_MOD_DIR: root, CLAUDE_CONFIG_DIR: `${root}/empty` },
    (line) => logs.push(line),
  )
  const { bots, runs, stores } = await world(undefined, mod)
  for (const name of ["unlisted", "unreadable"]) {
    stores.set(name, new Map([["CLAUDE_CONFIG_DIR", { value: "/unreadable", secret: false }]]))
    await bots.save({ name, folder: `/bots/${name}` })
  }
  await bots.tick()
  expect(runs).toHaveLength(2)
  for (const run of runs) expect(run.argv).toContain(root)
  expect(logs).toEqual(["throne mod on local: could not read fnox config, checking the default"])
})

test("a bot whose channels push through throne hands them its relay's address and token as it starts", async () => {
  const { bots, runs } = await world()
  await bots.save({ name: "plain", folder: "/bots/plain" })
  const chat = { channel: "throne-chat", pushViaThrone: true }
  await bots.save({ name: "pushing", folder: "/bots/pushing", ...chat })
  await bots.save({ name: "unprovisioned", folder: "/bots/u", ...chat })
  // Without throne-chat as its channel a pushed event would reach no session.
  await bots.save({ name: "chatless", folder: "/bots/c", pushViaThrone: true })
  await bots.tick()
  const env = (name: string) =>
    runs.find((run) => (run.labels as Record<string, string>)["throne.bot"] === name)?.env
  expect(env("plain")).toEqual(claudeEnv)
  expect(env("pushing")).toEqual({
    ...claudeEnv,
    THRONE_URL: "http://127.0.0.1:8787",
    THRONE_BOT: "pushing",
    THRONE_CHANNEL_TOKEN: "token-pushing",
  })
  // What it cannot be handed costs the push, never the launch.
  expect(env("unprovisioned")).toEqual(claudeEnv)
  expect(env("chatless")).toEqual(claudeEnv)
  expect((await bots.spec("pushing")).pushViaThrone).toBe(true)
  expect((await bots.spec("plain")).pushViaThrone).toBe(false)
})

test("the bot's own terminal is its newest live one on its machine, and unknown while herdr-core is not reached", async () => {
  const { bots, terminals, setConnected } = await world()
  await bots.save({ name: "jess", folder: "/bots/jess", autostart: false })
  expect(await bots.ownTerminal("jess")).toBeNull()
  terminals.push(
    { ...terminal("t4", "jess"), createdMs: 1 },
    { ...terminal("t9", "jess"), createdMs: 2 },
  )
  terminals.push({ ...terminal("macmini/t2", "jess"), createdMs: 3 })
  expect(await bots.ownTerminal("jess")).toBe("t9")
  expect(await bots.ownTerminal("nobody")).toBeNull()
  setConnected(false)
  expect(await bots.ownTerminal("jess")).toBeUndefined()
})

test("an omp bot's Claude Code arguments are omp's: effort is thinking, bypass is auto-approve", () => {
  expect(
    ompBotArgs([
      "--permission-mode",
      "bypassPermissions",
      "--effort",
      "low",
      "--verbose",
      "--permission-mode=plan",
      "--strict-mcp-config",
      "--mcp-config",
      ".mcp.json",
      "--dangerously-load-development-channels=server:x",
    ]),
  ).toEqual(["--auto-approve", "--thinking", "low", "--verbose"])
})

test("an omp bot runs omp with throne's extension, its model and its own servers, and pushes through throne", async () => {
  const { bots, runs } = await world()
  await bots.save({
    name: "flaco",
    folder: "/bots/flaco",
    harness: "omp",
    model: "refuseless/deepseek-v4.1-flash-1214",
    channel: "throne-chat",
    channels: ["whatsapp-channel"],
    args: ["--permission-mode", "bypassPermissions", "--effort", "low"],
  })
  expect((await bots.spec("flaco")).harness).toBe("omp")
  await bots.tick()
  const [run] = runs
  expect(run!.argv).toEqual([
    "omp",
    // Its channel servers keep running while it does (omp-bots.ts).
    "--config",
    "/home/.throne/omp/bot.yml",
    "--extension",
    "/home/.throne/omp/chat/throne.js",
    "--append-system-prompt",
    "how channels reach you",
    "--session-id",
    expect.stringMatching(/^[0-9a-f-]{36}$/),
    "--model",
    "refuseless/deepseek-v4.1-flash-1214",
    "--only-mcp",
    "throne-chat,whatsapp-channel",
    "--auto-approve",
    "--thinking",
    "low",
  ])
  expect((run!.labels as Record<string, string>)["throne.harness"]).toBe("omp")
  // Its channel servers can only reach omp through throne, so they always push there.
  expect(run!.env).toEqual({
    THRONE_SESSION: "1",
    THRONE_URL: "http://127.0.0.1:8390",
    THRONE_BOT: "flaco",
    THRONE_CHANNEL_TOKEN: "token-flaco",
  })
})

test("a bot moved to omp brings its Claude Code conversation over once, then resumes its omp session", async () => {
  const { bots, runs, imports } = await world()
  await bots.save({ name: "flaco", folder: "/bots/flaco", channel: "throne-chat" })
  await bots.tick()
  expect(runs[0]!.argv).toContain("claude")
  const saved = await bots.spec("flaco")
  await bots.save({ ...saved, harness: "omp" })
  // A restart may name the Claude Code session to bring over.
  await bots.restart("flaco", "6e0c47d9-9f7d-46db-8114-b405f63a0980")
  expect(imports).toEqual([["flaco", "6e0c47d9-9f7d-46db-8114-b405f63a0980"]])
  const imported = runs[1]!.argv as string[]
  expect(imported[0]).toBe("omp")
  expect(imported.slice(imported.indexOf("--resume"), imported.indexOf("--resume") + 2)).toEqual([
    "--resume",
    "/omp/sessions/flaco-imported.jsonl",
  ])
  // Its own session again, by its file, however often it restarts.
  await bots.restart("flaco")
  expect(imports).toHaveLength(1)
  expect(runs[2]!.argv).not.toContain("--continue")
  const resumed = runs[2]!.argv as string[]
  expect(resumed[resumed.indexOf("--resume") + 1]).toBe("/omp/sessions/flaco-imported.jsonl")
})

test("a fresh omp bot keeps the session id it was started under; one back on Claude Code goes on from there", async () => {
  const { bots, runs, imports } = await world()
  await bots.save({ name: "fresh", folder: "/bots/fresh", harness: "omp" })
  await bots.start("fresh")
  const id = (argv: unknown) => {
    const words = argv as string[]
    return words[words.indexOf("--session-id") + 1]
  }
  const first = id(runs[0]!.argv)
  expect(first).toMatch(/^[0-9a-f-]{36}$/)
  // A launch that died at once still resumes its own session, never a fresh one.
  await bots.restart("fresh")
  expect(id(runs[1]!.argv)).toBe(first)
  expect(imports).toEqual([])
  // Back on Claude Code, then on omp again: its Claude Code conversation comes over.
  await bots.save({ ...(await bots.spec("fresh")), harness: "claude" })
  await bots.restart("fresh")
  expect(runs[2]!.argv).toContain("claude")
  await bots.save({ ...(await bots.spec("fresh")), harness: "omp" })
  await bots.restart("fresh")
  expect(imports).toEqual([["fresh", null]])
})

test("an omp bot's import reads Claude Code's folder from its fnox store", async () => {
  const { bots, stores, configs } = await world()
  await bots.save({ name: "stored", folder: "/bots/stored" })
  stores.set(
    "stored",
    new Map([["CLAUDE_CONFIG_DIR", { value: "/bots/stored/.claude", secret: false }]]),
  )
  await bots.tick()
  await bots.save({ ...(await bots.spec("stored")), harness: "omp" })
  await bots.restart("stored")
  expect(configs).toEqual(["/bots/stored/.claude"])
})

test("an omp bot whose folder has no Claude Code session starts fresh; one that never ran imports nothing", async () => {
  const { bots, runs, imports } = await world()
  await bots.save({ name: "never-claude", folder: "/bots/n" })
  await bots.tick()
  await bots.save({ ...(await bots.spec("never-claude")), harness: "omp" })
  await bots.restart("never-claude")
  expect(imports).toEqual([["never-claude", null]])
  expect(runs[1]!.argv).not.toContain("--resume")
  expect(runs[1]!.argv).toContain("--session-id")
  await bots.save({ name: "brandnew", folder: "/bots/b", harness: "omp" })
  await bots.start("brandnew")
  expect(imports).toHaveLength(1)
})

test("an omp bot runs on this machine only, and a harness is claude or omp", async () => {
  const { bots } = await world()
  await expect(
    bots.save({ name: "far", folder: "/b", machine: "macmini", harness: "omp" }),
  ).rejects.toThrow("an omp bot runs on this machine only")
  await expect(bots.save({ name: "odd", folder: "/b", harness: "codex" as never })).rejects.toThrow(
    BotError,
  )
  await bots.save({ name: "plain", folder: "/b" })
  expect((await bots.spec("plain")).harness).toBe("claude")
})

test("a launch whose throne-chat entry was written is labelled as hearing typed lines", async () => {
  const answers = new Map([
    ["hears", async () => true],
    ["unconnected", async () => false],
    [
      "broken",
      async (): Promise<boolean> => {
        throw new Error("not JSON")
      },
    ],
  ])
  const written: string[] = []
  const { bots, runs, advance, crash } = await world(undefined, undefined, async (spec) => {
    written.push(spec.name)
    return answers.get(spec.name)!()
  })
  for (const name of answers.keys()) await bots.save({ name, folder: `/bots/${name}` })
  await bots.tick()
  const labels = (name: string) =>
    runs.findLast((one) => (one.labels as Record<string, string>)["throne.bot"] === name)?.labels
  expect(labels("hears")).toMatchObject({ "throne.chat": "lines" })
  expect(labels("unconnected")).not.toHaveProperty("throne.chat")
  // It starts all the same.
  expect(labels("broken")).toBeDefined()
  expect(labels("broken")).not.toHaveProperty("throne.chat")
  // Every start writes it again, a restart included.
  advance(120_000)
  crash()
  await bots.tick()
  expect(written).toHaveLength(6)
})
