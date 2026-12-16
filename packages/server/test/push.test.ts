import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Bot, Fleet, InboxAsk, Terminal } from "@lasso/protocol"
import { inboxItems } from "@lasso/protocol"
import { serveAction } from "../src/actions.ts"
import { settingsActions } from "../src/api-settings.ts"
import { Access } from "../src/cloudflare.ts"
import { Chat } from "../src/chat.ts"
import { Projects } from "../src/projects.ts"
import type { Db } from "@lasso/chat-server/pg"
import { AdminPush, AgentNotices, noticeOf, PushGate, type SentTags, titleOf } from "../src/push.ts"
import { memoryStore } from "../src/store.ts"
import { Usage } from "../src/usage.ts"

const made: Array<{ chat: Chat; dir: string; db: Db }> = []
afterEach(async () => {
  for (const one of made.splice(0)) {
    await one.chat.close()
    await one.db.close()
    rmSync(one.dir, { recursive: true, force: true })
  }
})

/** SentTags in memory, read back with `kept`. */
const memorySent = (): SentTags & { kept: () => Record<string, number> } => {
  let kept: Record<string, number> = {}
  return {
    change: async (change) => {
      const all = { ...kept }
      const result = change(all)
      kept = all
      return result
    },
    kept: () => kept,
  }
}

/** A browser's subscription: a real P-256 public key and an auth secret. */
async function subscription(endpoint: string) {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))
  return {
    endpoint,
    keys: {
      p256dh: Buffer.from(raw).toString("base64url"),
      auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
    },
  }
}

async function world(gate?: () => PushGate | undefined) {
  const dir = mkdtempSync(join(tmpdir(), "lasso-push-"))
  const db = await memoryStore()
  const posted: Array<string> = []
  let push: AdminPush | undefined
  const chat = new Chat({
    db,
    dataDir: dir,
    runnerTickMs: 0,
    settleMs: 0,
    pushFetch: (async (url: string) => {
      posted.push(String(url))
      return new Response(null, { status: url.includes("gone") ? 410 : 201 })
    }) as unknown as typeof fetch,
    // As main.ts has it: a device of lasso's takes an ask only through the gate.
    deviceAccepts: async (id, payload) =>
      (push === undefined || (await push.accepts(id, payload))) &&
      (gate === undefined ||
        push === undefined ||
        (await push.kindsOf(id)) === undefined ||
        (await gate()?.allows(`ask:${payload.ask_id}`)) === true),
  })
  made.push({ chat, dir, db })
  push = new AdminPush(chat)
  const actions = settingsActions({
    store: db,
    usage: new Usage({ credentials: async () => undefined }),
    projectList: new Projects(db, async () => []),
    push,
    access: new Access(
      db,
      { token: undefined, account: undefined, hostname: "", envAdmins: [] },
      () => [],
    ),
  })
  const http = async (method: string, path: string, body?: unknown) => {
    const url = new URL(`http://lasso.test/api/${path}`)
    const answer = await serveAction(
      new Request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      url,
      url.pathname.slice(5).split("/").filter(Boolean).map(decodeURIComponent),
      actions,
    )
    return { status: answer?.status ?? 404, text: (await answer?.text()) ?? "" }
  }
  return { chat, push, posted, http, db }
}

test("devices: added from a subscription, listed without their endpoint, kinds chosen, tested, removed", async () => {
  const w = await world()
  const state = JSON.parse((await w.http("GET", "push")).text)
  expect(state).toMatchObject({ key: true, devices: [] })
  expect(state.public_key).toMatch(/^[A-Za-z0-9_-]{87}$/)

  const sub = await subscription("https://push.example.com/send/secret-endpoint-1")
  const added = await w.http("POST", "push/devices", { ...sub, name: "Safari on iPhone" })
  expect(added.status).toBe(200)
  const device = JSON.parse(added.text).device
  expect(device).toMatchObject({
    name: "Safari on iPhone",
    kinds: { agent_question: true, agent_permission: true, bot_ask: true, bot_down: true },
  })
  expect(typeof device.added_at).toBe("number")
  // The same browser again is the same device.
  await w.http("POST", "push/devices", { ...sub, name: "Safari" })
  const listed = await w.http("GET", "push")
  expect(
    JSON.parse(listed.text).devices.map((one: { id: string; name: string }) => [one.id, one.name]),
  ).toEqual([[device.id, "Safari"]])
  // The endpoint is a bearer capability: no answer carries it.
  expect(listed.text + added.text).not.toContain("secret-endpoint")

  // A page from before may still send the finished-work kind, which no longer exists.
  const set = await w.http("PUT", `push/devices/${device.id}`, {
    kinds: { bot_down: true, agent_done: true },
  })
  expect(JSON.parse(set.text).device.kinds).toEqual({
    agent_question: false,
    agent_permission: false,
    bot_ask: false,
    bot_down: true,
    bot_recovered: false,
    agent_notify: false,
  })
  expect((await w.http("PUT", `push/devices/${device.id}`, { kinds: { loud: true } })).status).toBe(
    400,
  )

  expect(JSON.parse((await w.http("POST", `push/devices/${device.id}/test`)).text)).toEqual({
    sent: 1,
  })
  expect(w.posted).toEqual(["https://push.example.com/send/secret-endpoint-1"])
  expect(
    await w.push.send("agent_question", { title: "t", body: "b", tag: "x", url: "/now" }),
  ).toBe(0)
  expect(await w.push.send("bot_down", { title: "t", body: "b", tag: "x", url: "/now" })).toBe(1)

  expect(
    (await w.http("POST", "push/devices", await subscription("http://127.0.0.1/x"))).status,
  ).toBe(400)
  expect((await w.http("DELETE", `push/devices/${device.id}`)).status).toBe(200)
  expect(JSON.parse((await w.http("GET", "push")).text).devices).toEqual([])
  expect((await w.http("DELETE", `push/devices/${device.id}`)).status).toBe(404)
  expect((await w.http("POST", "push/test")).status).toBe(404)
})

test("a push service that says the subscription is gone loses it", async () => {
  const w = await world()
  await w.http("POST", "push/devices", await subscription("https://push.example.com/gone"))
  expect(
    await w.push.send("agent_question", { title: "t", body: "b", tag: "x", url: "/now" }),
  ).toBe(0)
  expect(JSON.parse((await w.http("GET", "push")).text).devices).toEqual([])
})

test("chat's bot asks reach a device of lasso's only when it chose bot_ask; replies do not", async () => {
  const w = await world()
  const added = JSON.parse(
    (await w.http("POST", "push/devices", await subscription("https://push.example.com/a"))).text,
  )
  const id = added.device.id
  expect(await w.push.accepts(id, { type: "ask" })).toBe(true)
  expect(await w.push.accepts(id, { type: "message" })).toBe(false)
  await w.push.setKinds(id, { bot_ask: false })
  expect(await w.push.accepts(id, { type: "ask" })).toBe(false)
  // Someone else's device is chat's business.
  expect(await w.push.accepts("d_other", { type: "message" })).toBe(true)
})

const agent = (more: Partial<Terminal>): Terminal => ({
  address: "t1",
  name: "fixer",
  title: "Fix it",
  cwd: "/p",
  program: "claude",
  live: true,
  status: null,
  statusMs: null,
  turn: 1,
  labels: { "lasso.kind": "agent" },
  cols: 80,
  rows: 24,
  createdMs: 0,
  ...more,
})
const fleetOf = (...terminals: Array<Terminal>): Fleet => ({
  core: "c",
  connected: true,
  terminals,
})

test("an agent's question and permission are offered once each, after the first fleet; a finished turn never", () => {
  const sent: Array<string> = []
  const notices = new AgentNotices((kind, notice) => {
    sent.push(`${kind}: ${notice.title} / ${notice.body} → ${notice.url}`)
  })
  const asking = agent({
    status: { state: "blocked", kind: "question", msg: "answer: Ship it? (Yes · No)" },
  })
  notices.observe(fleetOf(asking))
  expect(sent).toEqual([])
  notices.observe(fleetOf(agent({ status: { state: "working", kind: null, msg: null } })))
  notices.observe(fleetOf(asking))
  notices.observe(fleetOf(asking))
  notices.observe(
    fleetOf(
      agent({
        status: { state: "blocked", kind: "permission", msg: "approve Bash: rm -rf build" },
      }),
    ),
  )
  notices.observe(
    fleetOf(agent({ turn: 2, status: { state: "done", kind: null, msg: "Fixed it" } })),
  )
  expect(sent).toEqual([
    "agent_question: Fix it asks / Ship it? → /agent/fixer",
    "agent_permission: Fix it wants to run / Bash: rm -rf build → /agent/fixer",
  ])
  expect(noticeOf(agent({ address: "box/t3", name: null, status: trust("/x") }))?.notice.url).toBe(
    "/agent/box~t3",
  )
})

test("a permission whose status names no tool says it waits, not that it wants to run something", () => {
  const blind = noticeOf(
    agent({ status: { state: "blocked", kind: "permission", msg: "permission prompt" } }),
  )
  expect(blind?.notice.title).toBe("Fix it needs your permission")
  expect(blind?.notice.body).toBe("Open it to see what it asks.")
})

const trust = (_cwd: string) =>
  ({ state: "blocked", kind: "permission", msg: "trust this folder" }) as const

test("a trust dialog lasso answers itself is never a notice: worktrees, bots, resumed agents", () => {
  // A worktree lasso made.
  expect(
    noticeOf(
      agent({
        cwd: "/w",
        labels: { "lasso.kind": "agent", "lasso.checkout": "/w" },
        status: trust("/w"),
      }),
    ),
  ).toBeUndefined()
  // A bot it launches, under its fnox wrapper.
  expect(
    noticeOf(
      agent({
        name: null,
        title: "",
        program: "fnox",
        cwd: "/bots/luna",
        labels: { "lasso.kind": "bot", "lasso.bot": "luna", "lasso.trusted": "/bots/luna" },
        status: trust("/bots/luna"),
      }),
    ),
  ).toBeUndefined()
  // A parked agent resumed in the folder it ran in.
  expect(
    noticeOf(
      agent({
        cwd: "/p",
        labels: { "lasso.kind": "agent", "lasso.trusted": "/p" },
        status: trust("/p"),
      }),
    ),
  ).toBeUndefined()
  // Anywhere else the dialog waits for the person.
  expect(noticeOf(agent({ cwd: "/elsewhere", status: trust("/elsewhere") }))?.notice).toMatchObject(
    {
      title: "Fix it asks to trust its folder",
      body: "/elsewhere",
    },
  )
})

test("a notice names the bot or agent, never the wrapper program that runs it", () => {
  const wrapped = { name: null, title: "", program: "fnox" }
  expect(titleOf(agent({ ...wrapped, labels: { "lasso.kind": "bot", "lasso.bot": "luna" } }))).toBe(
    "luna",
  )
  expect(titleOf(agent({ ...wrapped, labels: { "lasso.title": "Port the tests" } }))).toBe(
    "Port the tests",
  )
  expect(titleOf(agent({ ...wrapped, labels: {} }))).toBe("An agent")
  expect(titleOf(agent({ title: "mandarin: frequency-first Hanzi" }))).toBe(
    "mandarin: frequency-first Hanzi",
  )
})

/** A gate over a world the test changes, recording what it sends and closes. */
function gated() {
  const world: {
    terminals: Array<Terminal>
    asks: Array<InboxAsk>
    bots: Array<Bot>
    connected: boolean
  } = { terminals: [], asks: [], bots: [], connected: true }
  const sent: Array<string> = []
  const closed: Array<string> = []
  const sent2 = memorySent()
  const gate = new PushGate({
    inbox: () => (world.connected ? inboxItems(world) : undefined),
    send: async (kind, notice) => {
      sent.push(`${kind}:${notice.tag}`)
      return 1
    },
    close: async (tags) => {
      closed.push(...tags)
      return 1
    },
    sent: sent2,
    settleMs: 20,
  })
  return { world, sent, closed, gate, kept: sent2.kept }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const question = { state: "blocked", kind: "question", msg: "answer: Go? (Yes · No)" } as const

test("the gate: an agent's dialog answered at once never buzzes; one that stays does, once, and closes when it goes", async () => {
  const g = gated()
  const notices = new AgentNotices((kind, notice) => g.gate.offer(kind, notice))
  notices.observe(fleetOf())
  // Blocked, and answered before the settle time is up (lasso, a watcher, the agent itself).
  g.world.terminals = [agent({ status: question })]
  notices.observe(fleetOf(...g.world.terminals))
  g.world.terminals = [agent({ status: { state: "working", kind: null, msg: null } })]
  notices.observe(fleetOf(...g.world.terminals))
  await g.gate.sweep()
  await wait(40)
  expect(g.sent).toEqual([])
  expect(g.closed).toEqual([])
  // Blocked, and still blocked after it.
  g.world.terminals = [agent({ turn: 2, status: question })]
  notices.observe(fleetOf(...g.world.terminals))
  await wait(40)
  expect(g.sent).toEqual(["agent_question:agent:t1"])
  await g.gate.sweep()
  expect(g.closed).toEqual([])
  // Answered: it leaves the Inbox, and its notification goes from the devices, once.
  g.world.terminals = [agent({ turn: 2, status: { state: "working", kind: null, msg: null } })]
  await g.gate.sweep()
  await g.gate.sweep()
  expect(g.closed).toEqual(["agent:t1"])
  expect(g.kept()).toEqual({})
})

test("the gate: nothing outside the Inbox is sent, a bot's terminal or a child", async () => {
  const g = gated()
  const bot = agent({
    address: "t2",
    labels: { "lasso.kind": "bot", "lasso.bot": "luna" },
    status: { state: "blocked", kind: "permission", msg: "approve Bash: ls" },
  })
  const child = agent({ address: "t3", parent: "t1", status: question })
  g.world.terminals = [bot, child]
  for (const one of [bot, child]) {
    const found = noticeOf(one)
    expect(found).toBeDefined()
    expect(await g.gate.send(found!.kind, found!.notice)).toBe(0)
  }
  // herdr-core away: nothing is known, nothing is sent and nothing closed.
  g.world.connected = false
  expect(
    await g.gate.send("agent_question", { title: "", body: "", tag: "agent:t1", url: "/" }),
  ).toBe(0)
  await g.gate.sweep()
  expect(g.sent).toEqual([])
  expect(g.closed).toEqual([])
})

test("the gate: a bot's ask pushes while open, and its answer closes the notification", async () => {
  const g = gated()
  const ask: InboxAsk = {
    id: "k1",
    bot: "eba",
    state: "open",
    category: "other",
    created_at: new Date().toISOString(),
  }
  expect(await g.gate.allows("ask:k1")).toBe(false)
  g.world.asks = [ask]
  expect(await g.gate.allows("ask:k1")).toBe(true)
  await g.gate.sweep()
  expect(g.closed).toEqual([])
  g.world.asks = [{ ...ask, state: "answered" }]
  await g.gate.sweep()
  expect(g.closed).toEqual(["ask:k1"])
})

test("the gate: a bot that is down pushes as an Inbox card; back, stopped or held, the notification closes", async () => {
  const g = gated()
  const luna = {
    name: "luna",
    held: false,
    health: { state: "gone", reason: "no terminal", since: new Date().toISOString(), down: true },
  } as unknown as Bot
  const notice = { title: "luna is gone", body: "", tag: "bot-alert:luna", url: "/bot/luna" }
  expect(await g.gate.send("bot_down", notice)).toBe(0)
  g.world.bots = [luna]
  expect(await g.gate.send("bot_down", notice)).toBe(1)
  // Held: not in the Inbox.
  g.world.bots = [{ ...luna, hold: { until: null, reason: "migration" } } as Bot]
  await g.gate.sweep()
  expect(g.closed).toEqual(["bot-alert:luna"])
  expect(g.sent).toEqual(["bot_down:bot-alert:luna"])
})

test("the gate: a down bot that is restarting or ok again, still alerted down, leaves the Inbox", async () => {
  const g = gated()
  const luna = {
    name: "luna",
    held: false,
    health: { state: "deaf", reason: "deaf", since: new Date().toISOString(), down: true },
  } as unknown as Bot
  g.world.bots = [luna]
  expect(await g.gate.allows("bot-alert:luna")).toBe(true)
  for (const state of ["starting", "ok"]) {
    g.world.bots = [{ ...luna, health: { ...luna.health!, state } } as Bot]
    expect(await g.gate.allows("bot-alert:luna")).toBe(false)
  }
})

test("closing goes to every device but Apple's, whose page closes them itself", async () => {
  const w = await world()
  await w.http("POST", "push/devices", await subscription("https://push.example.com/send/a"))
  await w.http("POST", "push/devices", await subscription("https://web.push.apple.com/b"))
  w.posted.length = 0
  expect(await w.push.close(["ask:k1"])).toBe(1)
  expect(w.posted).toEqual(["https://push.example.com/send/a"])
  expect(await w.push.close([])).toBe(0)
})

test("end to end: a bot's real ask pushes once it is open, and its answer closes the notification", async () => {
  let gate: PushGate | undefined
  const w = await world(() => gate)
  const closed: Array<string> = []
  const sent = memorySent()
  gate = new PushGate({
    inbox: async () =>
      inboxItems({
        terminals: [],
        asks: await w.chat.store.listAsks(await w.chat.adminPersonId(), "open"),
      }),
    send: (kind, notice) => w.push.send(kind, notice),
    close: async (tags) => {
      closed.push(...tags)
      return w.push.close(tags)
    },
    sent,
  })
  await w.http("POST", "push/devices", await subscription("https://push.example.com/send/me"))
  await w.chat.inbox("eba")
  const bot = await w.db.get<{ id: string }>("SELECT id FROM chat_bots WHERE name = ?", "eba")
  const asked = await w.chat.store.ask(bot!.id, {
    question: "Send Dana the intro email?",
    // Chat pushes only an ask about money or people.
    category: "people",
    options: [{ id: "send", label: "Send it" }],
  })
  w.posted.length = 0
  await w.chat.notifier.flush()
  expect(w.posted).toEqual(["https://push.example.com/send/me"])
  expect(Object.keys(sent.kept())).toEqual([`ask:${asked.ask_id}`])
  // Nothing has left the Inbox yet.
  await gate.sweep()
  expect(closed).toEqual([])
  // Answered from any device: it leaves the Inbox, and its notification is closed.
  const device = await w.db.get<{ id: string }>(
    "SELECT id FROM chat_devices WHERE revoked_at IS NULL",
  )
  await w.chat.store.answerAsk(
    { personId: await w.chat.adminPersonId(), deviceId: device!.id },
    asked.ask_id,
    { choice: "send" },
  )
  w.posted.length = 0
  await gate.sweep()
  expect(closed).toEqual([`ask:${asked.ask_id}`])
  expect(w.posted).toEqual(["https://push.example.com/send/me"])
  expect(sent.kept()).toEqual({})
})

test("the Inbox holds a blocked agent lasso started under another, never a blocked split", () => {
  const blocked = (address: string, labels: Record<string, string>, parent?: string): Terminal => ({
    address,
    name: null,
    title: "",
    cwd: "/p",
    program: "claude",
    live: true,
    status: { state: "blocked", kind: "permission", msg: "Bash" },
    statusMs: 1,
    turn: 1,
    labels,
    cols: 80,
    rows: 24,
    createdMs: 0,
    ...(parent === undefined ? {} : { parent }),
  })
  const items = inboxItems({
    terminals: [
      blocked("t1", { "lasso.kind": "agent" }),
      blocked("t2", { "lasso.kind": "agent", "lasso.parent": "t1" }),
      blocked("t3", { "lasso.kind": "terminal", "lasso.parent": "t1" }),
      blocked("t4", {}, "t1"),
    ],
    asks: [],
  })
  expect(items.map((one) => (one.kind === "agent" ? one.terminal.address : one.kind))).toEqual([
    "t1",
    "t2",
  ])
})
