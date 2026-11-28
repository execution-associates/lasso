import type { Bot } from "@lasso/protocol"
import { describe, expect, it } from "vitest"
import { botsOf, checkDraft, draftOf, emptyDraft, stateOf, whereOf } from "./bots.ts"
import { blocked, bot as botTerminal, working } from "./fleet.fixtures.ts"

const draft = { ...emptyDraft, name: "stub", folder: "/home/me/bots/stub/" }

const bot = (fields: Partial<Bot> = {}): Bot => ({
  name: "stub",
  folder: "/home/me/bots/stub",
  machine: null,
  model: null,
  channel: null,
  args: [],
  shellSandbox: false,
  shellHosts: [],
  autostart: true,
  sandbox: false,
  forwards: [],
  env: {},
  held: false,
  terminal: null,
  status: null,
  ...fields,
})

describe("checkDraft", () => {
  it("turns what was typed into the settings the server takes", () => {
    const checked = checkDraft({
      ...draft,
      model: " opus ",
      channel: "parley",
      args: "--verbose\n\n--add-dir /tmp/a b\n",
      env: [
        { name: "TOKEN", reference: "op://vault/item/field" },
        { name: "", reference: "" },
      ],
    })
    expect(checked).toEqual({
      ok: true,
      spec: {
        name: "stub",
        folder: "/home/me/bots/stub",
        machine: null,
        model: "opus",
        channel: "parley",
        args: ["--verbose", "--add-dir /tmp/a b"],
        shellSandbox: false,
        shellHosts: [],
        autostart: true,
        sandbox: false,
        forwards: [],
        env: { TOKEN: "op://vault/item/field" },
      },
    })
  })

  it("refuses a name the server would refuse", () => {
    for (const name of ["", "Stub", "-stub", "my bot", "a".repeat(32)]) {
      expect(checkDraft({ ...draft, name })).toMatchObject({ ok: false, field: "name" })
    }
    expect(checkDraft({ ...draft, name: "a".repeat(31) }).ok).toBe(true)
  })

  it("refuses a folder that is not absolute", () => {
    expect(checkDraft({ ...draft, folder: "bots/stub" })).toMatchObject({ field: "folder" })
  })

  it("refuses a variable with a bad name, a repeat, or no reference", () => {
    const withEnv = (...env: Array<[string, string]>) =>
      checkDraft({ ...draft, env: env.map(([name, reference]) => ({ name, reference })) })
    expect(withEnv(["1BAD", "env:X"])).toMatchObject({ field: "env" })
    expect(withEnv(["A", "env:X"], ["A", "env:Y"])).toMatchObject({ field: "env" })
    expect(withEnv(["A", ""])).toMatchObject({ field: "env" })
  })

  it("reads forwards only for a sandbox, which names its own machine", () => {
    expect(checkDraft({ ...draft, forwards: "nope" }, "box").ok).toBe(true)
    const sandboxed = { ...draft, sandbox: true }
    expect(checkDraft({ ...sandboxed, forwards: "8390, 8391 9000" }, "box")).toMatchObject({
      ok: true,
      spec: { forwards: [8390, 8391, 9000], machine: null },
    })
    expect(checkDraft({ ...sandboxed, forwards: "70000" })).toMatchObject({ field: "forwards" })
    expect(checkDraft(draft, "box")).toMatchObject({ spec: { machine: "box" } })
  })

  it("reads the shell's hosts only while its sandbox is on", () => {
    expect(checkDraft({ ...draft, shellHosts: "github.com" })).toMatchObject({
      spec: { shellSandbox: false, shellHosts: [] },
    })
    expect(
      checkDraft({ ...draft, shellSandbox: true, shellHosts: "github.com, *.npmjs.org" }),
    ).toMatchObject({ spec: { shellSandbox: true, shellHosts: ["github.com", "*.npmjs.org"] } })
  })

  it("a bot's settings survive the trip through the form", () => {
    const spec = {
      name: "stub",
      folder: "/b",
      machine: "box",
      model: "opus",
      channel: "parley",
      args: ["--a", "--b c"],
      shellSandbox: true,
      shellHosts: ["github.com", "*.npmjs.org"],
      autostart: false,
      sandbox: false,
      forwards: [],
      env: { A: "env:A" },
    }
    expect(checkDraft(draftOf(spec), spec.machine)).toEqual({ ok: true, spec })
  })
})

describe("botsOf", () => {
  it("reads a list, and one from a server that does not know the newest settings", () => {
    const { shellSandbox: _a, shellHosts: _b, ...older } = bot()
    expect(botsOf({ bots: [older, bot({ name: "new", shellSandbox: true })] })).toEqual([
      bot(),
      bot({ name: "new", shellSandbox: true }),
    ])
    expect(() => botsOf({ bots: [{ name: "half" }] })).toThrow()
    expect(() => botsOf({})).toThrow()
  })
})

describe("a bot's state", () => {
  it("says where it runs", () => {
    expect(whereOf(bot())).toBe("this machine")
    expect(whereOf(bot({ machine: "box" }))).toBe("box")
    expect(whereOf(bot({ sandbox: true, machine: "lasso-bot-stub" }))).toBe("sandbox")
  })

  it("a held bot is stopped by you", () => {
    expect(stateOf(bot({ held: true }), [])).toEqual({
      attention: "quiet",
      running: false,
      text: "Stopped by you",
    })
  })

  it("one that is not up is starting, or not running when lasso leaves it alone", () => {
    expect(stateOf(bot(), []).text).toBe("Starting…")
    expect(stateOf(bot({ autostart: false }), []).text).toBe("Not running")
  })

  it("the live fleet says how a running bot is, ahead of the list", () => {
    const stale = bot({ terminal: "t5", status: { state: "idle", kind: null, msg: null } })
    expect(stateOf(stale, [botTerminal("stub", "t5", working("t5"))])).toMatchObject({
      attention: "working",
      running: true,
      text: "Working",
    })
    const asking = botTerminal("stub", "t5", blocked("t5", 1, "answer: Ship it? (Yes · No)"))
    expect(stateOf(stale, [asking])).toMatchObject({ attention: "needs-you", text: "Ship it?" })
    expect(stateOf(stale, [])).toMatchObject({ attention: "quiet", running: true, text: "Running" })
  })
})
