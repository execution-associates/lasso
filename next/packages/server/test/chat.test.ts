import { Database } from "bun:sqlite"
import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { join } from "node:path"
import { relayBinary, spawnChannel } from "../../chat/e2e/test/spawn.ts"
import { AdminUnknown, Chat } from "../src/chat.ts"
import { openStore } from "../src/store.ts"

const made: Array<{ chat: Chat; dir: string; server?: ReturnType<typeof Bun.serve> }> = []
afterEach(async () => {
  for (const one of made.splice(0)) {
    one.chat.close()
    await one.server?.stop(true)
    rmSync(one.dir, { recursive: true, force: true })
  }
})

function lasso(adminPerson?: string) {
  const dir = mkdtempSync(join(tmpdir(), "lasso-chat-"))
  const db = openStore(join(dir, "lasso.db"))
  const chat = new Chat({
    db,
    dataDir: dir,
    adminPerson,
    runnerTickMs: 0,
    settleMs: 0,
    streamTickMs: 50,
  })
  const one: (typeof made)[number] = { chat, dir }
  made.push(one)
  return { db, chat, dir, one }
}

const call = async (chat: Chat, method: string, path: string, body?: unknown) => {
  const answer = await chat.serveAdmin(
    new Request(`http://127.0.0.1/api/chat${path}`, {
      method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    }),
    path,
  )
  return { status: answer.status, json: (await answer.json()) as any }
}

describe("chat inside lasso", () => {
  test("its tables sit beside lasso's own, which they leave alone", () => {
    const { db } = lasso()
    const tables = (
      db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
    ).map((t) => t.name)
    expect(tables).toContain("bots")
    expect(tables).toContain("chat_bots")
    expect(tables.filter((t) => !t.startsWith("chat_") && t !== "sqlite_sequence")).toEqual(
      expect.arrayContaining(["bots", "kv"]),
    )
    expect(
      db
        .query("PRAGMA table_info(bots)")
        .all()
        .map((c: any) => c.name),
    ).toContain("folder")
  })

  test("the administrator is one chat person, found or made once", async () => {
    const { chat } = lasso()
    const first = chat.admin()
    expect(chat.admin()).toEqual(first)
    const me = await call(chat, "GET", "/me")
    expect(me.status).toBe(200)
    expect(me.json.person.name).toBe(userInfo().username)
    // A bot connected through lasso is the administrator's.
    chat.inbox("jess")
    const bots = await call(chat, "GET", "/bots")
    expect(bots.json.bots.map((b: any) => [b.name, b.is_owner])).toEqual([["jess", true]])
  })

  test("a chat with one owner has it as the administrator; several owners need naming", () => {
    const { chat } = lasso()
    const ann = chat.store.addPerson("Ann")
    chat.store.addBot("jess")
    chat.store.grant(ann.id, "jess", true)
    expect(chat.adminPersonId()).toBe(ann.id)

    const other = lasso()
    const s = other.chat.store
    s.addBot("a")
    s.addBot("b")
    s.grant(s.addPerson("Ann").id, "a", true)
    const bob = s.addPerson("Bob")
    s.grant(bob.id, "b", true)
    expect(() => other.chat.admin()).toThrow(AdminUnknown)
    const named = lasso("Bob")
    named.chat.store.addPerson("Bob")
    expect(named.chat.store.overview().people[0]?.id).toBe(named.chat.adminPersonId())
  })

  test("an administrator lasso cannot tell is a 503 that says what to set", async () => {
    const { chat } = lasso("Nobody")
    const answer = await call(chat, "GET", "/threads")
    expect(answer.status).toBe(503)
    expect(answer.json.error.code).toBe("admin_unknown")
  })

  test("an inbox keeps the token the bot holds, and replaces one that is not its", () => {
    const { chat } = lasso()
    const token = chat.inbox("jess")
    expect(token).toMatch(/^pb_/)
    expect(chat.inbox("jess", token)).toBe(token)
    const fresh = chat.inbox("jess", "pb_not-this-bots")
    expect(fresh).not.toBe(token)
    expect(chat.store.authBot(token)).toBeUndefined()
    expect(chat.store.authBot(fresh)?.botName).toBe("jess")
  })

  test("a bot's surfaces are chat's; /mcp is chat's only for a bot token", () => {
    const { chat } = lasso()
    const at = (path: string, auth?: string) =>
      chat.serveBot(
        new Request(`http://127.0.0.1${path}`, auth ? { headers: { authorization: auth } } : {}),
        new URL(`http://127.0.0.1${path}`),
      )
    expect(at("/relay/v1/stream")).toBeDefined()
    expect(at("/bot/v1/config")).toBeDefined()
    expect(at("/hooks/jobs/j_1")).toBeDefined()
    expect(at("/mcp", "Bearer pb_x")).toBeDefined()
    expect(at("/mcp")).toBeUndefined()
    expect(at("/mcp", "Bearer something-else")).toBeUndefined()
    expect(at("/api/chat/threads")).toBeUndefined()
    expect(at("/v1/threads")).toBeUndefined()
  })
})

describe("a bot's relay, through lasso", () => {
  beforeAll(() => void relayBinary(), 180_000)

  test("a message from lasso's UI reaches the bot, and its reply comes back", async () => {
    const { chat, dir, one } = lasso()
    // Lasso's routing for a bot and for its UI, on one listener.
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch(request) {
        const url = new URL(request.url)
        const bot = chat.serveBot(request, url)
        if (bot) return bot
        if (url.pathname.startsWith("/api/chat/")) {
          return chat.serveAdmin(request, url.pathname.slice("/api/chat".length))
        }
        return new Response("not found", { status: 404 })
      },
    })
    one.server = server
    const token = chat.inbox("jess")
    const botDir = mkdtempSync(join(dir, "bot-"))
    const channel = await spawnChannel(`http://127.0.0.1:${server.port}`, token, botDir)
    try {
      const threads = await call(chat, "GET", "/threads")
      const thread = threads.json.threads[0].id as string
      const sent = await call(chat, "POST", `/threads/${thread}/messages`, { text: "hello" })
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
      const page = await call(chat, "GET", `/threads/${thread}/messages`)
      expect(page.json.messages.map((m: any) => [m.role, m.text])).toEqual([
        ["person", "hello"],
        ["bot", "hi"],
      ])
    } finally {
      await channel.close()
    }
  })
})

test("lasso's database opens with foreign keys on, which chat's cascades need", () => {
  const dir = mkdtempSync(join(tmpdir(), "lasso-store-"))
  const db: Database = openStore(join(dir, "lasso.db"))
  expect(db.query("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 })
  db.close()
  rmSync(dir, { recursive: true, force: true })
})
