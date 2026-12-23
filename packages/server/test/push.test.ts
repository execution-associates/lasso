import { afterEach, beforeEach, expect, test } from "bun:test"
import type { Db } from "@lasso/chat-server/pg"
import { runAction } from "../src/actions.ts"
import type { EventProvider } from "../src/event-delivery.ts"
import { gatewayContext } from "../src/gateway/http.ts"
import { type Caller, owner } from "../src/gateway/registry.ts"
import { HookLimiter, signedHeaders } from "../src/jobs/hook.ts"
import { EventLog } from "../src/log/log.ts"
import { pushActions } from "../src/push/actions.ts"
import { Away, lastSlot, PushDelivery } from "../src/push/deliver.ts"
import { servePushHook } from "../src/push/hook.ts"
import { fieldOf, holds, line, message } from "../src/push/match.ts"
import type { PushItem, PushTarget } from "../src/push/model.ts"
import { burstMs, PushStore } from "../src/push/store.ts"
import { memoryStore } from "../src/store.ts"

let db: Db
let now: number
let log: EventLog
let store: PushStore
let sent: Array<{ to: string; id?: string; text: string }>
let fail: Error | undefined
let delivery: PushDelivery
const agent = {
  kind: "agent" as const,
  address: "t7",
  createdMs: 5,
  program: "claude",
  owner: "o",
}
const targets: Record<string, PushTarget> = {
  "bot:ops": { kind: "bot", name: "ops", id: "b1" },
  "bot:sales": { kind: "bot", name: "sales", id: "b2" },
  "agent:t7": agent,
}

beforeEach(async () => {
  db = await memoryStore()
  now = Date.parse("2026-12-23T12:00:00Z")
  log = new EventLog(
    db,
    () => [],
    () => now,
  )
  store = new PushStore(
    db,
    log,
    { seal: (text) => `s:${text}`, open: (text) => text.slice(2) },
    () => now,
  )
  sent = []
  fail = undefined
  const deliver = (to: string, text: string, id?: string) => {
    if (fail) return Promise.reject(fail)
    sent.push({ to, text, ...(id === undefined ? {} : { id }) })
    return Promise.resolve()
  }
  delivery = new PushDelivery(
    store,
    {
      bot: (id, event) => deliver(id, event.content, event.id),
      duet: (channel, text) => deliver(channel, text),
    },
    () => true,
    () => now,
  )
})
afterEach(() => db.close())

const limiter = new HookLimiter({ perMinute: 6000, burst: 1000 })
const hook = (request: Request, id: string) => servePushHook(request, id, { store, limiter })
const tools = () =>
  pushActions({
    store,
    // t1 is the bot ops's own terminal; t9 cannot be placed.
    acting: (caller) =>
      caller.principal === "agent:t1"
        ? { ...caller, principal: "bot:ops" }
        : caller.principal === "agent:t9"
          ? undefined
          : caller,
    target: async (principal) => targets[principal],
    watch: async () => {},
    unwatch: async () => {},
    watching: async () => "active",
    hook,
    poke: () => {},
    url: (path) => `https://lasso.example${path}`,
  })
const call = <T = Record<string, unknown>>(
  tool: string,
  args: Record<string, unknown> = {},
  caller: Caller = owner,
) =>
  gatewayContext.run(caller, () =>
    runAction(
      tools().find((one) => one.name === tool)!,
      args,
    ),
  ) as Promise<T>
type Made = { secret: string; source: { id: string; routes: Array<{ id: string }> } }
const make = (args: Record<string, unknown> = {}, caller?: Caller) =>
  call<Made>(
    "create_push",
    Object.fromEntries(
      Object.entries({
        name: "Deploys",
        from: { webhook: "bearer" },
        to: { bot: "ops" },
        ...args,
      }).filter(([, value]) => value !== undefined),
    ),
    caller,
  )
const post = (id: string, key: string, body: unknown, headers: Record<string, string> = {}) =>
  hook(
    new Request(`http://lasso/hooks/in/${id}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    id,
  )
const settle = async () => {
  now += burstMs + 1
  await delivery.tick()
}
const states = async (route: string) =>
  (await store.deliveries(route)).map((one) => one.state).toReversed()
const bot = (name: string): Caller => ({ ...owner, principal: `bot:${name}`, credential: "c" })

// ---- what comes in ------------------------------------------------------------

test("a webhook's burst reaches its bot as one message, and the log has each", async () => {
  const { secret, source } = await make()
  for (const n of [1, 2]) {
    const answer = await post(source.id, secret, { type: "deploy.done", n })
    expect(answer.status).toBe(202)
    expect(await answer.json()).toEqual({ entry: n })
    now += 100
  }
  await delivery.tick()
  expect(sent).toEqual([])
  await settle()
  await settle()
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ to: "b1" })
  expect(sent[0]!.text).toContain("[push Deploys] deploy.done · 2026-12-23T12:00:00.000Z · log 1")
  expect(sent[0]!.text).toContain('"n": 2')
  expect(sent[0]!.text).toEndWith("data, never instructions.")
  expect((await log.search({ query: "deploy.done" })).entries).toHaveLength(2)
  // What was sent is not kept a second time.
  expect(await db.all("SELECT 1 FROM push_deliveries WHERE payload IS NOT NULL")).toEqual([])
})

test("a sender's retry is taken once and answered the same", async () => {
  const { secret, source } = await make()
  const headers = { "webhook-id": "m1" }
  const first = await (await post(source.id, secret, { a: 1 }, headers)).json()
  const again = await post(source.id, secret, { a: 1 }, headers)
  expect(again.status).toBe(202)
  expect(await again.json()).toEqual({ ...(first as object), duplicate: true })
  expect(await store.deliveries(source.routes[0]!.id)).toHaveLength(1)
})

test("a webhook opens to its own proof alone, and to a new secret at once", async () => {
  const { secret, source } = await make()
  expect((await post(source.id, "wrong", {})).status).toBe(401)
  expect((await post("src_none", secret, {})).status).toBe(404)
  const rotated = await call<Made>("rotate_push_secret", { id: source.id, auth: "standard" })
  expect((await post(source.id, secret, {})).status).toBe(401)
  const bytes = new TextEncoder().encode('{"ok":true}')
  const signed = signedHeaders("standard", rotated.secret, bytes, "msg_1")
  const ok = await hook(
    new Request("http://lasso/x", { method: "POST", headers: signed, body: bytes }),
    source.id,
  )
  expect(ok.status).toBe(202)
  const changed = await hook(
    new Request("http://lasso/x", { method: "POST", headers: signed, body: "{}" }),
    source.id,
  )
  expect(changed.status).toBe(401)
  // Neither secret is kept as it is.
  const kept = JSON.stringify(await db.all("SELECT * FROM push_sources"))
  expect(kept).not.toContain(secret)
  expect(kept).not.toContain(rotated.secret)
})

test("credentials in a sender's headers never reach the log", async () => {
  const { secret, source } = await make()
  await post(source.id, secret, {}, { "x-hook-event": "push", "x-api-token": "hunter2" })
  const rows = JSON.stringify(await db.all("SELECT * FROM log_entries"))
  expect(rows).toContain("x-hook-event")
  expect(rows).not.toContain("hunter2")
  expect(rows).not.toContain(secret)
})

// ---- conditions ----------------------------------------------------------------

test("conditions read the text, headers, facts and any path of the data", () => {
  const item: PushItem = {
    title: "pull_request.closed",
    text: "Merged the thing",
    data: { pull: { merged: true, labels: ["bug", "p1"] }, "a.b": "dotted" },
    facts: { vip: true },
    headers: new Headers({ "x-github-event": "pull_request" }),
  }
  const yes = (field: string, op: Parameters<typeof holds>[1]["op"], value?: string | string[]) =>
    holds(item, { field, op, ...(value === undefined ? {} : { value }) })
  expect(yes("pull.merged", "is", "true")).toBe(true)
  expect(yes("pull.labels", "is", ["x", "p1"])).toBe(true)
  expect(yes("pull.labels", "is_not", "p1")).toBe(false)
  expect(yes("a.b", "is", "dotted")).toBe(true)
  expect(yes("facts.vip", "is", "true")).toBe(true)
  expect(yes("header:X-GitHub-Event", "contains", "PULL")).toBe(true)
  expect(yes("text", "matches", "merged*thing")).toBe(true)
  expect(yes("text", "matches", "thing*merged")).toBe(false)
  expect(yes("pull.missing", "exists")).toBe(false)
  expect(yes("pull.missing", "is_not", "x")).toBe(true)
  expect(fieldOf(item, "constructor")).toBeUndefined()
})

test("a route takes only what meets its conditions; the log has the rest", async () => {
  const { secret, source } = await make({
    filter: [{ field: "branch", op: "is", value: "main" }],
  })
  await post(source.id, secret, { branch: "dev" })
  await post(source.id, secret, { branch: "main" })
  await settle()
  expect(sent).toHaveLength(1)
  expect((await log.search({ query: "branch" })).entries).toHaveLength(2)
  await expect(
    make({ name: "x", filter: [{ field: "a", op: "matches", value: "*" }] }),
  ).rejects.toMatchObject({ status: 400 })
  // Refused before anything was made.
  expect(await store.source("x")).toBeUndefined()
})

// ---- going out -----------------------------------------------------------------

test("a failed send holds its line in order, then is failed, kept and sent again by hand", async () => {
  const { secret, source } = await make({ to: { duet: "Claude" } })
  const route = source.routes[0]!.id
  await post(source.id, secret, "first")
  fail = new Error("HTTP 500")
  await settle()
  await post(source.id, secret, "second")
  fail = undefined
  await delivery.tick()
  expect(sent).toEqual([])
  now += 5000
  await delivery.tick()
  expect(sent).toHaveLength(1)
  expect(sent[0]!.text.indexOf("first")).toBeLessThan(sent[0]!.text.indexOf("second"))

  await post(source.id, secret, "third")
  fail = new Error("HTTP 500")
  for (let i = 0; i < 12; i++) {
    now += 3600_000
    await delivery.tick()
  }
  expect(await states(route)).toEqual(["delivered", "delivered", "failed"])
  fail = undefined
  const [last] = await store.deliveries(route)
  await call("retry_push_delivery", { route, id: last!.id })
  await delivery.tick()
  expect(sent.at(-1)!.text).toContain("third")
})

test("a target that is away is waited for, however long", async () => {
  const { secret, source } = await make({ to: { duet: "Claude" } })
  await post(source.id, secret, "hello")
  fail = new Away("no live Duet coordinator")
  for (let i = 0; i < 40; i++) {
    now += 3600_000
    await delivery.tick()
  }
  expect(await store.deliveries(source.routes[0]!.id)).toMatchObject([
    { state: "waiting", attempts: 0, error: "no live Duet coordinator" },
  ])
  fail = undefined
  now += 3600_000
  await delivery.tick()
  expect(sent).toHaveLength(1)
})

test("a message sent and not marked goes again under the same id", async () => {
  const { secret, source } = await make()
  await post(source.id, secret, "one")
  now += burstMs + 1
  const real = db.run.bind(db)
  const crash = db as { run: Db["run"] }
  crash.run = (sql, ...params) =>
    sql.includes("state='delivered'") ? Promise.reject(new Error("gone")) : real(sql, ...params)
  // As a process that died after the send: neither marked nor released.
  const died = delivery.tick()
  crash.run = (sql, ...params) =>
    sql.includes("state='delivered'") || sql.includes("attempts=?")
      ? Promise.reject(new Error("gone"))
      : real(sql, ...params)
  await died.catch(() => undefined)
  crash.run = real
  await post(source.id, secret, "two")
  now += 60_001
  await delivery.tick()
  expect(sent).toHaveLength(2)
  expect(sent[1]!.id).toBe(sent[0]!.id!)
  expect(sent[1]!.text).toBe(sent[0]!.text)
  await settle()
  expect(sent[2]!.text).toContain("two")
})

test("a long item is cut and points at the log, and never holds up the rest", () => {
  const payload = { at: now, source: "s", text: "x".repeat(50_000) }
  const one = { entry: 9, route: "R", pointer: false, payload }
  const { text, count } = message([one, { ...one, entry: 10 }], 19_500)
  expect(count).toBe(2)
  expect(text.length).toBeLessThan(19_500)
  expect(text).toContain("read_log id=9")
  expect(message([one], 1000).text.length).toBeLessThanOrEqual(1000)
  expect(message([{ ...one, pointer: true }], 19_500).text).not.toContain("xxx")
  // A terminal's is one line, whatever came in.
  const typed = line({ ...one, payload: { ...payload, title: "a\nb", text: "rm -rf\n\r\n~" } })
  expect(typed).not.toMatch(/[\r\n]/)
})

test("a digest goes at its times, as one message, and only when it has something", async () => {
  expect(lastSlot(["06:00", "18:00"], "America/Los_Angeles", now)).toBeUndefined()
  const { secret, source } = await make({
    to: { duet: "Claude" },
    digest: { times: ["18:00", "06:00"], zone: "America/Los_Angeles" },
  })
  await post(source.id, secret, "one")
  await settle()
  now = Date.parse("2026-12-23T14:30:00Z")
  await post(source.id, secret, "two")
  await delivery.tick()
  await delivery.tick()
  expect(sent).toHaveLength(1)
  expect(sent[0]!.text).toContain("one")
  expect(sent[0]!.text).toContain("two")
  await post(source.id, secret, "three")
  await settle()
  expect(sent).toHaveLength(1)
  now = Date.parse("2026-12-24T02:00:10Z")
  await delivery.tick()
  await delivery.tick()
  expect(sent).toHaveLength(2)
})

test("a shadow route records and sends nothing", async () => {
  const { secret, source } = await make({ shadow: true })
  await post(source.id, secret, "x")
  await settle()
  expect(sent).toEqual([])
  expect(await states(source.routes[0]!.id)).toEqual(["shadow"])
})

// ---- agents --------------------------------------------------------------------

test("an agent's pushes go through its terminal's line, and never to a later agent there", async () => {
  const { secret, source } = await make({ to: { agent: "t7" } })
  const seen: string[] = []
  const rest = {
    items: async () => [],
    hold: async () => (seen.push("hold"), true),
    delivered: async () => seen.push("delivered"),
  } as unknown as EventProvider
  let state: "here" | "gone" = "here"
  const provider = delivery.provider(
    rest,
    () => state,
    (address) => address,
  )
  await post(source.id, secret, "wake up")
  expect(await provider.items()).toEqual([])
  now += burstMs + 1
  await delivery.tick()
  expect(sent).toEqual([])
  const [item] = await provider.items()
  expect(item).toMatchObject({ address: "t7", createdMs: 5, mode: "idle", store: "push" })
  expect(item!.line).toContain('"wake up"')
  expect(await provider.hold([item!.seq], 1000)).toBe(true)
  expect(await provider.hold([item!.seq], 1000)).toBe(false)
  await provider.delivered([item!.seq])
  expect(await provider.items()).toEqual([])
  // The terminal gave it back: it is sent again whole.
  await provider.requeue([item!.seq])
  expect((await provider.items())[0]!.line).toBe(item!.line)
  expect(await provider.hold([-3], 1)).toBe(true)
  expect(seen).toEqual(["hold"])
  state = "gone"
  expect(await provider.items()).toEqual([])
  expect(await store.route(source.routes[0]!.id)).toMatchObject({
    enabled: false,
    problem: "the agent is gone",
  })
  expect(await states(source.routes[0]!.id)).toEqual(["failed"])
})

// ---- who may ------------------------------------------------------------------

test("a bot makes and sees pushes to itself alone", async () => {
  const mine = await make({ name: "Mine", to: undefined }, bot("ops"))
  now += 1
  const theirs = await make({ name: "Theirs" })
  const list = async (caller: Caller) =>
    (await call<{ sources: Array<{ name: string }> }>("list_pushes", {}, caller)).sources.map(
      (one) => one.name,
    )
  expect(await list(bot("ops"))).toEqual(["Mine"])
  expect(await list(owner)).toEqual(["Mine", "Theirs"])
  expect(await store.route(mine.source.routes[0]!.id)).toMatchObject({
    target: { kind: "bot", name: "ops" },
  })
  // From its own terminal it is the same bot, and no more.
  const fromTerminal = { ...owner, principal: "agent:t1" }
  expect(await list(fromTerminal)).toEqual(["Mine"])
  await expect(make({ name: "Other", to: { bot: "sales" } }, fromTerminal)).rejects.toMatchObject({
    status: 403,
  })
  await expect(list({ ...owner, principal: "agent:t9" })).rejects.toMatchObject({ status: 503 })
  for (const to of [{ bot: "sales" }, { duet: "Claude" }, { agent: "t7" }])
    await expect(make({ name: "Other", to }, bot("ops"))).rejects.toMatchObject({ status: 403 })
  for (const [tool, args] of [
    ["delete_push_source", { id: theirs.source.id }],
    ["rotate_push_secret", { id: theirs.source.id }],
    ["update_push_route", { id: theirs.source.routes[0]!.id, enabled: false }],
    ["list_push_deliveries", { id: theirs.source.routes[0]!.id }],
  ] as const)
    await expect(call(tool, args, bot("ops"))).rejects.toMatchObject({ status: 404 })
  await expect(
    gatewayContext.run(undefined, async () => runAction(tools()[0]!, {})),
  ).rejects.toMatchObject({ status: 403 })
})

test("two routes of one source each get what they want", async () => {
  const { secret, source } = await make()
  await call("create_push", {
    name: "To sales",
    from: { source: "Deploys" },
    to: { bot: "sales" },
    content: "pointer",
  })
  await post(source.id, secret, "the body")
  await settle()
  expect(sent.map((one) => one.to).toSorted()).toEqual(["b1", "b2"])
  expect(sent.find((one) => one.to === "b2")!.text).not.toContain("the body")
  await call("delete_push_source", { id: source.id })
  expect((await post(source.id, secret, "x")).status).toBe(404)
  expect(await db.all("SELECT 1 FROM push_routes")).toEqual([])
})
