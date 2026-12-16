import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { join } from "node:path"
import { relayBinary, spawnChannel } from "../../chat/e2e/test/spawn.ts"
import { AdminUnknown, Chat } from "../src/chat.ts"
import type { Db } from "@lasso/chat-server/pg"
import { memoryStore } from "../src/store.ts"

const made: Array<{ chat: Chat; db: Db; dir: string; server?: ReturnType<typeof Bun.serve> }> = []
afterEach(async () => {
  for (const one of made.splice(0)) {
    await one.chat.close()
    await one.server?.stop(true)
    await one.db.close()
    rmSync(one.dir, { recursive: true, force: true })
  }
})

async function lasso(adminPerson?: string) {
  const dir = mkdtempSync(join(tmpdir(), "lasso-chat-"))
  const db = await memoryStore()
  const chat = new Chat({
    db,
    dataDir: dir,
    adminPerson,
    runnerTickMs: 0,
    settleMs: 0,
    streamTickMs: 50,
  })
  const one: (typeof made)[number] = { chat, db, dir }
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
  test("its tables sit beside lasso's own, which they leave alone", async () => {
    const { db } = await lasso()
    const tables = (
      await db.all<{ name: string }>(
        "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public'",
      )
    ).map((t) => t.name)
    expect(tables).toContain("bots")
    expect(tables).toContain("chat_bots")
    expect(tables.filter((t) => !t.startsWith("chat_"))).toEqual(
      expect.arrayContaining(["bots", "kv"]),
    )
    const columns = await db.all<{ name: string }>(
      "SELECT column_name AS name FROM information_schema.columns WHERE table_name = 'bots'",
    )
    expect(columns.map((c) => c.name)).toContain("folder")
  })

  test("the administrator is one chat person, found or made once", async () => {
    const { chat } = await lasso()
    const first = await chat.admin()
    expect(await chat.admin()).toEqual(first)
    const me = await call(chat, "GET", "/me")
    expect(me.status).toBe(200)
    expect(me.json.person.name).toBe(userInfo().username)
    // A bot connected through lasso is the administrator's.
    await chat.inbox("jess")
    const bots = await call(chat, "GET", "/bots")
    expect(bots.json.bots.map((b: any) => [b.name, b.is_owner])).toEqual([["jess", true]])
  })

  test("a chat with one owner has it as the administrator; several owners need naming", async () => {
    const { chat } = await lasso()
    const ann = await chat.store.addPerson("Ann")
    await chat.store.addBot("jess")
    await chat.store.grant(ann.id, "jess", true)
    expect(await chat.adminPersonId()).toBe(ann.id)

    const other = await lasso()
    const s = other.chat.store
    await s.addBot("a")
    await s.addBot("b")
    await s.grant((await s.addPerson("Ann")).id, "a", true)
    const bob = await s.addPerson("Bob")
    await s.grant(bob.id, "b", true)
    await expect(other.chat.admin()).rejects.toThrow(AdminUnknown)
    const named = await lasso("Bob")
    await named.chat.store.addPerson("Bob")
    expect((await named.chat.store.overview()).people[0]?.id).toBe(await named.chat.adminPersonId())
  })

  test("an administrator lasso cannot tell is a 503 that says what to set", async () => {
    const { chat } = await lasso("Nobody")
    const answer = await call(chat, "GET", "/bots/jess/messages")
    expect(answer.status).toBe(503)
    expect(answer.json.error.code).toBe("admin_unknown")
  })

  test("an inbox keeps the token the bot holds, and replaces one that is not its", async () => {
    const { chat } = await lasso()
    const token = await chat.inbox("jess")
    expect(token).toMatch(/^pb_/)
    expect(await chat.inbox("jess", token)).toBe(token)
    const fresh = await chat.inbox("jess", "pb_not-this-bots")
    expect(fresh).not.toBe(token)
    expect(await chat.store.authBot(token)).toBeUndefined()
    expect((await chat.store.authBot(fresh))?.botName).toBe("jess")
  })

  test("a bot's surfaces are chat's; /mcp is chat's only for a bot token", async () => {
    const { chat } = await lasso()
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
    expect(at("/api/chat/bots/jess/messages")).toBeUndefined()
    expect(at("/v1/bots/jess/messages")).toBeUndefined()
  })
})

describe("a bot's relay, through lasso", () => {
  beforeAll(() => void relayBinary(), 180_000)

  test("a message from lasso's UI reaches the bot, and its reply comes back", async () => {
    const { chat, dir, one } = await lasso()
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
    const token = await chat.inbox("jess")
    const botDir = mkdtempSync(join(dir, "bot-"))
    const channel = await spawnChannel(`http://127.0.0.1:${server.port}`, token, botDir)
    try {
      const sent = await call(chat, "POST", "/bots/jess/messages", { text: "hello" })
      expect(sent.status).toBe(202)
      const event = await channel.next()
      expect(event.content).toBe("hello")
      expect(event.meta.is_owner).toBe("true")
      expect(event.meta.thread_id).toBeUndefined()
      const reply = await channel.tool("reply", {
        reply_token: event.meta.reply_token,
        text: "hi",
      })
      expect(reply.isError).toBe(false)
      const page = await call(chat, "GET", "/bots/jess/messages")
      expect(page.json.messages.map((m: any) => [m.role, m.text])).toEqual([
        ["person", "hello"],
        ["bot", "hi"],
      ])
    } finally {
      await channel.close()
    }
  })

  test("a delivery pass that fails is tried again on the open stream: the bot does not go deaf", async () => {
    const { chat, db, dir, one } = await lasso()
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      idleTimeout: 0,
      fetch(request) {
        const bot = chat.serveBot(request, new URL(request.url))
        return bot ?? new Response("not found", { status: 404 })
      },
    })
    one.server = server
    const token = await chat.inbox("jess")
    const channel = await spawnChannel(
      `http://127.0.0.1:${server.port}`,
      token,
      mkdtempSync(join(dir, "bot-")),
    )
    try {
      // The database away for a moment, as during a deploy: one claim throws.
      const claim = chat.store.claim.bind(chat.store)
      let failures = 0
      let failedAt = 0
      chat.store.claim = async (...args: Parameters<typeof claim>) => {
        if (failures++ === 0) {
          failedAt = Date.now()
          throw new Error("connection terminated")
        }
        return await claim(...args)
      }
      // An idle pump claims every 5 s; the failed one is tried again 0.5 s later.
      await new Promise((resolve) => setTimeout(resolve, 8_000))
      expect(failures).toBeGreaterThan(1)
      const seen = await db.get<{ channel_seen_at: number }>(
        "SELECT channel_seen_at FROM chat_bots WHERE name = 'jess'",
      )
      expect(seen?.channel_seen_at ?? 0).toBeGreaterThan(failedAt)
      const sent = await call(chat, "POST", "/bots/jess/messages", { text: "still there?" })
      expect(sent.status).toBe(202)
      expect((await channel.next()).content).toBe("still there?")
    } finally {
      await channel.close()
    }
  }, 30_000)
})

test("a bot deleted from lasso's database takes its grants with it, as chat's cascades need", async () => {
  const { chat, db } = await lasso()
  await chat.inbox("jess")
  expect(await db.get("SELECT 1 FROM chat_grants")).toBeDefined()
  await chat.store.deleteBot("jess")
  expect(await db.get("SELECT 1 FROM chat_grants")).toBeUndefined()
})
