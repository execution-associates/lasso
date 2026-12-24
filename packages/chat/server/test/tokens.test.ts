import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { join } from "node:path"
import { connectDb, type Db, hashToken, migrateChat, scratchDb } from "../src/index.ts"
import { type Harness, harness, world } from "./helpers.ts"

let h: Harness
let w: Awaited<ReturnType<typeof world>>
beforeEach(async () => {
  h = await harness()
  w = await world(h)
})
afterEach(() => h.close())

/** Every value of every column of every table, as text. */
async function dump(db: Db): Promise<string> {
  const tables = await db.all<{ name: string }>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public'",
  )
  const rows: string[] = []
  for (const t of tables) rows.push(JSON.stringify(await db.all(`SELECT * FROM "${t.name}"`)))
  return rows.join("\n")
}

describe("tokens are stored only as hashes and never shown again", () => {
  test("token shapes", async () => {
    for (const [token, prefix] of [
      [w.annToken, "pd_"],
      [w.jess.token, "pb_"],
    ] as const) {
      expect(token.startsWith(prefix)).toBe(true)
      // 32 random bytes, base64url.
      expect(Buffer.from(token.slice(3), "base64url")).toHaveLength(32)
    }
    expect(new Set([w.annToken, w.bobToken, w.cyToken]).size).toBe(3)
  })

  test("the database holds no token, only SHA-256 hashes", async () => {
    await w.send(w.annToken, "jess", "hello")
    const event = await h.claim(w.jess.token)
    const replyToken = event?.meta.reply_token as string
    expect(replyToken.startsWith("prt_")).toBe(true)

    const everything = await dump(h.store.db)
    for (const token of [w.annToken, w.bobToken, w.jess.token, w.other.token, replyToken]) {
      expect(everything).not.toContain(token)
      expect(everything).not.toContain(token.slice(3))
      expect(everything).toContain(hashToken(token))
    }
    expect(hashToken(w.annToken)).toMatch(/^[0-9a-f]{64}$/)
  })

  test("no response and no admin listing returns one after creation", async () => {
    await w.send(w.annToken, "jess", "hello")
    const event = await h.claim(w.jess.token)
    const replyToken = event?.meta.reply_token as string
    const reply = await h.call(w.jess.token, "POST", "/bot/v1/reply", {
      reply_token: replyToken,
      text: "hi",
    })
    const seen = [
      JSON.stringify(await h.store.overview()),
      (await h.call(w.annToken, "GET", "/v1/me")).text,
      (await h.call(w.annToken, "GET", "/v1/bots/jess/messages")).text,
      (await h.call(w.annToken, "GET", "/v1/asks")).text,
      reply.text,
      (await h.call("pd_wrong", "GET", "/v1/bots/jess/messages")).text,
      (
        await h.call(w.jess.token, "POST", "/bot/v1/reply", {
          reply_token: "prt_wrong",
          text: "x",
        })
      ).text,
    ].join("\n")
    for (const token of [w.annToken, w.jess.token, replyToken, "prt_wrong", "pd_wrong"]) {
      expect(seen).not.toContain(token)
    }
    for (const token of [w.annToken, w.jess.token, replyToken]) {
      expect(seen).not.toContain(hashToken(token))
    }
  })

  test("rotating a bot's token ends the old one", async () => {
    const { token } = await h.store.rotateBotToken("jess")
    expect((await h.call(w.jess.token, "POST", "/bot/v1/ask", { question: "q" })).status).toBe(401)
    expect((await h.call(token, "POST", "/bot/v1/ask", { question: "q" })).status).toBe(200)
  })
})

describe("the server and the CLI as processes", () => {
  const root = join(import.meta.dir, "..", "..")
  const run = async (args: string[], env: Record<string, string>) => {
    const p = Bun.spawn([process.execPath, ...args], {
      cwd: root,
      env: { PATH: process.env.PATH ?? "", ...env },
      stdout: "pipe",
      stderr: "pipe",
    })
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ])
    return { out, err, code }
  }

  // A server and a dozen CLI processes, one after another: a process-bound budget, not 5s.
  test("the CLI prints each token once and its listing shows none; the server logs none", async () => {
    // A real server process on a database of its own (it makes chat's tables); the CLI connects to it too.
    // Dropped when its Db closes, once the server is gone.
    const empty = await scratchDb(async () => {})
    const database = empty.address
    const data = join(h.dir, "chat-data")
    const server = Bun.spawn([process.execPath, "server/src/main.ts"], {
      cwd: root,
      env: {
        PATH: process.env.PATH ?? "",
        THRONE_DATABASE_URL: database,
        THRONE_CHAT_DATA: data,
        THRONE_CHAT_PORT: "0",
      },
      stdout: "pipe",
      stderr: "pipe",
    })
    const reader = server.stderr.getReader()
    let log = ""
    let url = ""
    while (!url) {
      const { value, done } = await reader.read()
      if (done) throw new Error(`the server exited: ${log}`)
      log += new TextDecoder().decode(value)
      url = /listening on (http:\S+)/.exec(log)?.[1] ?? ""
    }
    const cli = (...args: string[]) =>
      run(["cli/src/main.ts", ...args], { THRONE_DATABASE_URL: database, THRONE_CHAT_DATA: data })

    expect((await cli("person", "add", "Ann")).out).toMatch(/^person u_\S+ Ann\n$/)
    const bot = await cli("bot", "add", "jess")
    const botToken = /THRONE_CHAT_TOKEN=(pb_\S+)/.exec(bot.out)?.[1] as string
    expect(botToken).toBeDefined()
    expect((await cli("grant", "Ann", "jess", "--owner")).code).toBe(0)
    const device = await cli("device", "add", "Ann", "phone")
    const deviceToken = /THRONE_CHAT_DEVICE_TOKEN=(pd_\S+)/.exec(device.out)?.[1] as string
    expect(deviceToken).toBeDefined()
    const listing = await cli("list")
    expect(listing.out).toContain('"owner": true')
    expect(listing.out).not.toContain("pb_")
    expect(listing.out).not.toContain("pd_")
    // The permission relay is off until someone turns it on, and the listing says which it is.
    expect(JSON.parse(listing.out).bots).toEqual([
      { id: expect.any(String), name: "jess", permission_relay: false, connected: false },
    ])
    const relay = await cli("bot", "relay", "jess", "on")
    expect(relay.out).toBe("bot jess permission relay on\n")
    expect(relay.err).toContain("approves this bot's tool use")
    expect(JSON.parse((await cli("list")).out).bots[0].permission_relay).toBe(true)
    expect((await cli("bot", "relay", "jess", "maybe")).code).toBe(2)
    expect((await cli("bot", "relay", "nobody", "on")).code).toBe(1)
    expect((await cli("bot", "add", "jess")).code).toBe(1)
    expect((await cli("nonsense")).code).toBe(2)

    // What the CLI made, used through the server: capture all it prints.
    const call = (token: string, method: string, path: string, body?: unknown) =>
      fetch(url + path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }).then((r) => r.json() as Promise<any>)
    await call(deviceToken, "POST", "/v1/bots/jess/messages", {
      text: "secret words",
    })
    const claimed = await call(botToken, "GET", "/bot/v1/events/next?wait=0&session=abcdefgh")
    const replyToken = claimed.event.meta.reply_token as string
    await call(botToken, "POST", "/bot/v1/reply", {
      reply_token: replyToken,
      text: "secret answer",
    })
    await call("pd_bad", "GET", "/v1/bots/jess/messages")
    const db = await connectDb(database)
    const everything = await dump(db)
    await db.close()
    server.kill("SIGTERM")
    await server.exited
    await empty.db.close()
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      log += new TextDecoder().decode(value)
    }
    const printed = log + (await new Response(server.stdout).text())
    for (const secret of [
      deviceToken,
      botToken,
      replyToken,
      "secret words",
      "secret answer",
      "pd_bad",
    ]) {
      expect(printed).not.toContain(secret)
    }

    for (const token of [deviceToken, botToken, replyToken]) {
      expect(everything).not.toContain(token)
    }
  }, 30_000)

  test("the server refuses to listen anywhere but loopback", async () => {
    const r = await run(["server/src/main.ts"], {
      // Refused before it would connect: nothing listens on this one.
      THRONE_DATABASE_URL: "postgresql://nobody@127.0.0.1:1/none",
      THRONE_CHAT_DATA: join(h.dir, "x"),
      THRONE_CHAT_HOST: "0.0.0.0",
      THRONE_CHAT_PORT: "0",
    })
    expect(r.code).not.toBe(0)
    expect(r.err).toContain("loopback only")
  })
})

describe("migrations", () => {
  test("run at every start and change nothing the second time", async () => {
    // The harness's database has been through them already: at its making and at the server's start.
    const db = h.store.db
    await db.run("INSERT INTO chat_people (id, name, created_at) VALUES ('u_x', 'Xe', 'now')")
    const schema = async () =>
      JSON.stringify([
        await db.all(
          `SELECT table_name, column_name, data_type, column_default, is_nullable FROM information_schema.columns
           WHERE table_schema = 'public' ORDER BY table_name, column_name`,
        ),
        await db.all(
          "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY indexname",
        ),
      ])
    const before = await schema()
    await migrateChat(db)
    expect(await schema()).toBe(before)
    // Every step once, in order.
    const versions = (
      await db.all<{ version: number }>(
        "SELECT version FROM chat_schema_migrations ORDER BY version",
      )
    ).map((v) => v.version)
    expect(versions.length).toBeGreaterThan(0)
    expect(versions).toEqual(versions.map((_, i) => i + 1))
    expect(await db.get("SELECT name FROM chat_people WHERE id = 'u_x'")).toEqual({ name: "Xe" })
  })
})
