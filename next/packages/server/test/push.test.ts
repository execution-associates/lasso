import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Fleet, Terminal } from "@lasso/protocol"
import { serveAction } from "../src/actions.ts"
import { settingsActions } from "../src/api-settings.ts"
import { Access } from "../src/cloudflare.ts"
import { Chat } from "../src/chat.ts"
import { Projects } from "../src/projects.ts"
import { AdminPush, AgentNotices, noticeOf } from "../src/push.ts"
import { openStore } from "../src/store.ts"
import { Usage } from "../src/usage.ts"

const made: Array<{ chat: Chat; dir: string }> = []
afterEach(() => {
  for (const one of made.splice(0)) {
    one.chat.close()
    rmSync(one.dir, { recursive: true, force: true })
  }
})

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

function world() {
  const dir = mkdtempSync(join(tmpdir(), "lasso-push-"))
  const db = openStore(join(dir, "lasso.db"))
  const posted: Array<string> = []
  let push: AdminPush | undefined
  const chat = new Chat({
    db,
    dataDir: dir,
    runnerTickMs: 0,
    pushFetch: (async (url: string) => {
      posted.push(String(url))
      return new Response(null, { status: url.includes("gone") ? 410 : 201 })
    }) as unknown as typeof fetch,
    deviceAccepts: (id, payload) => push?.accepts(id, payload) ?? true,
  })
  made.push({ chat, dir })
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
  return { chat, push, posted, http }
}

test("devices: added from a subscription, listed without their endpoint, kinds chosen, tested, removed", async () => {
  const w = world()
  const state = JSON.parse((await w.http("GET", "push")).text)
  expect(state).toMatchObject({ key: true, devices: [] })
  expect(state.public_key).toMatch(/^[A-Za-z0-9_-]{87}$/)

  const sub = await subscription("https://push.example.com/send/secret-endpoint-1")
  const added = await w.http("POST", "push/devices", { ...sub, name: "Safari on iPhone" })
  expect(added.status).toBe(200)
  const device = JSON.parse(added.text).device
  expect(device).toMatchObject({
    name: "Safari on iPhone",
    kinds: { agent_question: true, agent_permission: true, bot_ask: true, agent_done: false },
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

  const set = await w.http("PUT", `push/devices/${device.id}`, { kinds: { agent_done: true } })
  expect(JSON.parse(set.text).device.kinds).toEqual({
    agent_question: false,
    agent_permission: false,
    bot_ask: false,
    agent_done: true,
    bot_down: false,
    bot_recovered: false,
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
  expect(await w.push.send("agent_done", { title: "t", body: "b", tag: "x", url: "/now" })).toBe(1)

  expect(
    (await w.http("POST", "push/devices", await subscription("http://127.0.0.1/x"))).status,
  ).toBe(400)
  expect((await w.http("DELETE", `push/devices/${device.id}`)).status).toBe(200)
  expect(JSON.parse((await w.http("GET", "push")).text).devices).toEqual([])
  expect((await w.http("DELETE", `push/devices/${device.id}`)).status).toBe(404)
  expect((await w.http("POST", "push/test")).status).toBe(404)
})

test("a push service that says the subscription is gone loses it", async () => {
  const w = world()
  await w.http("POST", "push/devices", await subscription("https://push.example.com/gone"))
  expect(
    await w.push.send("agent_question", { title: "t", body: "b", tag: "x", url: "/now" }),
  ).toBe(0)
  expect(JSON.parse((await w.http("GET", "push")).text).devices).toEqual([])
})

test("chat's bot asks reach a device of lasso's only when it chose bot_ask; replies do not", async () => {
  const w = world()
  const added = JSON.parse(
    (await w.http("POST", "push/devices", await subscription("https://push.example.com/a"))).text,
  )
  const id = added.device.id
  expect(w.push.accepts(id, { type: "ask" })).toBe(true)
  expect(w.push.accepts(id, { type: "message" })).toBe(false)
  w.push.setKinds(id, { bot_ask: false })
  expect(w.push.accepts(id, { type: "ask" })).toBe(false)
  // Someone else's device is chat's business.
  expect(w.push.accepts("d_other", { type: "message" })).toBe(true)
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

test("an agent's question, permission and finished turn are notified once each, after the first fleet", () => {
  const sent: Array<string> = []
  const notices = new AgentNotices(async (kind, notice) => {
    sent.push(`${kind}: ${notice.title} / ${notice.body} → ${notice.url}`)
    return 1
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
    "agent_done: Fix it finished / Fixed it → /agent/fixer",
  ])
  // A bot's finished turn is not news; the trust dialog lasso answers itself is not either.
  expect(
    noticeOf(
      agent({ labels: { "lasso.kind": "bot" }, status: { state: "done", kind: null, msg: "" } }),
    ),
  ).toBeUndefined()
  expect(
    noticeOf(
      agent({
        cwd: "/w",
        labels: { "lasso.kind": "agent", "lasso.checkout": "/w" },
        status: { state: "blocked", kind: "permission", msg: "trust this folder" },
      }),
    ),
  ).toBeUndefined()
  expect(
    noticeOf(
      agent({ address: "box/t3", name: null, status: { state: "done", kind: null, msg: null } }),
    )?.notice.url,
  ).toBe("/agent/box~t3")
})
