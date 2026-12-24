import { afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import type { Bot } from "@throne/protocol"
import {
  ClaudeUpdates,
  claudeCodeOf,
  decide,
  dueDay,
  installedArgv,
  newer,
  nextRun,
  parseRunning,
  runningScript,
  versionIn,
} from "../src/claude-updates.ts"
import { botArgv } from "../src/bots.ts"
import { memoryStore } from "../src/store.ts"

const dbs: Db[] = []
afterEach(async () => {
  await Promise.all(dbs.splice(0).map((db) => db.close()))
})

const bot = (name: string, change: Partial<Bot> = {}): Bot => ({
  name,
  folder: `/bots/${name}`,
  machine: null,
  model: null,
  profile: null,
  channel: null,
  channels: [],
  args: [],
  autostart: true,
  ownMcpOnly: true,
  held: false,
  terminal: `t-${name}`,
  status: { state: "idle", kind: null, msg: null },
  error: null,
  hold: null,
  ...change,
})

// What each machine answers, as herdr-core's machine.exec would: the script
// run on it and its output.
async function world(options: { bots: Array<Bot>; now: number; enabled?: boolean }) {
  const db = await memoryStore()
  dbs.push(db)
  const restarts: Array<{ name: string; session: string | undefined }> = []
  const execs: Array<{ machine: string | null; argv: ReadonlyArray<string> }> = []
  // pid -> what its claude reports.
  const running = new Map<string, string>()
  const installed = new Map<string, string>()
  let clock = options.now
  const updates = new ClaudeUpdates({
    db,
    bots: async () => options.bots,
    restart: async (name, session) => {
      restarts.push({ name, session })
    },
    // Each bot's wrapper has a pid of its own, by its place in the list.
    foreground: async (terminal) => ({
      pid: 1000 + options.bots.findIndex((one) => one.terminal === terminal),
      name: "fnox",
    }),
    exec: async (machine, argv) => {
      execs.push({ machine, argv })
      if (argv[0] === "bash") {
        const version = installed.get(machine ?? "")
        return version
          ? { code: 0, stdout: `${version} (Claude Code)\n` }
          : { code: 127, stdout: "" }
      }
      // runningScript: argv[4] is the foreground pid, which names the bot.
      const name = options.bots[Number(argv[4]) - 1000]?.name
      const version = name === undefined ? undefined : running.get(name)
      if (name === undefined || version === undefined) return { code: 3, stdout: "" }
      return {
        code: 0,
        stdout: `pid 4242\nsession {"pid":4242,"sessionId":"s-${name}","version":"${version}","kind":"interactive"}\nexe /home/x/.local/share/claude/versions/${version}\n`,
      }
    },
    latest: async () => "2.1.340",
    now: () => clock,
  })
  if (options.enabled !== false) {
    await updates.update({ enabled: true, time: "04:00", timezone: "America/Los_Angeles" })
  }
  return {
    db,
    updates,
    restarts,
    execs,
    running,
    installed,
    pass: () => updates.tick(),
    at: (ms: number) => {
      clock = ms
    },
  }
}

// 04:10 in Los Angeles on 2026-11-29 (PST, UTC-8).
const inWindow = Date.UTC(2026, 10, 29, 12, 10)

test("versions are read from both programs' spellings and compared by number", () => {
  expect(versionIn("2.1.332 (Claude Code)")).toBe("2.1.332")
  expect(versionIn("/home/s/.local/share/claude/versions/2.1.326 (deleted)")).toBe("2.1.326")
  expect(versionIn("nothing")).toBeUndefined()
  expect(newer("2.1.332", "2.1.326")).toBe(true)
  expect(newer("2.10.0", "2.9.9")).toBe(true)
  expect(newer("2.1.326", "2.1.326")).toBe(false)
  // An older install than it runs (a PATH finding another claude) never restarts it.
  expect(newer("2.1.300", "2.1.326")).toBe(false)
  expect(newer(undefined, "2.1.326")).toBe(false)
})

test("the running version is Claude Code's own record of the process, the binary when it has none", () => {
  const both = parseRunning(
    'pid 3374745\nsession {"pid":3374745,"sessionId":"b0ef","version":"2.1.332"}\nexe /home/s/.local/share/claude/versions/2.1.330\n',
  )
  expect(both).toEqual({ pid: 3374745, version: "2.1.332", source: "session", session: "b0ef" })
  // macOS: no /proc, the record alone.
  expect(parseRunning('pid 31845\nsession {"pid":31845,"version":"2.1.326"}\n')?.version).toBe(
    "2.1.326",
  )
  // No record (an older Claude Code, or one being written): the versioned binary.
  expect(
    parseRunning("pid 7\nsession {not json\nexe /h/.local/share/claude/versions/2.1.329\n"),
  ).toEqual({ pid: 7, version: "2.1.329", source: "exe", session: undefined })
  // A record of an earlier process with the same pid is not this one's.
  expect(
    parseRunning(
      'pid 7\nsession {"pid":8,"version":"2.1.1","sessionId":"old"}\nexe /h/.local/share/claude/versions/2.1.329\n',
    ),
  ).toEqual({ pid: 7, version: "2.1.329", source: "exe", session: undefined })
  // An npm install runs node: its binary says nothing.
  expect(parseRunning("pid 7\nexe /usr/bin/node\n")?.version).toBeUndefined()
  expect(parseRunning("")).toBeUndefined()
})

test("the scripts find claude under its wrapper and ask the launch's login shell", () => {
  expect(runningScript).toContain('pgrep -P "$1" -x claude')
  expect(runningScript).toContain("/sessions/$p.json")
  expect(runningScript).toContain("/proc/$p/exe")
  expect(installedArgv.slice(0, 2)).toEqual(["bash", "-lic"])
})

test("a bot is restarted only when it is behind and herdr-core says it is between turns", () => {
  const idle = bot("a")
  expect(decide(idle, "2.1.326", "2.1.332").verdict).toBe("restart")
  expect(
    decide(bot("a", { status: { state: "done", kind: null, msg: null } }), "2.1.326", "2.1.332")
      .verdict,
  ).toBe("restart")
  expect(
    decide(bot("a", { status: { state: "working", kind: null, msg: null } }), "2.1.326", "2.1.332")
      .verdict,
  ).toBe("busy")
  expect(
    decide(bot("a", { status: { state: "blocked", kind: null, msg: "?" } }), "2.1.326", "2.1.332")
      .reason,
  ).toContain("waiting on its person")
  // No status from herdr-core is not idle.
  expect(decide(bot("a", { status: null }), "2.1.326", "2.1.332").verdict).toBe("busy")
  expect(decide(idle, "2.1.332", "2.1.332").verdict).toBe("current")
  expect(decide(bot("a", { held: true }), "2.1.326", "2.1.332").verdict).toBe("stopped")
  expect(
    decide(bot("a", { hold: { until: null, reason: "x" } }), "2.1.326", "2.1.332").verdict,
  ).toBe("stopped")
  expect(decide(bot("a", { terminal: null }), "2.1.326", "2.1.332").verdict).toBe("stopped")
  expect(decide(idle, undefined, "2.1.332").verdict).toBe("unknown")
  expect(decide(idle, "2.1.326", undefined).verdict).toBe("unknown")
})

test("the window opens at the chosen time in the chosen zone and lasts three hours", () => {
  const s = { enabled: true, time: "04:00", timezone: "America/Los_Angeles" }
  expect(dueDay(s, Date.UTC(2026, 10, 29, 11, 59))).toBeUndefined()
  expect(dueDay(s, Date.UTC(2026, 10, 29, 12, 0))).toBe("2026-11-29")
  expect(dueDay(s, Date.UTC(2026, 10, 29, 14, 59))).toBe("2026-11-29")
  expect(dueDay(s, Date.UTC(2026, 10, 29, 15, 0))).toBeUndefined()
  expect(dueDay({ ...s, enabled: false }, inWindow)).toBeUndefined()
  // A late window runs past midnight and keeps its own day.
  const late = { ...s, time: "23:30", timezone: "UTC" }
  expect(dueDay(late, Date.UTC(2026, 10, 30, 1, 0))).toBe("2026-11-29")
  expect(dueDay(late, Date.UTC(2026, 10, 30, 2, 31))).toBeUndefined()
  expect(nextRun(s, Date.UTC(2026, 10, 29, 11, 0))).toBe(Date.UTC(2026, 10, 29, 12, 0))
  expect(nextRun(s, inWindow)).toBe(Date.UTC(2026, 10, 30, 12, 0))
})

test("settings: off by default, validated, merged", async () => {
  const { updates } = await world({ bots: [], now: inWindow, enabled: false })
  expect((await updates.settings()).enabled).toBe(false)
  expect((await updates.settings()).time).toBe("04:00")
  await expect(updates.update({ time: "4am" })).rejects.toThrow("HH:MM")
  await expect(updates.update({ timezone: "Mars/Olympus" })).rejects.toThrow("IANA")
  await updates.update({ timezone: "Europe/Berlin" })
  expect(await updates.settings()).toMatchObject({ enabled: false, timezone: "Europe/Berlin" })
  await updates.update({ enabled: true })
  expect(await updates.settings()).toMatchObject({
    enabled: true,
    time: "04:00",
    timezone: "Europe/Berlin",
  })
})

test("the daily run restarts one idle bot a pass onto its own session, and records it", async () => {
  const bots = [bot("a"), bot("b")]
  const w = await world({ bots, now: inWindow })
  w.running.set("a", "2.1.326")
  w.running.set("b", "2.1.326")
  w.installed.set("", "2.1.332")
  await w.pass()
  expect(w.restarts).toEqual([{ name: "a", session: "s-a" }])
  await w.pass()
  expect(w.restarts).toEqual([
    { name: "a", session: "s-a" },
    { name: "b", session: "s-b" },
  ])
  const record = await claudeCodeOf(w.db, "a")
  expect(record).toMatchObject({ running: "2.1.326", installed: "2.1.332", latest: "2.1.340" })
  expect(record?.updated).toMatchObject({ from: "2.1.326", to: "2.1.332" })
  // Back on the new version: the next pass reads it for its page, and restarts nothing again.
  w.running.set("a", "2.1.332")
  await w.pass()
  expect(w.restarts.length).toBe(2)
  expect(await claudeCodeOf(w.db, "a")).toMatchObject({ running: "2.1.332", installed: "2.1.332" })
})

test("a busy bot is tried again until it is idle; a current, stopped or held one is left alone", async () => {
  const busy = bot("busy", { status: { state: "working", kind: null, msg: null } })
  const bots = [
    busy,
    bot("current"),
    bot("stopped", { held: true, terminal: null }),
    bot("held", { hold: { until: null, reason: "maintenance" } }),
  ]
  const w = await world({ bots, now: inWindow })
  w.running.set("busy", "2.1.326")
  w.running.set("current", "2.1.332")
  w.running.set("held", "2.1.326")
  w.installed.set("", "2.1.332")
  await w.pass()
  expect(w.restarts).toEqual([])
  // Its turn ends: the next pass restarts it.
  bots[0] = { ...busy, status: { state: "done", kind: null, msg: null } }
  await w.pass()
  expect(w.restarts.map((one) => one.name)).toEqual(["busy"])
})

test("outside the window, or with the setting off, nothing is read or restarted", async () => {
  const w = await world({ bots: [bot("a")], now: Date.UTC(2026, 10, 29, 20, 0) })
  w.running.set("a", "2.1.326")
  w.installed.set("", "2.1.332")
  await w.pass()
  expect(w.restarts).toEqual([])
  expect(w.execs).toEqual([])
  const off = await world({ bots: [bot("a")], now: inWindow, enabled: false })
  off.running.set("a", "2.1.326")
  off.installed.set("", "2.1.332")
  await off.pass()
  expect(off.restarts).toEqual([])
})

test("a bot on another machine is read there, against that machine's install", async () => {
  const bots = [bot("far", { machine: "macmini", terminal: "macmini/t2" })]
  const w = await world({ bots, now: inWindow })
  w.running.set("far", "2.1.326")
  w.installed.set("macmini", "2.1.332")
  await w.pass()
  expect(w.execs.every((one) => one.machine === "macmini")).toBe(true)
  expect(w.restarts.map((one) => one.name)).toEqual(["far"])
})

test("the view is a dry run: what each bot would do, nothing restarted", async () => {
  const bots = [bot("a"), bot("b", { status: { state: "working", kind: null, msg: null } })]
  const w = await world({ bots, now: inWindow })
  w.running.set("a", "2.1.326")
  w.running.set("b", "2.1.326")
  w.installed.set("", "2.1.332")
  const view = await w.updates.view()
  expect(view.bots.map((one) => [one.name, one.would])).toEqual([
    ["a", "restart"],
    ["b", "busy"],
  ])
  expect(view.inWindow).toBe(true)
  expect(view.latest).toBe("2.1.340")
  expect(w.restarts).toEqual([])
})

test("a restart resumes the very session it ran", () => {
  const spec = { name: "a", folder: "/f", machine: null, model: null, channel: null, args: [] }
  expect(botArgv(spec, true, null, "abc-123").slice(0, 3)).toEqual([
    "claude",
    "--resume",
    "abc-123",
  ])
  expect(botArgv(spec, true).slice(0, 2)).toEqual(["claude", "--continue"])
  expect(botArgv(spec, false, null, "abc").includes("--resume")).toBe(false)
})
