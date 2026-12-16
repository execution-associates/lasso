import { test, expect, afterEach } from "bun:test"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { spawn } from "node:child_process"
import { memoryStore } from "../src/store.ts"
import { CfAccounts } from "../src/cf-accounts.ts"
import { setup } from "../src/share-setup.ts"
import { Edge } from "../src/share-edge.ts"
import { Shares } from "../src/shares.ts"
import type { DurableWork } from "../src/durable.ts"
import { pageActions, pageEventsConfig } from "../src/pages.ts"
import { Files } from "../src/files.ts"
import { AgentAsks } from "../src/agent-asks.ts"
import { PageEvents, pageEventProvider } from "../src/page-events.ts"
import { EventDelivery } from "../src/event-delivery.ts"
import { PageState } from "../src/page-state.ts"
import { PageMessages } from "../src/page-messages.ts"
import { setSettings } from "../src/server-settings.ts"
const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})
const host = "share.example.test",
  email = "guest@example.test"
async function fixture() {
  const db = await memoryStore()
  cleanups.push(() => db.close())
  const calls: string[] = [],
    upload = { key: "", worker: "", metadata: "" },
    fake = {
      taken: false,
      dns: false,
      foreign: false,
      unreadable: false,
      mail: true,
      permissions: ["Workers Scripts Write", "Workers R2 Storage Write", "DNS Write"],
    }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname
      calls.push(req.method + " " + path)
      if (req.headers.get("Authorization") !== "Bearer test-only")
        return new Response(null, { status: 401 })
      const ok = (result: unknown) => Response.json({ success: true, result })
      if (path === "/accounts")
        return ok([
          { id: "a".repeat(32), name: "First" },
          { id: "b", name: "Second" },
        ])
      if (path.endsWith("/verify")) return ok({ id: "tok", status: "active" })
      if (path.endsWith("/tokens/tok") && fake.unreadable)
        return new Response(null, { status: 403 })
      if (path.endsWith("/tokens/tok"))
        return ok({
          policies: [
            {
              effect: "allow",
              resources: {
                ["com.cloudflare.api.account." + "a".repeat(32)]: {
                  "com.cloudflare.api.account.zone.*": "*",
                },
              },
              permission_groups: [{ name: "DNS Write" }],
            },
            {
              effect: "allow",
              resources: { "com.cloudflare.api.account.*": "*" },
              permission_groups: fake.permissions.map((name) => ({ name })),
            },
          ],
        })
      if (path === "/zones") return ok([{ name: "example.test", id: "zone" }])
      if (path.endsWith("/subdomains"))
        return ok([{ name: "mail.example.test", enabled: fake.mail }])
      if (path.endsWith("/workers/domains"))
        return ok(fake.taken ? [{ hostname: host, service: "other" }] : [])
      if (path.endsWith("/dns_records")) return ok(fake.dns ? [{ type: "CNAME" }] : [])
      if (path.endsWith("/settings"))
        return fake.foreign
          ? ok({ bindings: [] })
          : upload.key
            ? ok(JSON.parse(upload.metadata))
            : new Response(null, { status: 404 })
      if (path.endsWith("/workers/scripts"))
        return ok(
          upload.key
            ? [
                {
                  id: JSON.parse(upload.metadata).bindings.find(
                    (b: { name: string }) => b.name === "FILES",
                  ).bucket_name,
                  migration_tag: "v1",
                },
              ]
            : [],
        )
      if (path.endsWith("/r2/buckets") && req.method === "POST") return ok({})
      if (path.includes("/r2/buckets/"))
        return upload.key ? ok({}) : new Response(null, { status: 404 })
      if (/\/workers\/scripts\/lasso-share-[a-f0-9]{8}$/.test(path)) {
        const f = await req.formData()
        upload.metadata = String(f.get("metadata"))
        upload.worker = await (f.get("worker.mjs") as File).text()
        upload.key = JSON.parse(upload.metadata).bindings.find(
          (b: { name: string }) => b.name === "ACCOUNT_KEY",
        ).text
        return ok({})
      }
      return new Response(null, { status: 404 })
    },
  })
  cleanups.push(() => server.stop(true))
  const accounts = new CfAccounts(db, server.url.origin)
  const route = (body: object, local = true) =>
    accounts.route(
      new Request("http://localhost/api/cloudflare", {
        method: "POST",
        body: JSON.stringify(body),
      }),
      local,
    )
  await setSettings(
    db,
    {},
    {
      LASSO_CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
      LASSO_CLOUDFLARE_API_TOKEN: "test-only",
    },
  )
  return { db, accounts, route, calls, fake, upload }
}
test("Access stays first, tokens stay local, and setup checks permissions, host conflicts and mail", async () => {
  const { accounts, route, calls, fake, db, upload } = await fixture()
  const token = "test-only"
  expect((await route({ token }, false)).status).toBe(403)
  expect(calls).toEqual([])
  expect(await (await route({ token })).json()).toHaveLength(2)
  expect((await route({ token, id: "b", label: "Second" })).ok).toBeTrue()
  expect(await accounts.list()).toEqual([
    { id: "a".repeat(32), label: "Access", access: true },
    { id: "b", label: "Second", access: false },
  ])
  fake.permissions.shift()
  const run = () => setup(db, accounts, "a".repeat(32), host, null)
  await expect(run()).rejects.toThrow("Workers Scripts Edit")
  fake.permissions.push("Workers Scripts Write")
  fake.taken = true
  await expect(run()).rejects.toThrow("Another Worker")
  expect(calls.some((c) => c.startsWith("PUT"))).toBeFalse()
  fake.taken = false
  fake.dns = true
  await expect(run()).rejects.toThrow("CNAME")
  fake.dns = false
  fake.foreign = true
  await expect(run()).rejects.toThrow("another installation")
  fake.foreign = false
  expect(await db.get("SELECT name FROM secrets WHERE name LIKE 'share-key:%'")).toBeUndefined()
  fake.unreadable = true
  expect(
    (await (await accounts.api("a".repeat(32))).inspect("a".repeat(32))).warnings,
  ).toHaveLength(1)
  fake.mail = false
  expect(await run()).toContain("Email Sending")
  expect(upload.metadata).toContain("new_sqlite_classes")
  expect(upload.worker.length).toBeGreaterThan(1000)
  const key = upload.key
  await run()
  expect(upload.key === key).toBeTrue()
  expect(upload.metadata).not.toContain("migrations")
}, 60000)
const wait = async (fn: () => Promise<boolean> | boolean) => {
  for (let n = 0; n < 200; n++) {
    if (await fn()) return
    await Bun.sleep(25)
  }
  throw Error("Local share timed out")
}
const tls = { rejectUnauthorized: false }
async function harness() {
  const { db, accounts, upload } = await fixture()
  await setup(db, accounts, "a".repeat(32), host, null)
  const child = spawn("node", ["test/server.mjs"], {
    cwd: join(import.meta.dir, "../../share"),
    stdio: ["pipe", "pipe", "inherit"],
  })
  cleanups.push(() => child.stdin.end())
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  child.stdin.write(JSON.stringify(upload) + "\n")
  const origin = String((await lines.next()).value)
  if (!origin.startsWith("https://127.0.0.1:")) throw Error("Missing local workerd origin")
  const mail = async () => {
    child.stdin.write("mail\n")
    return JSON.parse((await lines.next()).value!) as { text: string }[]
  }
  const dir = mkdtempSync(join(tmpdir(), "page-share-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, "index.html"), "<h1>Local</h1>")
  writeFileSync(join(dir, "style.css"), "h1{color:red}")
  const page = "agent",
    call = async <T>(): Promise<T> => {
      throw Error("Unexpected remote file")
    },
    asks = new AgentAsks(db, {}),
    state = new PageState(db),
    messages = new PageMessages(),
    events = new PageEvents({
      db,
      config: (p, id) => pageEventsConfig(db, p, id),
      title: () => "Board",
    })
  const actions = pageActions({
    store: db,
    files: new Files(call),
    ownerAt: () => ({ page, address: "t1", cwd: dir, machine: null }),
    sessionTerminal: async () => undefined,
  })
  const { tab } = (await actions
    .find((a) => a.name === "open_page")!
    .run({ path: dir, terminal: "t1", events: { fields: { pick: { label: 3 } } } } as never)) as {
    tab: string
  }
  const id = tab.slice(2),
    at = { page, id, scope: "shared" as const, viewer: "owner" }
  const fault = { after: "", hit: false }
  let link: WebSocket | undefined
  class LocalEdge extends Edge {
    override async post<T>(action: string, input: object = {}) {
      const result = await super.post<T>(
        action,
        action === "access" ? { ...input, base: `${origin}/${this.slug}/` } : input,
      )
      if (action === fault.after) {
        fault.hit = true
        fault.after = ""
        return new Promise<T>(() => {})
      }
      return result
    }
    override socket() {
      return (link = super.socket())
    }
  }
  const create = () => {
    const s: Shares = new Shares(
      db,
      call,
      asks,
      events,
      state,
      messages,
      async () => ({ share: (job, text) => s.step(job, text) }) as DurableWork,
      accounts,
      (slug, _, key) =>
        new LocalEdge(
          slug,
          new URL(origin).host,
          key,
          origin,
          (url, init) => fetch(url, { ...init, tls }),
          { tls },
        ),
    )
    return s
  }
  const shares = create()
  cleanups.push(() => shares.close())
  return {
    db,
    origin,
    fault,
    mail,
    shares,
    create,
    asks,
    page,
    id,
    at,
    events,
    state,
    messages,
    drop: () => link?.close(),
    dir,
  }
}
test("Inbox approval gates publishing, and local workerd carries guest events, state and revocation", async () => {
  const { db, origin, mail, shares, asks, page, id, events, state, messages, at, drop } =
    await harness()
  const ask = async () =>
    (await shares.save(
      page,
      id,
      { host, visibility: "public", people: { [email]: "edit" } },
      { address: "t1", title: "Board" },
    )) as { ask_id: string }
  const dismissed = await ask()
  await asks.drop(dismissed.ask_id)
  await shares.tick()
  expect(await shares.list(page)).toHaveLength(0)
  const { ask_id } = await ask()
  expect(await shares.list(page)).toHaveLength(0)
  await asks.answer(ask_id, { choice: "approve" })
  await shares.tick()
  await shares.drain()
  await shares.tick()
  await shares.drain()
  const row = (await shares.list(page))[0]!
  expect(row.error).toBeNull()
  expect(row.status).toBe("live")
  const base = origin + new URL(row.url).pathname
  const letters = await mail()
  expect(letters.length).toBe(1)
  const url = letters[0]!.text.match(/https:\/\/\S+/)![0]
  if (!url.startsWith(base)) throw Error("Unexpected test mail")
  const login = await fetch(url, { method: "POST", headers: { origin }, redirect: "manual", tls })
  expect(login.status).toBe(303)
  const guest = async (cookie: string) => {
    const ws = new WebSocket(base.replace("https:", "wss:") + "_ws", {
      headers: { origin, cookie },
      tls,
    } as unknown as string[])
    cleanups.push(() => ws.close())
    const inbox: string[] = []
    ws.onmessage = (e) => inbox.push(String(e.data))
    await wait(() => inbox.some((m) => m.includes("hello")))
    return { ws, inbox, send: (m: object) => ws.send(JSON.stringify({ lasso: 1, ...m })) }
  }
  const alice = await guest(login.headers.get("set-cookie")!.split(";")[0]!),
    anon = await guest("")
  const emit = (n: number) => ({ type: "event", name: "pick", data: { n, label: "abcdef" } })
  alice.send(emit(1))
  anon.send(emit(2))
  await wait(async () => Number((await shares.list(page))[0]?.held) === 1)
  const sent: string[] = []
  const delivery = new EventDelivery({
    provider: pageEventProvider(events, async () => () => ({ address: "t1", title: "Board" })),
    human: () => ({ lastKeyAt: null, typing: false }),
    terminal: () => ({ program: "claude", state: "idle", live: true }),
    drafts: {
      read: async () => ({ status: "unavailable", text: "", cursor: 0, noBridge: true }),
      write: async () => ({ status: "ok", text: "", cursor: 0 }),
    },
    send: async (_, line) => {
      sent.push(line)
    },
    enter: async () => {},
    sleep: async () => {},
  })
  cleanups.push(() => delivery.stop())
  await delivery.pass()
  expect(sent.join("")).toContain(email.replace("@", "\\u0040") + " (guest)")
  expect(sent.join("")).toContain("abc")
  expect(sent.join("")).not.toContain("anonymous")
  const op = { type: "state", id: 1, scope: "shared", key: "key" }
  alice.send({ ...op, op: "set", value: 42 })
  await wait(async () => (await state.get(at, "key")).value === 42)
  messages.change(at, "key", "answer", await state.set(at, "key", "answer", "owner"), "owner")
  await wait(() => alice.inbox.some((m) => m.includes("answer")))
  alice.send({ ...op, op: "delete" })
  await wait(async () => (await state.get(at, "key")).rev === 0)
  await messages.send(page, id, "message-test")
  await wait(() => alice.inbox.some((m) => m.includes("message-test")))
  drop()
  alice.send(emit(3))
  alice.send(emit(4))
  await wait(async () => (await events.owed()).length === 2)
  expect((await events.owed()).map((e) => e.data)).toEqual([
    { n: 3, label: "abc" },
    { n: 4, label: "abc" },
  ])
  await delivery.pass()
  await delivery.pass()
  expect(await events.owed()).toHaveLength(0)
  await shares.save(page, id, { people: {} })
  await wait(() => alice.ws.readyState === 3)
  expect(await mail()).toHaveLength(1)
  await shares.remove(page, id)
  await shares.drain()
  expect((await fetch(base, { tls })).status).toBe(404)
  expect(await db.all("SELECT * FROM shares")).toHaveLength(0)
}, 60000)

test("restart after upload and after mail acceptance reuses the pending generation and invitation", async () => {
  const { db, shares, create, page, id, fault, mail, dir } = await harness()
  fault.after = "manifest"
  void shares.save(page, id, { visibility: "people", people: { [email]: "view" } })
  await wait(() => fault.hit)
  shares.close()
  const second = create()
  fault.hit = false
  fault.after = "invite"
  await second.tick()
  await wait(() => fault.hit)
  second.close()
  expect(await mail()).toHaveLength(1)
  const third = create()
  cleanups.push(() => third.close())
  await third.tick()
  const live = async () => (await third.list(page))[0]?.status === "live"
  await wait(live)
  expect(await mail()).toHaveLength(1)
  await third.resend(page, id, email)
  expect(await mail()).toHaveLength(2)
  const first = (await third.list(page))[0]!.version
  await db.run("DELETE FROM kv WHERE key='ui_state'")
  expect(await pageEventsConfig(db, page, id)).toEqual({ fields: { pick: { label: 3 } } })
  writeFileSync(join(dir, "style.css"), "h1{color:green}")
  await third.tick()
  await third.drain()
  await Bun.sleep(3100)
  await third.tick()
  await third.drain()
  await third.tick()
  await wait(live)
  expect((await third.list(page))[0]!.version).not.toBe(first)
  expect(await mail()).toHaveLength(2)
  await third.remove(page)
  await third.drain()
  expect(await third.list(page)).toHaveLength(0)
}, 60000)

test("cleanup marks every share first and retries individual failures without blocking siblings", async () => {
  const { db, shares, page, id } = await harness()
  await shares.save(page, id, { visibility: "private" })
  await db.run(
    `INSERT INTO shares(slug,page,page_id,account,host,config,generation,owner_ref) SELECT 'other',page,'other','missing','share.example.test',config,'other',owner_ref FROM shares`,
  )
  await shares.remove(page)
  await shares.drain()
  expect(await db.all("SELECT slug,status,attempts FROM shares")).toEqual([
    { slug: "other", status: "deleting", attempts: 1 },
  ])
  await shares.tick()
  await shares.drain()
  expect((await db.get<{ attempts: number }>("SELECT attempts FROM shares"))?.attempts).toBe(1)
  await shares.forget(page, "other", "other")
  expect(await shares.list(page)).toHaveLength(0)
}, 60000)
