/** What an owner's client does with nothing but a device token. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { type Harness, harness, world } from "./helpers.ts"

let h: Harness
let w: Awaited<ReturnType<typeof world>>
beforeEach(async () => {
  h = await harness()
  w = await world(h)
})
afterEach(() => h.close())

const NOT_FOUND = JSON.stringify({ error: { code: "not_found", message: "Not found." } })

describe("who am I, and which bots do I hold", () => {
  test("GET /v1/me names the person, the device and their bots, with is_owner from the grant", async () => {
    const ann = await h.call(w.annToken, "GET", "/v1/me")
    expect(ann.status).toBe(200)
    expect(ann.json.person).toEqual({ id: w.ann.id, name: "Ann" })
    expect(ann.json.device).toEqual({ id: w.annDevice.id, label: "ann-phone" })
    expect(ann.json.bots).toEqual([
      { id: w.jess.id, name: "jess", is_owner: true, connected: false, permission_relay: false },
    ])
    expect(ann.json.settings).toEqual({})

    const bob = await h.call(w.bobToken, "GET", "/v1/me")
    expect(bob.json.bots.map((b: any) => [b.name, b.is_owner])).toEqual([
      ["jess", false],
      ["other", true],
    ])
    // What an owner may set is not shown to someone who is merely granted the bot.
    expect(bob.json.bots[0].permission_relay).toBeUndefined()
    expect((await h.call(w.cyToken, "GET", "/v1/me")).json.bots).toEqual([])
    // Nothing in it is a credential.
    expect(ann.text).not.toMatch(/(?<![A-Za-z0-9_-])(p[dbw]_|prt_)|token/)
  })

  test("GET /v1/bots follows the grants and says whether the bot's channel is there", async () => {
    expect((await h.call(w.annToken, "GET", "/v1/bots")).json.bots[0].connected).toBe(false)
    await h.claim(w.jess.token)
    const seen = (await h.call(w.annToken, "GET", "/v1/bots")).json.bots[0]
    expect(seen.connected).toBe(true)
    expect(typeof seen.last_seen_at).toBe("string")
    h.clock.offset += 5 * 60_000
    expect((await h.call(w.annToken, "GET", "/v1/bots")).json.bots[0].connected).toBe(false)

    await h.store.revokeGrant(w.ann.id, "jess")
    expect((await h.call(w.annToken, "GET", "/v1/bots")).json.bots).toEqual([])
  })

  test("a bot's settings are its owner's: anyone else gets the one 404", async () => {
    // A device token cannot give itself the power to approve tool use.
    const on = await h.call(w.annToken, "PATCH", "/v1/bots/jess", { permission_relay: true })
    expect(on.status).toBe(403)
    expect(on.json.error.code).toBe("admin_only")
    expect((await h.store.botConfig(w.jess.id)).permission_relay).toBe(false)
    await h.store.setPermissionRelay("jess", true)
    expect((await h.call(w.annToken, "GET", "/v1/me")).json.bots[0].permission_relay).toBe(true)
    for (const [token, bot] of [
      [w.bobToken, "jess"], // granted, not the owner
      [w.cyToken, "jess"], // no grant
      [w.annToken, "other"], // someone else's bot
      [w.annToken, "nope"], // no such bot
    ] as const) {
      const r = await h.call(token, "PATCH", `/v1/bots/${bot}`, { permission_relay: false })
      expect(r.status).toBe(404)
      expect(r.text).toBe(NOT_FOUND)
    }
    expect((await h.store.botConfig(w.jess.id)).permission_relay).toBe(true)
    // Its owner can turn it off.
    const off = await h.call(w.annToken, "PATCH", "/v1/bots/jess", { permission_relay: false })
    expect(off.status).toBe(200)
    expect(off.json.bot.permission_relay).toBe(false)
  })

  test("quiet hours need a zone, and a zone must be a real one", async () => {
    const put = (body: unknown) => h.call(w.annToken, "PUT", "/v1/me/settings", body)
    const noZone = await put({ quiet_hours: { start: "22:00", end: "07:00" } })
    expect(noZone.status).toBe(400)
    expect(noZone.json.error.code).toBe("time_zone_required")
    expect((await put({ time_zone: "Mars/Olympus" })).json.error.code).toBe("time_zone_invalid")
    expect((await put({ quiet_hours: { start: "25:00", end: "07:00" } })).status).toBe(400)

    const ok = await put({
      time_zone: "America/Los_Angeles",
      quiet_hours: { start: "22:00", end: "07:00" },
    })
    expect(ok.json.settings).toEqual({
      time_zone: "America/Los_Angeles",
      quiet_hours: { start: "22:00", end: "07:00" },
    })
    // The zone cannot be taken away from under the quiet hours.
    expect((await put({ time_zone: null })).json.error.code).toBe("time_zone_required")
    expect((await put({ quiet_hours: null, time_zone: null })).json.settings).toEqual({})
    expect((await h.call(w.annToken, "GET", "/v1/me")).json.settings).toEqual({})
  })
})

describe("the inbox", () => {
  const ask = (body: Record<string, unknown> = {}) =>
    h.call(w.jess.token, "POST", "/bot/v1/ask", { question: "Send it?", ...body })

  test("asks waiting, asks closed, and one ask by id", async () => {
    const a = (await ask({ options: [{ id: "y", label: "Yes" }] })).json.ask_id
    const b = (await ask()).json.ask_id
    await h.call(w.annToken, "POST", `/v1/asks/${a}/answer`, { choice: "y" })

    const ids = async (query: string) =>
      (await h.call(w.annToken, "GET", `/v1/asks${query}`)).json.asks.map((x: any) => x.id)
    expect(await ids("")).toEqual([b])
    expect(await ids("?state=closed")).toEqual([a])
    expect((await ids("?state=all")).toSorted()).toEqual([a, b].toSorted())
    expect((await h.call(w.annToken, "GET", "/v1/asks?state=nope")).status).toBe(400)

    const one = await h.call(w.annToken, "GET", `/v1/asks/${a}`)
    expect(one.json.ask).toMatchObject({ id: a, state: "answered", category: "other" })
    // Bob holds jess too, and still cannot read Ann's ask.
    const bobs = await h.call(w.bobToken, "GET", `/v1/asks/${a}`)
    expect(bobs.status).toBe(404)
    expect(bobs.text).toBe(NOT_FOUND)
  })
})
