import { afterAll, afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Fleet, inboxItems, type Terminal } from "@throne/protocol"
import {
  type AlertConfig,
  Alerts,
  blankState,
  effectiveConfig,
  alertDefaults,
  evalHealth,
  type Health,
  scrub,
  type Signals,
  stepAlert,
  webhookSignature,
} from "../src/alerts.ts"
import { alertActions } from "../src/api-alerts.ts"
import { runAction } from "../src/actions.ts"
import { memoryStore } from "../src/store.ts"

const dbs: Db[] = []
afterEach(async () => {
  await Promise.all(dbs.splice(0).map((db) => db.close()))
})
const fresh = async (): Promise<Db> => {
  const db = await memoryStore()
  dbs.push(db)
  return db
}

const cfg: AlertConfig = effectiveConfig(alertDefaults, null)
const signals = (over: Partial<Signals> = {}): Signals => ({
  stopped: false,
  starting: false,
  terminal: true,
  reporting: true,
  channel: true,
  channelAge: 5_000,
  queued: 0,
  checks: [],
  ...over,
})

test("health: each state from its signals", () => {
  expect(evalHealth(signals()).state).toBe("ok")
  expect(evalHealth(signals({ stopped: true })).state).toBe("stopped")
  expect(evalHealth(signals({ hostErr: "down" })).state).toBe("unknown")
  expect(evalHealth(signals({ terminal: false })).state).toBe("gone")
  expect(evalHealth(signals({ terminal: false, starting: true })).state).toBe("starting")
  expect(evalHealth(signals({ terminal: false, launchError: "no fnox" })).reason).toContain(
    "no fnox",
  )
  // Nothing reporting and a silent channel: a shell, not Claude Code.
  expect(evalHealth(signals({ reporting: false, channelAge: 300_000 })).state).toBe("shell")
  // Nothing reporting but the channel polls: Claude Code is there.
  expect(evalHealth(signals({ reporting: false })).state).toBe("ok")
  const deaf = evalHealth(signals({ channelAge: 200_000 }))
  expect(deaf.state).toBe("deaf")
  expect(deaf.reason).toContain("last reached its terminal 200s ago")
  expect(evalHealth(signals({ channelAge: -1 })).reason).toContain("never reached its terminal")
  expect(evalHealth(signals({ queued: 42 })).reason).toContain("chat event 42")
  expect(evalHealth(signals({ checks: ["bridge: answered HTTP 500"] })).state).toBe("deaf")
  // Without throne-chat, a silent channel says nothing.
  expect(evalHealth(signals({ channel: false, channelAge: -1 })).state).toBe("ok")
  // A fresh launch is not judged deaf for a channel that has not polled yet.
  expect(evalHealth(signals({ starting: true, channelAge: -1 })).state).toBe("starting")
  // Reporting and hearing inside the grace is up, so a recovery is not held back.
  expect(evalHealth(signals({ starting: true })).state).toBe("ok")
  // Its relay polls, but another channel cannot reach throne: deaf, naming that channel.
  const lost =
    "whatsapp-channel (pid 11) pushes to http://127.0.0.1:8090, but throne is at http://127.0.0.1:8390"
  expect(evalHealth(signals({ channels: [lost] }))).toEqual({ state: "deaf", reason: lost })
  // A launch's channels are still starting inside its grace.
  expect(evalHealth(signals({ starting: true, channels: [lost] })).state).toBe("ok")
  expect(evalHealth(signals({ queued: 7, queuedFrom: "gmail-channel" })).reason).toBe(
    "an event gmail-channel pushed (chat event 7) is still waiting to be delivered",
  )
})

/** Steps a state through (health, held, at) and collects the events. */
function run(steps: ReadonlyArray<[Health, boolean, number]>, c = cfg) {
  let st = { ...blankState("b"), state: "ok", since: new Date(0).toISOString() }
  const events: Array<string> = []
  for (const [h, held, at] of steps) {
    const out = stepAlert(st, h, held, c, at)
    st = out.state
    if (out.event) events.push(`${at / 1000}:${out.event}`)
  }
  return { st, events }
}

const ok: Health = { state: "ok" }
const gone: Health = { state: "gone", reason: "no terminal" }
const deaf: Health = { state: "deaf", reason: "channel silent" }
const starting: Health = { state: "starting" }
const stopped: Health = { state: "stopped" }

test("transitions: down only after down_after, recovered only after up_after", () => {
  const { st, events } = run([
    [gone, false, 0],
    [gone, false, 60_000],
    [gone, false, 119_000],
    [gone, false, 120_000],
    [gone, false, 150_000],
    [ok, false, 200_000],
    [ok, false, 230_000],
    [ok, false, 260_000],
  ])
  expect(events).toEqual(["120:down", "260:recovered"])
  expect(st.down).toBe(false)
})

test("transitions: a relaunch inside down_after pages nobody", () => {
  const { events } = run([
    [gone, false, 0],
    [starting, false, 30_000],
    [ok, false, 60_000],
    [ok, false, 500_000],
  ])
  expect(events).toEqual([])
})

test("transitions: starting is neutral, so a crash loop still pages", () => {
  const { events } = run([
    [gone, false, 0],
    [starting, false, 40_000],
    [gone, false, 80_000],
    [starting, false, 110_000],
    [gone, false, 125_000],
  ])
  expect(events).toEqual(["125:down"])
})

test("transitions: a bad tick while recovering restarts up_after; reminders are capped", () => {
  const c = { ...cfg, remindEvery: 300_000, remindMax: 2 }
  const { events } = run(
    [
      [gone, false, 0],
      [gone, false, 120_000],
      [ok, false, 130_000],
      [gone, false, 170_000],
      [ok, false, 180_000],
      [ok, false, 230_000],
      [gone, false, 235_000],
      [gone, false, 420_000],
      [gone, false, 720_000],
      [gone, false, 1_020_000],
      [gone, false, 1_320_000],
    ],
    c,
  )
  expect(events).toEqual(["120:down", "420:reminder", "720:reminder"])
})

test("holds: gone while held pages nobody, and a hold resolves an outage at once", () => {
  expect(
    run([
      [gone, true, 0],
      [gone, true, 500_000],
    ]).events,
  ).toEqual([])
  expect(
    run([
      [gone, false, 0],
      [gone, false, 120_000],
      [gone, true, 130_000],
    ]).events,
  ).toEqual(["120:down", "130:recovered"])
  // A stop resolves it too.
  expect(
    run([
      [gone, false, 0],
      [gone, false, 120_000],
      [stopped, false, 125_000],
    ]).events,
  ).toEqual(["120:down", "125:recovered"])
})

test("holds: nothing about a held bot alerts, deaf included, and a hold resolves a deaf outage", () => {
  expect(
    run([
      [deaf, true, 0],
      [deaf, true, 120_000],
    ]).events,
  ).toEqual([])
  expect(
    run([
      [deaf, false, 0],
      [deaf, false, 120_000],
      [deaf, true, 125_000],
    ]).events,
  ).toEqual(["120:down", "125:recovered"])
})

test("unknown waits three windows before it pages", () => {
  const unknown: Health = { state: "unknown", reason: "herdr-core is not connected" }
  expect(
    run([
      [unknown, false, 0],
      [unknown, false, 300_000],
      [unknown, false, 359_000],
      [unknown, false, 360_000],
    ]).events,
  ).toEqual(["360:down"])
})

test("scrubbing: never a URL's path or a secret's value", () => {
  const secret = "s3cr3t-ping-token"
  const out = scrub(
    new Error(`failed POST https://hooks.example.com/services/T0/B0/${secret} with ${secret}`),
    {
      url: `https://hooks.example.com/services/T0/B0/${secret}`,
      ping_secret: secret,
    },
  )
  expect(out).not.toContain(secret)
  expect(out).not.toContain("/services/")
  expect(scrub(new Error("x".repeat(500))).length).toBeLessThan(310)
})

// ---- the engine, end to end against a local receiver ----

const hits: Array<{ path: string; auth: string | null; body: string; headers: Headers }> = []
let failNext = 0
const receiver = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (request) => {
    const url = new URL(request.url)
    hits.push({
      path: url.pathname,
      auth: request.headers.get("authorization"),
      body: await request.text(),
      headers: request.headers,
    })
    if (failNext > 0) {
      failNext--
      return new Response("nope", { status: 500 })
    }
    return new Response("ok")
  },
})
afterAll(() => receiver.stop(true))
const base = `http://127.0.0.1:${receiver.port}`

const botTerminal = (
  bot: string,
  status: Terminal["status"] = { state: "idle", kind: null, msg: null },
): Terminal => ({
  address: "t1",
  name: null,
  title: "",
  cwd: "/bots/x",
  program: "fnox",
  live: true,
  status,
  statusMs: null,
  turn: 0,
  labels: { "throne.kind": "bot", "throne.bot": bot },
  cols: 80,
  rows: 24,
  createdMs: 0,
})

async function world(askedAt?: () => number | undefined) {
  const db = await fresh()
  const dir = mkdtempSync(join(tmpdir(), "alerts-"))
  let clock = 1_800_000_000_000
  const terminals: Array<Terminal> = []
  const pushed: Array<string> = []
  const alerts = new Alerts({
    db,
    keyFile: join(dir, "alert-secrets.key"),
    fleet: (): Fleet => ({ core: "test", connected: true, terminals }),
    launchedAt: () => undefined,
    launchError: () => undefined,
    ...(askedAt ? { askedAt: () => askedAt() } : {}),
    push: async (kind, notice) => {
      pushed.push(`${kind}:${notice.title}`)
      return 1
    },
    now: () => clock,
    retryDelays: [0, 0, 0],
  })
  await db.run(
    "INSERT INTO bots (name, folder, channel, created_ms) VALUES ('tester', '/bots/x', NULL, 0)",
  )
  const tick = async (ms = 5000) => {
    clock += ms
    await alerts.tick()
    await alerts.settle()
  }
  return { db, dir, alerts, terminals, pushed, tick, advance: (ms: number) => (clock += ms) }
}

test("channels: secrets are sealed at rest, never returned, kept on an update", async () => {
  const w = await world()
  const secret = "hook-secret-value-123"
  const made = await w.alerts.createChannel({
    kind: "webhook",
    name: "ops",
    secrets: { url: `${base}/hook/${secret}`, signing_secret: "sign-me-please" },
  })
  expect(made.secrets_set).toEqual(["signing_secret", "url"])
  expect(JSON.stringify(await w.alerts.channels())).not.toContain(secret)
  expect(made.target).toBe(base)
  const row = await w.db.get<{ secret: string }>("SELECT secret FROM alert_channels")
  expect(row?.secret.startsWith("v1:")).toBe(true)
  expect(row?.secret).not.toContain(secret)
  expect(readFileSync(join(w.dir, "alert-secrets.key"), "utf8").length).toBeGreaterThan(40)
  // A save that leaves a secret out keeps it; "" clears one.
  const renamed = await w.alerts.updateChannel(made.id, {
    name: "ops 2",
    secrets: { signing_secret: "" },
  })
  expect(renamed.secrets_set).toEqual(["url"])
  hits.length = 0
  expect(await w.alerts.testChannel(made.id)).toEqual({ ok: true })
  expect(hits[0]?.path).toBe(`/hook/${secret}`)
  await expect(w.alerts.updateChannel(made.id, { kind: "slack" })).rejects.toThrow("cannot change")
  await expect(
    w.alerts.createChannel({
      kind: "heartbeat",
      config: { bot: "tester" },
      secrets: { url: base },
    }),
  ).rejects.toThrow("ping secret")
  // A failed test says why without the URL.
  failNext = 1
  const failed = await w.alerts.testChannel(made.id)
  expect(failed.ok).toBe(false)
  expect(failed.error).toContain("HTTP 500")
  expect(failed.error).not.toContain(secret)
})

test("the tick: a bot gone past down_after alerts its channels and the admin, then recovers", async () => {
  const w = await world()
  const hook = await w.alerts.createChannel({
    kind: "webhook",
    secrets: { url: `${base}/down`, signing_secret: "k3y" },
  })
  await w.alerts.updateSettings({ channels: [hook.id] })
  w.terminals.push(botTerminal("tester"))
  await w.tick()
  expect((await w.alerts.stateOf("tester"))?.state).toBe("ok")
  // Its process is killed.
  w.terminals.length = 0
  hits.length = 0
  await w.tick()
  expect((await w.alerts.stateOf("tester"))?.state).toBe("gone")
  await w.tick(60_000)
  expect(hits).toEqual([])
  await w.tick(60_000)
  expect((await w.alerts.stateOf("tester"))?.down).toBe(true)
  expect(w.pushed).toEqual(["bot_down:tester is gone"])
  const sent = hits.find((one) => one.path === "/down")
  expect(sent).toBeDefined()
  const body = JSON.parse(sent?.body ?? "{}")
  expect(body).toMatchObject({ type: "down", bot: "tester", state: "gone", path: "/bot/tester" })
  // Signed over its timestamp.
  const ts = sent?.headers.get("x-lasso-timestamp") ?? ""
  expect(sent?.headers.get("x-lasso-signature")).toBe(webhookSignature("k3y", ts, sent?.body ?? ""))
  // Back: recovered after up_after, once; the admin's devices are not told
  // (the down card and notification just go) unless recoveries push.
  w.terminals.push(botTerminal("tester"))
  await w.tick()
  await w.tick(30_000)
  expect(w.pushed.length).toBe(1)
  await w.tick(35_000)
  expect(w.pushed).toEqual(["bot_down:tester is gone"])
  expect((await w.alerts.deliveries("tester")).map((d) => `${d.event}:${d.status}`)).toEqual([
    "recovered:sent",
    "down:sent",
  ])
  // Recoveries pushed when asked for.
  await w.alerts.updateSettings({ push_recovered: true })
  w.terminals.length = 0
  await w.tick()
  await w.tick(130_000)
  w.terminals.push(botTerminal("tester"))
  await w.tick()
  await w.tick(65_000)
  expect(w.pushed).toEqual([
    "bot_down:tester is gone",
    "bot_down:tester is gone",
    "bot_recovered:tester recovered",
  ])
  // A bot alerted "off" routes nothing and pushes nothing.
  await w.alerts.setBotAlerts("tester", { mode: "off" })
  w.terminals.length = 0
  await w.tick()
  await w.tick(130_000)
  expect(w.pushed.length).toBe(3)
})

test("the tick: a bot throne was asked to restart is not alerted while it comes back", async () => {
  let asked: number | undefined
  const w = await world(() => asked)
  w.terminals.push(botTerminal("tester"))
  await w.tick()
  // Save & restart, restart_bot or a migration's cutover: gone, then up behind a dialog.
  asked = w.advance(0)
  w.terminals.length = 0
  await w.tick()
  await w.tick(60_000)
  w.terminals.push(botTerminal("tester", null))
  await w.tick(60_000)
  await w.tick(50_000)
  expect((await w.alerts.stateOf("tester"))?.down).toBe(false)
  expect(w.pushed).toEqual([])
  // Past the grace, a bot still not back is alerted.
  w.terminals.length = 0
  await w.tick(20_000)
  await w.tick(125_000)
  expect(w.pushed).toEqual(["bot_down:tester is gone"])
})

test("the tick: a down bot restarted that fails again is pushed again, its outage unbroken", async () => {
  let asked: number | undefined
  const w = await world(() => asked)
  const hook = await w.alerts.createChannel({ kind: "webhook", secrets: { url: `${base}/again` } })
  await w.alerts.updateSettings({ channels: [hook.id] })
  w.terminals.push(botTerminal("tester"))
  await w.tick()
  w.terminals.length = 0
  await w.tick()
  await w.tick(125_000)
  expect(w.pushed).toEqual(["bot_down:tester is gone"])
  // Restart pressed: starting, out of the Inbox, its push closed.
  asked = w.advance(0)
  await w.tick()
  expect((await w.alerts.stateOf("tester"))?.state).toBe("starting")
  // It never came back: past the grace it is gone again, back in the Inbox, and pushed.
  hits.length = 0
  await w.tick(180_000)
  expect((await w.alerts.stateOf("tester"))?.down).toBe(true)
  expect(w.pushed).toEqual(["bot_down:tester is gone", "bot_down:tester is gone"])
  // Its channels heard of one outage, not two.
  expect(hits.filter((one) => one.path === "/again")).toEqual([])
  await w.tick()
  expect(w.pushed.length).toBe(2)
})

test("the tick: a delivery is retried, and its error stored scrubbed", async () => {
  const w = await world()
  const secret = "retry-secret-path"
  const hook = await w.alerts.createChannel({
    kind: "slack",
    secrets: { webhook_url: `${base}/${secret}` },
  })
  await w.alerts.updateSettings({ channels: [hook.id] })
  await w.tick()
  failNext = 2
  await w.tick(130_000)
  const [d] = await w.alerts.deliveries("tester")
  expect(d).toMatchObject({ event: "down", status: "sent", attempts: 3 })
  failNext = 5
  w.terminals.push(botTerminal("tester"))
  await w.tick()
  await w.tick(65_000)
  const [again] = await w.alerts.deliveries("tester")
  expect(again).toMatchObject({ event: "recovered", status: "failed", attempts: 3 })
  expect(again?.error).toContain("HTTP 500")
  expect(JSON.stringify(await w.alerts.channels())).not.toContain(secret)
  failNext = 0
})

test("heartbeats: ping while up with the ping secret, silent while down, paused while stopped or held", async () => {
  const w = await world()
  w.terminals.push(botTerminal("tester"))
  await w.alerts.createChannel({
    kind: "heartbeat",
    config: { bot: "tester", every: "60" },
    secrets: { url: `${base}/ping/tok`, ping_secret: "ps-123" },
  })
  hits.length = 0
  await w.tick()
  // First sight re-asserts "resumed": ping, resume, ping.
  expect(hits.map((h) => h.path)).toEqual(["/ping/tok", "/ping/tok/resume", "/ping/tok"])
  expect(hits.every((h) => h.auth === "Bearer ps-123")).toBe(true)
  hits.length = 0
  await w.tick(30_000)
  expect(hits).toEqual([])
  await w.tick(31_000)
  expect(hits.map((h) => h.path)).toEqual(["/ping/tok"])
  // Gone: silent, then the reason to /report once alerted down.
  w.terminals.length = 0
  hits.length = 0
  await w.tick()
  await w.tick(65_000)
  expect(hits).toEqual([])
  await w.tick(65_000)
  expect(hits.map((h) => h.path)).toEqual(["/ping/tok/report"])
  // Stopped by hand: the outage is resolved and the monitor paused.
  await w.db.run("UPDATE bots SET held = 1")
  hits.length = 0
  await w.tick()
  expect(hits.map((h) => h.path).sort()).toEqual(["/ping/tok", "/ping/tok/pause"])
  hits.length = 0
  await w.tick(120_000)
  expect(hits).toEqual([])
  // Started again and up: resumed, pinged.
  await w.db.run("UPDATE bots SET held = 0")
  w.terminals.push(botTerminal("tester"))
  await w.tick()
  expect(hits.map((h) => h.path)).toEqual(["/ping/tok", "/ping/tok/resume", "/ping/tok"])
  // Held: paused, though it is still running.
  hits.length = 0
  await w.alerts.hold("tester", { minutes: 30, reason: "maintenance" })
  await w.tick()
  expect(hits.map((h) => h.path)).toEqual(["/ping/tok/pause"])
  expect(JSON.parse(hits[0]?.body ?? "{}").report.reason).toBe("held: maintenance")
  await w.alerts.release("tester")
  hits.length = 0
  await w.tick()
  expect(hits.map((h) => h.path)).toEqual(["/ping/tok", "/ping/tok/resume", "/ping/tok"])
})

test("the actions: hold, release, settings and channels as tools; a bad value is a 400", async () => {
  const w = await world()
  const actions = alertActions(w.alerts)
  const call = (name: string, args: Record<string, unknown>) => {
    const one = actions.find((a) => a.name === name)
    if (!one) throw new Error(name)
    return runAction(one, args) as Promise<Record<string, unknown>>
  }
  const held = await call("hold_bot", { name: "tester", minutes: 10, reason: "deploy" })
  expect(held.hold).toMatchObject({ held: true, reason: "deploy" })
  const overview = await call("list_bot_alerts", { bot: "tester" })
  expect((overview.bots as Array<{ hold: { held: boolean } }>)[0]?.hold.held).toBe(true)
  await call("release_bot", { name: "tester" })
  const made = (await call("create_alert_channel", {
    kind: "webhook",
    secrets: { url: `${base}/x` },
  })) as { channel: { id: number } }
  // A route's id comes as text.
  expect(await call("test_alert_channel", { id: String(made.channel.id) })).toEqual({ ok: true })
  await expect(call("update_alert_settings", { down_after: -1 })).rejects.toMatchObject({
    status: 400,
  })
  await expect(call("update_alert_settings", { channels: [999] })).rejects.toThrow("does not exist")
  await expect(call("hold_bot", { name: "nobody" })).rejects.toMatchObject({ status: 404 })
  await call("delete_alert_channel", { id: made.channel.id })
  expect(await w.alerts.channels()).toEqual([])
})

test("a bot whose relaunches keep failing is gone, not starting, and pages", async () => {
  const db = await fresh()
  let clock = 1_800_000_000_000
  let launching = false
  const alerts = new Alerts({
    db,
    keyFile: join(mkdtempSync(join(tmpdir(), "alerts-")), "k"),
    fleet: (): Fleet => ({ core: "test", connected: true, terminals: [] }),
    // The supervisor tries again every few seconds.
    launchedAt: () => clock - 2000,
    launchError: () => "no model profile x",
    launching: () => launching,
    now: () => clock,
  })
  await db.run("INSERT INTO bots (name, folder, created_ms) VALUES ('loop', '/b', 0)")
  await alerts.tick()
  expect((await alerts.stateOf("loop"))?.state).toBe("gone")
  expect((await alerts.stateOf("loop"))?.reason).toContain("no model profile x")
  // A launch on its way reads starting, which is neutral.
  launching = true
  clock += 60_000
  await alerts.tick()
  expect((await alerts.stateOf("loop"))?.state).toBe("starting")
  launching = false
  clock += 65_000
  await alerts.tick()
  expect((await alerts.stateOf("loop"))?.down).toBe(true)
})

test("dismiss: takes the current outage out of the Inbox; the next one shows again", async () => {
  const w = await world()
  const inbox = async () => {
    const st = await w.alerts.stateOf("tester")
    const row = await w.db.get<{ dismissed: string }>(
      "SELECT dismissed FROM bot_alert_state WHERE bot = 'tester'",
    )
    const bot = {
      name: "tester",
      held: false,
      health: {
        down: st?.down === true,
        since: st?.since ?? null,
        state: st?.state ?? "",
        dismissed: st?.down === true && row?.dismissed === st.down_since,
      },
    }
    return inboxItems({ terminals: [], asks: [], bots: [bot] }).map((one) => one.kind)
  }
  w.terminals.push(botTerminal("tester"))
  await w.tick()
  // Not down: nothing to dismiss.
  expect(await w.alerts.dismiss("tester")).toEqual({ dismissed: false })
  await expect(w.alerts.dismiss("nobody")).rejects.toMatchObject({ status: 404 })
  w.terminals.length = 0
  await w.tick()
  await w.tick(60_000)
  await w.tick(60_000)
  expect(await inbox()).toEqual(["bot"])
  expect(await w.alerts.dismiss("tester")).toEqual({ dismissed: true })
  expect(await inbox()).toEqual([])
  // Still down and still judged: dismissing hides it, it does not resolve it.
  await w.tick(60_000)
  expect((await w.alerts.stateOf("tester"))?.down).toBe(true)
  expect(await inbox()).toEqual([])
  // Back, then down again: a new outage, in the Inbox. Its recovery is not
  // pushed even when recoveries are: the person dismissed that outage.
  await w.alerts.updateSettings({ push_recovered: true })
  const pushes = w.pushed.length
  w.terminals.push(botTerminal("tester"))
  await w.tick()
  await w.tick(65_000)
  expect((await w.alerts.stateOf("tester"))?.down).toBe(false)
  expect(w.pushed.length).toBe(pushes)
  w.terminals.length = 0
  await w.tick()
  await w.tick(60_000)
  await w.tick(60_000)
  expect(await inbox()).toEqual(["bot"])
})
