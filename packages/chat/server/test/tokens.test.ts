import { Database } from "bun:sqlite"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { join } from "node:path"
import { hashToken, migrate, openDatabase, SCHEMA_VERSION } from "../src/index.ts"
import { type Harness, harness, world } from "./helpers.ts"

let h: Harness
let w: ReturnType<typeof world>
beforeEach(() => {
  h = harness()
  w = world(h)
})
afterEach(() => h.close())

/** Every value of every column of every table, as text. */
function dump(db: Database): string {
  const tables = db
    .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
  return tables.map((t) => JSON.stringify(db.query(`SELECT * FROM "${t.name}"`).all())).join("\n")
}

describe("tokens are stored only as hashes and never shown again", () => {
  test("token shapes", () => {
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
    const thread = await w.mainThread(w.annToken, "jess")
    await w.send(w.annToken, thread, "hello")
    const event = await h.claim(w.jess.token)
    const replyToken = event?.meta.reply_token as string
    expect(replyToken.startsWith("prt_")).toBe(true)

    const everything = dump(h.store.db)
    for (const token of [w.annToken, w.bobToken, w.jess.token, w.other.token, replyToken]) {
      expect(everything).not.toContain(token)
      expect(everything).not.toContain(token.slice(3))
      expect(everything).toContain(hashToken(token))
    }
    expect(hashToken(w.annToken)).toMatch(/^[0-9a-f]{64}$/)
  })

  test("no response and no admin listing returns one after creation", async () => {
    const thread = await w.mainThread(w.annToken, "jess")
    await w.send(w.annToken, thread, "hello")
    const event = await h.claim(w.jess.token)
    const replyToken = event?.meta.reply_token as string
    const reply = await h.call(w.jess.token, "POST", "/bot/v1/reply", {
      thread_id: thread,
      reply_token: replyToken,
      text: "hi",
    })
    const seen = [
      JSON.stringify(h.store.overview()),
      (await h.call(w.annToken, "GET", "/v1/threads")).text,
      (await h.call(w.annToken, "GET", `/v1/threads/${thread}/messages`)).text,
      (await h.call(w.annToken, "GET", "/v1/asks")).text,
      reply.text,
      (await h.call("pd_wrong", "GET", "/v1/threads")).text,
      (
        await h.call(w.jess.token, "POST", "/bot/v1/reply", {
          thread_id: thread,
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
    const { token } = h.store.rotateBotToken("jess")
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

  // A dozen CLI processes and a server, one after another: a process-bound budget, not 5s.
  test("the CLI prints each token once and its listing shows none; the server logs none", async () => {
    const env = { LASSO_CHAT_DB: join(h.dir, "cli.db") }
    const cli = (...args: string[]) => run(["cli/src/main.ts", ...args], env)

    expect((await cli("person", "add", "Ann")).out).toMatch(/^person u_\S+ Ann\n$/)
    const bot = await cli("bot", "add", "jess")
    const botToken = /LASSO_CHAT_TOKEN=(pb_\S+)/.exec(bot.out)?.[1] as string
    expect(botToken).toBeDefined()
    expect((await cli("grant", "Ann", "jess", "--owner")).code).toBe(0)
    const device = await cli("device", "add", "Ann", "phone")
    const deviceToken = /LASSO_CHAT_DEVICE_TOKEN=(pd_\S+)/.exec(device.out)?.[1] as string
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

    // The same database under a real server process: capture all it prints.
    const server = Bun.spawn([process.execPath, "server/src/main.ts"], {
      cwd: root,
      env: { PATH: process.env.PATH ?? "", ...env, LASSO_CHAT_PORT: "0" },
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
    const call = (token: string, method: string, path: string, body?: unknown) =>
      fetch(url + path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }).then((r) => r.json() as Promise<any>)
    const threads = await call(deviceToken, "GET", "/v1/threads")
    const thread = threads.threads[0].id
    await call(deviceToken, "POST", `/v1/threads/${thread}/messages`, {
      text: "secret words",
    })
    const claimed = await call(botToken, "GET", "/bot/v1/events/next?wait=0&session=abcdefgh")
    const replyToken = claimed.event.meta.reply_token as string
    await call(botToken, "POST", "/bot/v1/reply", {
      thread_id: thread,
      reply_token: replyToken,
      text: "secret answer",
    })
    await call("pd_bad", "GET", "/v1/threads")
    server.kill("SIGTERM")
    await server.exited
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

    const db = new Database(env.LASSO_CHAT_DB, { readonly: true })
    const everything = dump(db)
    db.close()
    for (const token of [deviceToken, botToken, replyToken]) {
      expect(everything).not.toContain(token)
    }
  }, 30_000)

  test("the server refuses to listen anywhere but loopback", async () => {
    const r = await run(["server/src/main.ts"], {
      LASSO_CHAT_DB: join(h.dir, "x.db"),
      LASSO_CHAT_HOST: "0.0.0.0",
      LASSO_CHAT_PORT: "0",
    })
    expect(r.code).not.toBe(0)
    expect(r.err).toContain("loopback only")
  })
})

describe("migrations", () => {
  test("run at every start and change nothing the second time", () => {
    const path = join(h.dir, "again.db")
    const first = openDatabase(path)
    first.query("INSERT INTO chat_people (id, name, created_at) VALUES ('u_1', 'Ann', 'now')").run()
    const schema = (db: Database) =>
      JSON.stringify(db.query("SELECT type, name, sql FROM sqlite_master ORDER BY name").all())
    const before = schema(first)
    first.close()
    const second = openDatabase(path)
    expect(schema(second)).toBe(before)
    // Every step once, in order.
    expect(second.query("SELECT version FROM chat_schema_migrations").all()).toEqual(
      Array.from({ length: SCHEMA_VERSION }, (_, i) => ({ version: i + 1 })),
    )
    expect(second.query("SELECT name FROM chat_people").all()).toEqual([{ name: "Ann" }])
    for (const table of [
      "people",
      "bots",
      "bot_tokens",
      "grants",
      "devices",
      "threads",
      "messages",
      "asks",
      "bot_events",
      "events",
      "event_tokens",
      "jobs",
      "locks",
      "attachments",
      "push_subscriptions",
      "notifications",
      "settings",
    ]) {
      expect(second.query(`SELECT COUNT(*) AS n FROM chat_${table}`).get()).toBeDefined()
    }
    second.close()
  })

  test("a database from before asks had deadlines and jobs existed is brought forward with its rows", () => {
    const path = join(h.dir, "old.db")
    const old = new Database(path, { create: true, strict: true })
    old.exec("PRAGMA foreign_keys = ON")
    migrate(old, 1)
    old.exec(`
      INSERT INTO chat_people (id, name, created_at) VALUES ('u_1', 'Ann', 'now');
      INSERT INTO chat_bots (id, name, created_at) VALUES ('b_1', 'jess', 'now');
      INSERT INTO chat_grants (person_id, bot_id, owner, created_at) VALUES ('u_1', 'b_1', 1, 'now');
      INSERT INTO chat_threads (id, person_id, bot_id, kind, title, created_at) VALUES ('t_1', 'u_1', 'b_1', 'main', '', 'now');
      INSERT INTO chat_asks (id, person_id, bot_id, thread_id, question, options, allow_other, dedupe_key, state, created_at, updated_at)
        VALUES ('ask_1', 'u_1', 'b_1', 't_1', 'Send?', '[]', 1, 'k', 'open', 'now', 'now');
      INSERT INTO chat_bot_events (bot_id, kind, person_id, thread_id, message_id, body, state, created_at)
        VALUES ('b_1', 'message', 'u_1', 't_1', 'm_1', 'hi', 'queued', 'now');
      INSERT INTO chat_bot_events (bot_id, kind, person_id, thread_id, ask_id, body, state, created_at)
        VALUES ('b_1', 'ask_answered', 'u_1', 't_1', 'ask_1', '', 'acked', 'now');
    `)
    old.close()

    const db = openDatabase(path)
    expect(
      db.query("SELECT id, state, category, dedupe_key, deadline_at FROM chat_asks").all(),
    ).toEqual([
      { id: "ask_1", state: "open", category: "other", dedupe_key: "k", deadline_at: null },
    ])
    expect(
      db.query("SELECT id, kind, state, count, job_id FROM chat_bot_events ORDER BY id").all(),
    ).toEqual([
      { id: 1, kind: "message", state: "queued", count: 1, job_id: null },
      { id: 2, kind: "ask_answered", state: "acked", count: 1, job_id: null },
    ])
    // The rebuilt tables keep their rules: one open ask per key, and ids go on from where they were.
    expect(() =>
      db.exec(`INSERT INTO chat_asks (id, person_id, bot_id, thread_id, question, options, allow_other, dedupe_key, state, created_at, updated_at)
        VALUES ('ask_2', 'u_1', 'b_1', 't_1', 'Again?', '[]', 1, 'k', 'open', 'now', 'now')`),
    ).toThrow(/UNIQUE/)
    db.exec(
      "INSERT INTO chat_bot_events (bot_id, kind, job_id, body, state, created_at) VALUES ('b_1', 'job', 'j_1', '{}', 'queued', 'now')",
    )
    expect(db.query("SELECT MAX(id) AS id FROM chat_bot_events").get()).toEqual({ id: 3 })
    db.close()
  })
})
