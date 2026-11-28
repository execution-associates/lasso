/** The Admin API: its own listener, one token, and everything the CLI provisions. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { createAdmin, hashToken, serve } from "../src/index.ts"
import { type Harness, harness, openStream } from "./helpers.ts"

let h: Harness
let token: string
beforeEach(() => {
  h = harness({ adminPort: 0 })
  token = h.store.setAdminToken()
})
afterEach(() => h.close())

const admin = async (
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = { Authorization: `Bearer ${token}` },
) => {
  const res = await fetch(`${h.adminUrl}/admin/v1${path}`, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await res.text()
  let json: any
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: res.status, text, json }
}
const UNAUTHORIZED = JSON.stringify({ error: { code: "unauthorized", message: "Unauthorized." } })

describe("the door", () => {
  test("it is a listener of its own: the people and bot port has no admin routes, and this one has no others", async () => {
    expect(h.adminUrl).toBeDefined()
    expect(h.adminUrl).not.toBe(h.url)
    expect(h.adminUrl).toStartWith("http://127.0.0.1:")
    // The admin token opens nothing on the other listener.
    for (const path of ["/admin/v1/overview", "/admin/v1/bots", "/v1/me", "/bot/v1/config"]) {
      const r = await h.call(token, "GET", path)
      expect([401, 404]).toContain(r.status)
    }
    // And the admin listener serves nothing of the People or Bot API.
    const ann = h.store.addPerson("Ann")
    const device = h.store.addDevice(ann.id)
    for (const bearer of [device.token, token]) {
      const res = await fetch(`${h.adminUrl}/v1/me`, {
        headers: { Authorization: `Bearer ${bearer}` },
      })
      expect(res.status).toBe(bearer === token ? 404 : 401)
    }
    expect((await fetch(`${h.adminUrl}/healthz`)).status).toBe(401)
  })

  test("without the admin token every request is the same 401, whatever it asks for", async () => {
    const bot = h.store.addBot("jess")
    const ann = h.store.addPerson("Ann")
    const device = h.store.addDevice(ann.id)
    const tries: [string, string, Record<string, string>][] = [
      ["GET", "/overview", {}],
      ["GET", "/overview", { Authorization: "Bearer pa_wrong" }],
      ["GET", "/overview", { Authorization: `Bearer ${device.token}` }],
      ["GET", "/overview", { Authorization: `Bearer ${bot.token}` }],
      ["GET", "/overview", { Authorization: `Basic ${token}` }],
      ["GET", "/overview", { "X-Admin-Token": token }],
      ["GET", `/overview?token=${token}`, {}],
      ["POST", "/bots", { Authorization: "Bearer pa_wrong" }],
      ["DELETE", "/bots/jess", {}],
      ["GET", "/no/such/route", {}],
    ]
    for (const [method, path, headers] of tries) {
      const r = await admin(method, path, method === "POST" ? { name: "x" } : undefined, headers)
      expect(r.status).toBe(401)
      expect(r.text).toBe(UNAUTHORIZED)
    }
    expect(h.store.overview().bots.map((b) => b.name)).toEqual(["jess"])
  })

  test("with no admin token made, nothing opens it", async () => {
    h.store.db.query("DELETE FROM parley_settings WHERE key = 'admin_token_hash'").run()
    expect((await admin("GET", "/overview")).status).toBe(401)
    expect(
      (await admin("GET", "/overview", undefined, { Authorization: "Bearer pa_" })).status,
    ).toBe(401)
    expect((await admin("GET", "/overview", undefined, { Authorization: "Bearer " })).status).toBe(
      401,
    )
  })

  test("the token is kept as its hash, and making a new one ends the old", async () => {
    expect(token).toMatch(/^pa_[A-Za-z0-9_-]{43}$/)
    expect(h.store.setting("admin_token_hash")).toBe(hashToken(token))
    expect(JSON.stringify(h.store.db.query("SELECT * FROM parley_settings").all())).not.toContain(
      token,
    )
    const next = h.store.setAdminToken()
    expect((await admin("GET", "/overview")).status).toBe(401)
    token = next
    expect((await admin("GET", "/overview")).status).toBe(200)
  })

  test("a request with an Origin, or a Host that is not loopback, is refused even with the token", async () => {
    const api = createAdmin(h.store)
    const ask = (headers: Record<string, string>) =>
      api.fetch(
        new Request("http://127.0.0.1:8788/admin/v1/overview", {
          headers: { Authorization: `Bearer ${token}`, ...headers },
        }),
      )
    for (const host of [
      "127.0.0.1:8788",
      "localhost:8788",
      "[::1]:8788",
      "LOCALHOST",
      "127.0.0.1",
    ]) {
      expect((await ask({ Host: host })).status).toBe(200)
    }
    // A page that reached this port through a name of its own (DNS rebinding) says so in Host.
    for (const host of [
      "evil.example",
      "evil.example:8788",
      "127.0.0.1.evil.example",
      "localhost.evil.example:8788",
      "10.0.0.5:8788",
      "",
    ]) {
      const r = await ask({ Host: host })
      expect(r.status).toBe(403)
    }
    // No browser page is a client of this API, same-origin or not.
    for (const origin of [
      "https://evil.example",
      "http://127.0.0.1:8788",
      "http://localhost:8788",
      "null",
    ]) {
      expect((await ask({ Host: "127.0.0.1:8788", Origin: origin })).status).toBe(403)
    }
    expect((await ask({ Host: "127.0.0.1:8788", "Sec-Fetch-Site": "cross-site" })).status).toBe(403)
    // The same over the socket.
    expect(
      (
        await admin("GET", "/overview", undefined, {
          Authorization: `Bearer ${token}`,
          Origin: "https://evil.example",
        })
      ).status,
    ).toBe(403)
  })

  test("it listens on loopback, on a port that is not the people and bot port", () => {
    expect(() =>
      serve({
        dbPath: join(h.dir, "x.db"),
        port: 0,
        adminPort: 0,
        hostname: "0.0.0.0",
        runnerTickMs: 0,
      }),
    ).toThrow(/loopback only/)
    expect(() =>
      serve({ dbPath: join(h.dir, "y.db"), port: h.port + 0, adminPort: h.port, runnerTickMs: 0 }),
    ).toThrow()
    // Unset, there is no Admin API at all.
    const plain = serve({ dbPath: join(h.dir, "z.db"), port: 0, runnerTickMs: 0 })
    expect(plain.adminUrl).toBeUndefined()
    void plain.stop()
  })
})

describe("provisioning a bot without the CLI", () => {
  test("a person, a device, a bot and an owner grant: each token shown once and working", async () => {
    const person = await admin("POST", "/people", { name: "Ann" })
    expect(person.status).toBe(201)
    const personId = person.json.person.id

    const bot = await admin("POST", "/bots", { name: "jess" })
    expect(bot.status).toBe(201)
    expect(bot.json.bot.token).toMatch(/^pb_/)
    expect((await admin("POST", "/bots", { name: "jess" })).status).toBe(409)
    expect((await admin("POST", "/bots", { name: "Not A Name" })).status).toBe(400)

    const grant = await admin("PUT", `/grants/${personId}/jess`, { owner: true })
    expect(grant.json).toEqual({ granted: true, owner: true })
    const device = await admin("POST", `/people/${personId}/devices`, { label: "lasso" })
    expect(device.status).toBe(201)
    expect(device.json.device.token).toMatch(/^pd_/)

    // The tokens are real: the person's client and the bot's channel both get in.
    const me = await h.call(device.json.device.token, "GET", "/v1/me")
    expect(me.json.person.name).toBe("Ann")
    expect(me.json.bots).toMatchObject([{ name: "jess", is_owner: true }])
    expect((await h.call(bot.json.bot.token, "GET", "/bot/v1/config")).json.bot).toBe("jess")

    // Nothing reads a token back: not the overview, not any listing.
    for (const path of ["/overview", "/people", "/bots", "/grants"]) {
      const r = await admin("GET", path)
      expect(r.status).toBe(200)
      expect(r.text).not.toMatch(/p[abd]_[A-Za-z0-9_-]{20}/)
      expect(r.text).not.toContain(hashToken(bot.json.bot.token))
      expect(r.text).not.toContain(hashToken(device.json.device.token))
    }
  })

  test("GET /overview is people, bots, grants and each bot's channel state in one response", async () => {
    const ann = h.store.addPerson("Ann")
    const bot = h.store.addBot("jess")
    h.store.addBot("idle")
    h.store.grant(ann.id, "jess", true)
    const device = h.store.addDevice(ann.id, "phone")

    const before = (await admin("GET", "/overview")).json
    expect(before.people).toEqual([
      {
        id: ann.id,
        name: "Ann",
        disabled: false,
        grants: [{ bot: "jess", owner: true }],
        devices: [{ id: device.id, label: "phone", revoked: false }],
      },
    ])
    expect(before.grants).toEqual([{ person_id: ann.id, person: "Ann", bot: "jess", owner: true }])
    expect(before.bots).toEqual([
      { id: expect.any(String), name: "idle", permission_relay: false, connected: false },
      { id: bot.id, name: "jess", permission_relay: false, connected: false },
    ])

    await h.claim(bot.token)
    const live = (await admin("GET", "/overview")).json.bots.find((b: any) => b.name === "jess")
    expect(live.connected).toBe(true)
    expect(typeof live.last_seen_at).toBe("string")
    // Away for a while: not connected, and when it was last seen is still there.
    h.clock.offset += 5 * 60_000
    const away = (await admin("GET", "/bots")).json.bots.find((b: any) => b.name === "jess")
    expect(away).toMatchObject({ connected: false, last_seen_at: live.last_seen_at })
  })

  test("people: disable and enable; devices: revoke", async () => {
    const ann = (await admin("POST", "/people", { name: "Ann" })).json.person
    const device = (await admin("POST", `/people/${ann.id}/devices`)).json.device
    expect((await h.call(device.token, "GET", "/v1/me")).status).toBe(200)

    expect((await admin("POST", `/people/${ann.id}/disable`)).json).toEqual({ disabled: true })
    expect((await h.call(device.token, "GET", "/v1/me")).status).toBe(401)
    expect((await admin("GET", "/people")).json.people[0].disabled).toBe(true)
    await admin("POST", `/people/${ann.id}/enable`)
    expect((await h.call(device.token, "GET", "/v1/me")).status).toBe(200)

    expect((await admin("DELETE", `/devices/${device.id}`)).status).toBe(200)
    expect((await h.call(device.token, "GET", "/v1/me")).status).toBe(401)
    expect((await admin("DELETE", `/devices/${device.id}`)).status).toBe(404)
    expect((await admin("POST", "/people/u_nobody/disable")).status).toBe(404)
    expect((await admin("POST", "/people/u_nobody/devices")).status).toBe(404)
    expect((await admin("POST", "/people", { name: 'Ann"><' })).status).toBe(400)
  })

  test("bots: rotate the token, switch the permission relay, and grants given and taken", async () => {
    const ann = (await admin("POST", "/people", { name: "Ann" })).json.person
    const bot = (await admin("POST", "/bots", { name: "jess" })).json.bot
    const device = (await admin("POST", `/people/${ann.id}/devices`)).json.device

    const rotated = await admin("POST", "/bots/jess/token")
    expect(rotated.json.token).toMatch(/^pb_/)
    expect((await h.call(bot.token, "GET", "/bot/v1/config")).status).toBe(401)
    expect((await h.call(rotated.json.token, "GET", "/bot/v1/config")).status).toBe(200)

    // This is the one place the relay is turned on from outside the CLI: the admin's.
    const on = await admin("PATCH", "/bots/jess", { permission_relay: true })
    expect(on.json.bot).toMatchObject({ name: "jess", permission_relay: true })
    expect((await h.call(rotated.json.token, "GET", "/bot/v1/config")).json.permission_relay).toBe(
      true,
    )
    await admin("PATCH", "/bots/jess", { permission_relay: false })
    expect(h.store.botConfig(bot.id).permission_relay).toBe(false)
    expect((await admin("PATCH", "/bots/jess", {})).status).toBe(400)

    // A grant by the person's name, without ownership; then ownership; then gone.
    expect((await admin("PUT", "/grants/Ann/jess")).json).toEqual({ granted: true, owner: false })
    expect((await h.call(device.token, "GET", "/v1/bots")).json.bots[0].is_owner).toBe(false)
    await admin("PUT", `/grants/${ann.id}/jess`, { owner: true })
    expect((await h.call(device.token, "GET", "/v1/bots")).json.bots[0].is_owner).toBe(true)
    expect((await admin("DELETE", `/grants/${ann.id}/jess`)).status).toBe(200)
    expect((await h.call(device.token, "GET", "/v1/bots")).json.bots).toEqual([])
    expect((await admin("GET", "/grants")).json.grants).toEqual([])

    for (const [method, path] of [
      ["POST", "/bots/nope/token"],
      ["PATCH", "/bots/nope"],
      ["DELETE", "/bots/nope"],
      ["PUT", `/grants/${ann.id}/nope`],
      ["PUT", "/grants/u_nobody/jess"],
      ["DELETE", "/grants/u_nobody/jess"],
    ] as const) {
      const r = await admin(
        method,
        path,
        method === "PATCH" ? { permission_relay: true } : undefined,
      )
      expect(r.status).toBe(404)
    }
  })

  test("deleting a bot takes everything that was its, and leaves the rest", async () => {
    const ann = h.store.addPerson("Ann")
    const jess = h.store.addBot("jess")
    const other = h.store.addBot("other")
    h.store.grant(ann.id, "jess", true)
    h.store.grant(ann.id, "other", true)
    const device = h.store.addDevice(ann.id)
    const threads = (await h.call(device.token, "GET", "/v1/threads")).json.threads
    const jessThread = threads.find((t: any) => t.bot === "jess").id
    const otherThread = threads.find((t: any) => t.bot === "other").id

    const up = await fetch(`${h.url}/v1/attachments`, {
      method: "POST",
      headers: { Authorization: `Bearer ${device.token}` },
      body: "some notes",
    })
    const file = ((await up.json()) as any).attachment.id
    await h.call(device.token, "POST", `/v1/threads/${jessThread}/messages`, {
      text: "hi jess",
      attachments: [file],
    })
    await h.call(device.token, "POST", `/v1/threads/${otherThread}/messages`, { text: "hi other" })
    await h.call(jess.token, "POST", "/bot/v1/ask", { question: "Yes?" })
    await h.call(jess.token, "POST", "/bot/v1/job_create", {
      name: "j",
      message: "m",
      cron: "0 8 * * *",
      time_zone: "UTC",
    })
    const files = join(h.dir, "parley-data", "attachments")
    expect(readdirSync(files)).toEqual([file])

    expect((await admin("DELETE", "/bots/jess")).json).toEqual({ deleted: true })
    expect((await h.call(jess.token, "GET", "/bot/v1/config")).status).toBe(401)
    expect((await h.call(device.token, "GET", `/v1/threads/${jessThread}/messages`)).status).toBe(
      404,
    )
    expect((await h.call(device.token, "GET", "/v1/asks?state=all")).json.asks).toEqual([])
    expect(existsSync(join(files, file))).toBe(false)
    const count = (table: string) =>
      (h.store.db.query(`SELECT COUNT(*) AS n FROM parley_${table}`).get() as { n: number }).n
    expect([count("jobs"), count("asks"), count("attachments"), count("bot_tokens")]).toEqual([
      0, 0, 0, 1,
    ])
    expect(count("bot_events")).toBe(1)

    // The other bot, the person and their device are as they were.
    expect((await h.call(other.token, "GET", "/bot/v1/config")).status).toBe(200)
    const kept = await h.call(device.token, "GET", `/v1/threads/${otherThread}/messages`)
    expect(kept.json.messages.map((m: any) => m.text)).toEqual(["hi other"])
    expect((await admin("GET", "/overview")).json.bots.map((b: any) => b.name)).toEqual(["other"])
    // The name is free again.
    expect((await admin("POST", "/bots", { name: "jess" })).status).toBe(201)
  })
})

describe("bot presence, for the people who hold the bot", () => {
  test("the stream says when a bot's channel connects and when it has gone, once each", async () => {
    const ann = h.store.addPerson("Ann")
    const cy = h.store.addPerson("Cy")
    const jess = h.store.addBot("jess")
    h.store.grant(ann.id, "jess", true)
    const annToken = h.store.addDevice(ann.id).token
    const cyToken = h.store.addDevice(cy.id).token
    const s = await openStream(h.url, annToken)
    const stranger = await openStream(h.url, cyToken)
    await s.next()
    await stranger.next()

    await h.claim(jess.token)
    const up = await s.next()
    expect(up.event).toBe("bot_presence")
    expect(up.data).toMatchObject({ bot: "jess", bot_id: jess.id, connected: true })
    expect(typeof up.data.last_seen_at).toBe("string")
    expect((await h.call(annToken, "GET", "/v1/bots")).json.bots[0]).toMatchObject({
      connected: true,
      last_seen_at: up.data.last_seen_at,
    })

    // Polling on says nothing new.
    await h.claim(jess.token)
    await h.runner.tick()
    await expect(s.next(300)).rejects.toThrow()
    const lastSeen = (await h.call(annToken, "GET", "/v1/bots")).json.bots[0].last_seen_at

    // A minute without a poll: gone.
    h.clock.offset += 61_000
    await h.runner.tick()
    await h.runner.tick()
    const down = await s.next()
    expect(down.event).toBe("bot_presence")
    expect(down.data).toMatchObject({ bot: "jess", connected: false, last_seen_at: lastSeen })
    expect((await h.call(annToken, "GET", "/v1/bots")).json.bots[0].connected).toBe(false)
    await expect(s.next(300)).rejects.toThrow()

    // Back again.
    await h.claim(jess.token)
    expect((await s.next()).data.connected).toBe(true)
    s.close()

    // Someone who does not hold the bot heard none of it.
    await expect(stranger.next(200)).rejects.toThrow()
    stranger.close()
    expect(
      h.store.db.query("SELECT 1 FROM parley_events WHERE person_id = ?").all(cy.id),
    ).toHaveLength(0)
  })
})
