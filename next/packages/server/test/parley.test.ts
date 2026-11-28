import { Database } from "bun:sqlite"
import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { join } from "node:path"
import { relayBinary, spawnChannel } from "../../parley/e2e/test/spawn.ts"
import { AdminUnknown, Parley } from "../src/parley.ts"
import { openStore } from "../src/store.ts"

const made: Array<{ parley: Parley; dir: string; server?: ReturnType<typeof Bun.serve> }> = []
afterEach(async () => {
  for (const one of made.splice(0)) {
    one.parley.close()
    await one.server?.stop(true)
    rmSync(one.dir, { recursive: true, force: true })
  }
})

function lasso(adminPerson?: string) {
  const dir = mkdtempSync(join(tmpdir(), "lasso-parley-"))
  const db = openStore(join(dir, "lasso.db"))
  const parley = new Parley({
    db,
    dataDir: dir,
    adminPerson,
    runnerTickMs: 0,
    settleMs: 0,
    streamTickMs: 50,
  })
  const one: (typeof made)[number] = { parley, dir }
  made.push(one)
  return { db, parley, dir, one }
}

const call = async (parley: Parley, method: string, path: string, body?: unknown) => {
  const answer = await parley.serveAdmin(
    new Request(`http://127.0.0.1/api/parley${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    }),
    path,
  )
  return { status: answer.status, json: (await answer.json()) as any }
}

describe("parley inside lasso", () => {
  test("its tables sit beside lasso's own, which they leave alone", () => {
    const { db } = lasso()
    const tables = (
      db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
    ).map((t) => t.name)
    expect(tables).toContain("bots")
    expect(tables).toContain("parley_bots")
    expect(tables.filter((t) => !t.startsWith("parley_") && t !== "sqlite_sequence")).toEqual(
      expect.arrayContaining(["bots", "kv"]),
    )
    expect(
      db
        .query("PRAGMA table_info(bots)")
        .all()
        .map((c: any) => c.name),
    ).toContain("folder")
  })

  test("the administrator is one parley person, found or made once", async () => {
    const { parley } = lasso()
    const first = parley.admin()
    expect(parley.admin()).toEqual(first)
    const me = await call(parley, "GET", "/me")
    expect(me.status).toBe(200)
    expect(me.json.person.name).toBe(userInfo().username)
    // A bot connected through lasso is the administrator's.
    parley.inbox("jess")
    const bots = await call(parley, "GET", "/bots")
    expect(bots.json.bots.map((b: any) => [b.name, b.is_owner])).toEqual([["jess", true]])
  })

  test("an imported parley's one owner is the administrator; several owners need naming", () => {
    const { parley } = lasso()
    const ann = parley.store.addPerson("Ann")
    parley.store.addBot("jess")
    parley.store.grant(ann.id, "jess", true)
    expect(parley.adminPersonId()).toBe(ann.id)

    const other = lasso()
    const s = other.parley.store
    s.addBot("a")
    s.addBot("b")
    s.grant(s.addPerson("Ann").id, "a", true)
    const bob = s.addPerson("Bob")
    s.grant(bob.id, "b", true)
    expect(() => other.parley.admin()).toThrow(AdminUnknown)
    const named = lasso("Bob")
    named.parley.store.addPerson("Bob")
    expect(named.parley.store.overview().people[0]?.id).toBe(named.parley.adminPersonId())
  })

  test("an administrator lasso cannot tell is a 503 that says what to set", async () => {
    const { parley } = lasso("Nobody")
    const answer = await call(parley, "GET", "/threads")
    expect(answer.status).toBe(503)
    expect(answer.json.error.code).toBe("admin_unknown")
  })

  test("an inbox keeps the token the bot holds, and replaces one that is not its", () => {
    const { parley } = lasso()
    const token = parley.inbox("jess")
    expect(token).toMatch(/^pb_/)
    expect(parley.inbox("jess", token)).toBe(token)
    const fresh = parley.inbox("jess", "pb_not-this-bots")
    expect(fresh).not.toBe(token)
    expect(parley.store.authBot(token)).toBeUndefined()
    expect(parley.store.authBot(fresh)?.botName).toBe("jess")
  })

  test("a bot's surfaces are parley's; /mcp is parley's only for a bot token", () => {
    const { parley } = lasso()
    const at = (path: string, auth?: string) =>
      parley.serveBot(
        new Request(`http://127.0.0.1${path}`, auth ? { headers: { authorization: auth } } : {}),
        new URL(`http://127.0.0.1${path}`),
      )
    expect(at("/relay/v1/stream")).toBeDefined()
    expect(at("/bot/v1/config")).toBeDefined()
    expect(at("/hooks/jobs/j_1")).toBeDefined()
    expect(at("/mcp", "Bearer pb_x")).toBeDefined()
    expect(at("/mcp")).toBeUndefined()
    expect(at("/mcp", "Bearer something-else")).toBeUndefined()
    expect(at("/api/parley/threads")).toBeUndefined()
    expect(at("/v1/threads")).toBeUndefined()
  })
})

describe("a bot's relay, through lasso", () => {
  beforeAll(() => void relayBinary(), 180_000)

  test("a message from lasso's UI reaches the bot, and its reply comes back", async () => {
    const { parley, dir, one } = lasso()
    // Lasso's routing for a bot and for its UI, on one listener.
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch(request) {
        const url = new URL(request.url)
        const bot = parley.serveBot(request, url)
        if (bot) return bot
        if (url.pathname.startsWith("/api/parley/")) {
          return parley.serveAdmin(request, url.pathname.slice("/api/parley".length))
        }
        return new Response("not found", { status: 404 })
      },
    })
    one.server = server
    const token = parley.inbox("jess")
    const botDir = mkdtempSync(join(dir, "bot-"))
    const channel = await spawnChannel(`http://127.0.0.1:${server.port}`, token, botDir)
    try {
      const threads = await call(parley, "GET", "/threads")
      const thread = threads.json.threads[0].id as string
      const sent = await call(parley, "POST", `/threads/${thread}/messages`, { text: "hello" })
      expect(sent.status).toBe(202)
      const event = await channel.next()
      expect(event.content).toBe("hello")
      expect(event.meta.is_owner).toBe("true")
      const reply = await channel.tool("reply", {
        thread_id: thread,
        reply_token: event.meta.reply_token,
        text: "hi",
      })
      expect(reply.isError).toBe(false)
      const page = await call(parley, "GET", `/threads/${thread}/messages`)
      expect(page.json.messages.map((m: any) => [m.role, m.text])).toEqual([
        ["person", "hello"],
        ["bot", "hi"],
      ])
    } finally {
      await channel.close()
    }
  })
})

test("lasso's database opens with foreign keys on, which parley's cascades need", () => {
  const dir = mkdtempSync(join(tmpdir(), "lasso-store-"))
  const db: Database = openStore(join(dir, "lasso.db"))
  expect(db.query("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 })
  db.close()
  rmSync(dir, { recursive: true, force: true })
})
