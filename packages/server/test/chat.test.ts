import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { join } from "node:path"
import { reach, spawnChannel } from "../../chat/e2e/test/spawn.ts"
import { AdminUnknown, Chat } from "../src/chat.ts"
import type { Db } from "@throne/chat-server/pg"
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

async function throne(adminPerson?: string) {
  const dir = mkdtempSync(join(tmpdir(), "throne-chat-"))
  const db = await memoryStore()
  const chat = new Chat({
    db,
    dataDir: dir,
    adminPerson,
    runnerTickMs: 0,
    streamTickMs: 50,
    reach,
    sweepMs: 100,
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

describe("chat inside throne", () => {
  test("its tables sit beside throne's own, which they leave alone", async () => {
    const { db } = await throne()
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
    const { chat } = await throne()
    const first = await chat.admin()
    expect(await chat.admin()).toEqual(first)
    const me = await call(chat, "GET", "/me")
    expect(me.status).toBe(200)
    expect(me.json.person.name).toBe(userInfo().username)
    // A bot connected through throne is the administrator's.
    await chat.inbox("jess")
    const bots = await call(chat, "GET", "/bots")
    expect(bots.json.bots.map((b: any) => [b.name, b.is_owner])).toEqual([["jess", true]])
  })

  test("a chat with one owner has it as the administrator; several owners need naming", async () => {
    const { chat } = await throne()
    const ann = await chat.store.addPerson("Ann")
    await chat.store.addBot("jess")
    await chat.store.grant(ann.id, "jess", true)
    expect(await chat.adminPersonId()).toBe(ann.id)

    const other = await throne()
    const s = other.chat.store
    await s.addBot("a")
    await s.addBot("b")
    await s.grant((await s.addPerson("Ann")).id, "a", true)
    const bob = await s.addPerson("Bob")
    await s.grant(bob.id, "b", true)
    await expect(other.chat.admin()).rejects.toThrow(AdminUnknown)
    const named = await throne("Bob")
    await named.chat.store.addPerson("Bob")
    expect((await named.chat.store.overview()).people[0]?.id).toBe(await named.chat.adminPersonId())
  })

  test("an administrator throne cannot tell is a 503 that says what to set", async () => {
    const { chat } = await throne("Nobody")
    const answer = await call(chat, "GET", "/bots/jess/messages")
    expect(answer.status).toBe(503)
    expect(answer.json.error.code).toBe("admin_unknown")
  })

  test("an inbox keeps the token the bot holds, and replaces one that is not its", async () => {
    const { chat } = await throne()
    const token = await chat.inbox("jess")
    expect(token).toMatch(/^pb_/)
    expect(await chat.inbox("jess", token)).toBe(token)
    const fresh = await chat.inbox("jess", "pb_not-this-bots")
    expect(fresh).not.toBe(token)
    expect(await chat.store.authBot(token)).toBeUndefined()
    expect((await chat.store.authBot(fresh))?.botName).toBe("jess")
  })

  test("a bot's surfaces are chat's; /mcp is chat's only for a bot token", async () => {
    const { chat } = await throne()
    const at = (path: string, auth?: string) =>
      chat.serveBot(
        new Request(`http://127.0.0.1${path}`, auth ? { headers: { authorization: auth } } : {}),
        new URL(`http://127.0.0.1${path}`),
      )
    expect(at("/relay/v1/stream")).toBeUndefined()
    expect(at("/bot/v1/config")).toBeDefined()
    expect(at("/hooks/jobs/j_1")).toBeDefined()
    expect(at("/mcp", "Bearer pb_x")).toBeDefined()
    expect(at("/mcp")).toBeUndefined()
    expect(at("/mcp", "Bearer something-else")).toBeUndefined()
    expect(at("/api/chat/bots/jess/messages")).toBeUndefined()
    expect(at("/v1/bots/jess/messages")).toBeUndefined()
  })
})

describe("delivery to a bot's terminal, through throne", () => {
  test("a delivery pass that fails is tried again: the bot does not go deaf", async () => {
    const { chat, db, dir, one } = await throne()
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
      // The sweep claims every 0.1 s here; the failed one is tried again 0.5 s later.
      await new Promise((resolve) => setTimeout(resolve, 1_500))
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

test("a bot deleted from throne's database takes its grants with it, as chat's cascades need", async () => {
  const { chat, db } = await throne()
  await chat.inbox("jess")
  expect(await db.get("SELECT 1 FROM chat_grants")).toBeDefined()
  await chat.store.deleteBot("jess")
  expect(await db.get("SELECT 1 FROM chat_grants")).toBeUndefined()
})
