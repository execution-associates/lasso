/**
 * What is the relay's own: reconnecting, a server that goes away and comes
 * back, a second relay taking over, version skew, and bot tools over HTTP.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mcpHeaders, modern, modernParams, prefix } from "@lasso/protocol"
import { channelText, type Injector } from "../../server/src/relay.ts"
import { type Harness, harness, world } from "../../server/test/helpers.ts"
import { type ChannelEvent, relayBinary, relayTransport, spawnChannel } from "./spawn.ts"
import { ompClient, relayRequests } from "./omp-client.ts"

// Built once before the first test starts its clock: a cold Go cache takes longer than a test may.
beforeAll(() => void relayBinary(), 180_000)

let h: Harness
let w: Awaited<ReturnType<typeof world>>
let botDir: string
const channels: { close(): Promise<void> }[] = []
/** The terminal lasso says the bot runs in: null, as for most tests, is none it knows. */
let ownTerminal: string | null | undefined
/** For an omp bot: the session's side of a direct handover, else undefined (Claude Code). */
let direct: Injector | undefined
/** How many more times asking what the bot runs fails, as while lasso cannot tell. */
let unknownFor = 0
beforeEach(async () => {
  ownTerminal = null
  direct = undefined
  unknownFor = 0
  h = await harness({
    botTerminal: async () => ownTerminal,
    injector: async () => {
      if (unknownFor > 0) {
        unknownFor--
        throw new Error("cannot tell yet")
      }
      return direct
    },
  })
  w = await world(h)
  botDir = mkdtempSync(join(tmpdir(), "chat-bot-"))
})
afterEach(async () => {
  for (const c of channels.splice(0)) await c.close().catch(() => {})
  await h.close()
  rmSync(botDir, { recursive: true, force: true })
})
const relay = async (start: { list?: boolean; env?: Record<string, string> } = {}) => {
  const c = await spawnChannel(h.url, w.jess.token, botDir, start)
  channels.push(c)
  return c
}
const until = async (check: () => boolean | Promise<boolean>, ms = 8000) => {
  const deadline = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("that did not happen in time")
    await Bun.sleep(25)
  }
}
const states = async () =>
  (await h.call(w.annToken, "GET", `/v1/bots/jess/messages`)).json.messages
    .filter((m: any) => m.role === "person")
    .map((m: any) => `${m.text}:${m.state}`)
/** Everything a relay hands over in `ms`, in order. */
async function drain(c: { next(ms?: number): Promise<ChannelEvent> }, ms: number) {
  const got: string[] = []
  for (;;) {
    try {
      got.push((await c.next(ms)).content)
    } catch {
      return got
    }
  }
}
const raw = (
  path: string,
  { relay, session, ...init }: RequestInit & { relay?: string; session?: string } = {},
) =>
  fetch(h.url + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${w.jess.token}`,
      "Lasso-Chat-Relay-Protocol": relay ?? "1.0",
      "Lasso-Chat-Relay-Session": session ?? "raw-session-1",
      ...(init.headers as Record<string, string> | undefined),
    },
  })
const clientInfo = { name: "bot", version: "0" }
const rpc = (
  method: string,
  params: Record<string, unknown>,
  more: { relay?: string; session?: string } = {},
) =>
  raw("/relay/v1/rpc", {
    method: "POST",
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: modernParams(params, clientInfo),
    }),
    ...more,
  }).then(async (r) => ({ status: r.status, json: (await r.json()) as any }))

describe("a relay that comes and goes", () => {
  test("what was sent while no relay was there arrives when one connects", async () => {
    await w.send(w.annToken, "jess", "one")
    await w.send(w.annToken, "jess", "two")
    expect(await states()).toEqual(["one:queued", "two:queued"])
    const c = await relay()
    expect(await drain(c, 1500)).toEqual(["one", "two"])
    expect(await states()).toEqual(["one:delivered", "two:delivered"])
  })

  test("an event a dead relay was handed and never confirmed is delivered again by the next one", async () => {
    await w.send(w.annToken, "jess", "held by the dead one")
    // A session that took the event and died before it said so.
    const lost = await h.claim(w.jess.token, "session-that-died")
    expect(lost?.content).toBe("held by the dead one")

    const first = await relay()
    const again = await first.next()
    expect(again.content).toBe("held by the dead one")
    // A fresh key: the dead session's no longer opens the conversation.
    expect(again.meta.reply_token).not.toBe(lost?.meta.reply_token)
    expect(
      (
        await first.tool("reply", {
          reply_token: lost?.meta.reply_token,
          text: "x",
        })
      ).isError,
    ).toBe(true)

    // The relay itself is restarted mid-conversation: what comes next reaches the new one, once.
    await first.close()
    channels.length = 0
    await w.send(w.annToken, "jess", "after the restart")
    const second = await relay()
    expect(await drain(second, 1500)).toEqual(["after the restart"])
    const reply = await second.tool("reply", {
      reply_token: again.meta.reply_token,
      text: "Still here.",
    })
    expect(reply.isError).toBe(false)
  })

  test("a second relay for the same bot takes over, as a restarted channel does", async () => {
    const first = await relay()
    await w.send(w.annToken, "jess", "to the first")
    expect((await first.next()).content).toBe("to the first")

    const second = await relay()
    await until(() => first.stderr().includes("another session for this bot connected"))
    await w.send(w.annToken, "jess", "to whoever holds the bot")
    expect((await second.next()).content).toBe("to whoever holds the bot")
    await expect(first.next(500)).rejects.toThrow()
    // The one that was replaced still answers its session's tool calls.
    expect((await first.tool("job_list", {})).isError).toBe(false)
  })
})

describe("a relay in another terminal than the bot's", () => {
  test("never takes the bot's events from the relay in the bot's own terminal", async () => {
    ownTerminal = "titan/t9"
    const own = await relay({ env: { HC_TERMINAL_ID: "t9" } })
    await w.send(w.annToken, "jess", "before")
    expect((await own.next()).content).toBe("before")

    // A second session in the bot's folder, as a fork started by hand is.
    const stray = await relay({ env: { HC_TERMINAL_ID: "t5" } })
    await until(() => stray.stderr().includes("not the bot's own"))
    await w.send(w.annToken, "jess", "after")
    expect((await own.next()).content).toBe("after")
    await expect(stray.next(500)).rejects.toThrow()
    await until(async () => (await states()).includes("after:delivered"))
  })

  test("a relay in no terminal at all is not the bot's either", async () => {
    ownTerminal = "t9"
    const own = await relay({ env: { HC_TERMINAL_ID: "t9" } })
    // A session started over ssh or in a plain shell: no $HC_TERMINAL_ID.
    const stray = await relay()
    await until(() => stray.stderr().includes("not the bot's own"))
    await w.send(w.annToken, "jess", "still mine")
    expect((await own.next()).content).toBe("still mine")
  })

  test("a bot lasso runs in no terminal it knows: the newest relay holds its events", async () => {
    ownTerminal = null
    await relay({ env: { HC_TERMINAL_ID: "t5" } })
    const second = await relay()
    await w.send(w.annToken, "jess", "to the newest")
    expect((await second.next()).content).toBe("to the newest")
  })

  test("while lasso cannot tell where the bot runs, its relay waits a moment and then connects", async () => {
    ownTerminal = undefined
    const own = await relay({ env: { HC_TERMINAL_ID: "t9" } })
    await w.send(w.annToken, "jess", "held a moment")
    await expect(own.next(500)).rejects.toThrow()
    ownTerminal = "t9"
    expect((await own.next(10_000)).content).toBe("held a moment")
  })
})

describe("events the bot's other servers push through lasso", () => {
  const pushed = (body: unknown, { bot = "jess", token = w.jess.token } = {}) =>
    fetch(`${h.url}/hooks/bots/${bot}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, json: (await r.json()) as any }))

  test("each event reaches the bot's session once, however many sessions push it", async () => {
    const c = await relay()
    const event = {
      content: "New mail from Ann: lunch?",
      source: "gmail-channel",
      id: "42",
      meta: {
        from_email: "ann@example.com",
        event: "forged",
        is_owner: "true",
        source: "gmail-channel",
        subject: 'say "hi" <now>',
      },
    }
    expect(await pushed(event)).toEqual({ status: 202, json: { status: "queued" } })
    // A second session's copy of the same server pushes it again.
    expect(await pushed(event)).toEqual({ status: 202, json: { status: "duplicate" } })
    const got = await c.next()
    expect(got.content).toBe("New mail from Ann: lunch?")
    expect(got.meta.origin).toBe("gmail-channel")
    expect(got.meta.event).toBe("external")
    expect(got.meta.from_email).toBe("ann@example.com")
    expect(got.meta.subject).toBe("say hi now")
    // Chat's own attributes stay chat's: the server's are kept beside them, marked.
    expect(got.meta.is_owner).toBeUndefined()
    expect(got.meta.src_is_owner).toBe("true")
    expect(got.meta.src_event).toBe("forged")
    expect(got.meta.source).toBeUndefined()
    expect(got.meta.src_source).toBe("gmail-channel")
    await expect(c.next(500)).rejects.toThrow()
    // Another server's event with the same id is its own.
    expect((await pushed({ ...event, source: "hotline" })).json.status).toBe("queued")
    expect((await c.next()).meta.origin).toBe("hotline")
  })

  test("what was pushed while no session was there arrives when one connects", async () => {
    expect((await pushed({ content: "early", source: "hotline", id: "a" })).json.status).toBe(
      "queued",
    )
    const c = await relay()
    expect((await c.next()).content).toBe("early")
  })

  test("a server checking in reaches nothing, and lasso keeps when it last did", async () => {
    const c = await relay()
    const beat = { source: "whatsapp-channel", beat: { pid: 4242, pending: 3, oldest_ms: 9000 } }
    expect(await pushed(beat)).toEqual({ status: 202, json: { status: "seen" } })
    await expect(c.next(500)).rejects.toThrow()
    const seen = () =>
      h.store.db.all<{
        source: string
        pid: number
        beat_at: number | null
        pushed_at: number | null
        pending: number | null
        oldest_ms: number | null
      }>(
        "SELECT source, pid, beat_at, pushed_at, pending, oldest_ms FROM chat_channel_seen ORDER BY pid",
      )
    const [first] = await seen()
    expect(first).toMatchObject({
      source: "whatsapp-channel",
      pid: 4242,
      pending: 3,
      oldest_ms: 9000,
    })
    expect(Date.now() - Number(first!.beat_at)).toBeLessThan(5000)
    // An event it pushes counts as reaching lasso too, by its pid when it says.
    const event = { content: "hi", source: "whatsapp-channel", id: "w1", pid: 4242 }
    expect((await pushed(event)).json.status).toBe("queued")
    expect((await c.next()).content).toBe("hi")
    expect(Number((await seen())[0]!.pushed_at)).toBeGreaterThan(0)
    // A server that does not count what it holds says so with nothing.
    expect((await pushed({ source: "gmail-channel", beat: {} })).status).toBe(202)
    expect((await seen()).find((one) => one.source === "gmail-channel")).toMatchObject({
      pid: 0,
      pending: null,
    })
    expect((await pushed({ source: "a b", beat: {} })).status).toBe(400)
    expect((await pushed({ source: "x", beat: { pending: -1 } })).status).toBe(400)
    expect((await pushed({ source: "x", beat: {} }, { token: "pb_not-a-token" })).status).toBe(401)
  })

  test("only the bot's own token, for its own name, with a well-formed event", async () => {
    const event = { content: "x", source: "gmail-channel", id: "1" }
    expect((await pushed(event, { bot: "someone-else" })).status).toBe(401)
    expect((await pushed(event, { token: "pb_not-a-token" })).status).toBe(401)
    expect((await pushed({ ...event, id: "" })).status).toBe(400)
    expect((await pushed({ ...event, meta: { "Bad-Key": "v" } })).status).toBe(400)
    expect((await pushed({ ...event, source: "a b" })).status).toBe(400)
    expect((await pushed({ ...event, content: "y".repeat(70 * 1024) })).status).toBe(400)
  })
})

describe("a bot whose program shows nothing a channel notifies (omp)", () => {
  /** What the bot's session took, in order, as the text its extension shows it. */
  const shown: string[] = []
  let refusals = 0
  beforeEach(() => {
    shown.length = 0
    refusals = 0
    direct = async (event) => {
      if (refusals > 0) {
        refusals--
        return false
      }
      shown.push(channelText("lasso-chat", event.content, event.meta))
      return true
    }
  })

  async function omp() {
    const transport = relayTransport(h.url, w.jess.token, botDir, { HC_TERMINAL_ID: "t9" })
    const notifications: string[] = []
    channels.push(transport)
    const { call, send } = await ompClient(transport, (method) => notifications.push(method))
    expect(await call("server/discover")).toMatchObject({ supportedVersions: [modern] })
    expect((await send("tools/list", {})).error?.code).toBe(-32602)
    await call("tools/list")
    return { call, notifications }
  }

  test("each event is handed to the session as its channel tag, once, and none goes to the relay", async () => {
    ownTerminal = "t9"
    const c = await omp()
    await w.send(w.annToken, "jess", "hola")
    await fetch(`${h.url}/hooks/bots/jess`, {
      method: "POST",
      headers: { Authorization: `Bearer ${w.jess.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        content: "WhatsApp from Rubi",
        source: "whatsapp-channel",
        id: "wa1",
      }),
    })
    await until(() => shown.length === 2)
    expect(shown[0]).toMatch(
      /^<channel source="lasso-chat" [^>]*event="message"[^>]*>\nhola\n<\/channel>$/,
    )
    expect(shown[0]).toContain('reply_token="')
    expect(shown[1]).toMatch(/origin="whatsapp-channel"/)
    expect(shown[1]).toContain(">\nWhatsApp from Rubi\n</channel>")
    await until(async () => (await states()).includes("hola:delivered"))
    expect(c.notifications).toEqual([])
    // The relay still answers the session's tools: reply with the tag's token.
    const token = /reply_token="([^"]+)"/.exec(shown[0]!)?.[1]
    const reply = await c.call("tools/call", {
      name: "reply",
      arguments: { reply_token: token, text: "¡Hola!" },
    })
    expect(reply?.isError).not.toBe(true)
    const messages = await h.call(w.annToken, "GET", "/v1/bots/jess/messages")
    expect(messages.json.messages.at(-1).text).toBe("¡Hola!")
    await Bun.sleep(300)
    expect(shown).toHaveLength(2)
  })

  test("an event the session did not take is handed again, before any later one", async () => {
    refusals = 2
    await omp()
    await w.send(w.annToken, "jess", "first")
    await w.send(w.annToken, "jess", "second")
    await until(() => shown.length === 2, 15_000)
    expect(shown.map((one) => one.split("\n")[1])).toEqual(["first", "second"])
    expect(await states()).toEqual(["first:delivered", "second:delivered"])
  })

  test("while lasso cannot tell what the bot runs, its events wait in order", async () => {
    unknownFor = 2
    await omp()
    unknownFor = 2
    await w.send(w.annToken, "jess", "one")
    await w.send(w.annToken, "jess", "two")
    await until(() => shown.length === 2, 15_000)
    expect(shown.map((one) => one.split("\n")[1])).toEqual(["one", "two"])
  })
})

describe("a server that goes away and comes back", () => {
  test("the stdio side stays alive, and no event is lost or delivered twice", async () => {
    const c = await relay()
    await w.send(w.annToken, "jess", "before")
    const before = await c.next()
    expect(before.content).toBe("before")
    await until(async () => (await states())[0] === "before:delivered")

    await h.down()
    // Claude Code keeps talking to the relay: the handshake's answers are remembered…
    const listed = await c.client.listTools()
    expect(listed.tools.map((t) => t.name)).toContain("reply")
    expect(listed.tools[0]?.["_meta"]).toEqual({ "anthropic/alwaysLoad": true })
    // …and a tool call says plainly that nothing happened.
    const offline = await c.tool("reply", {
      reply_token: before.meta.reply_token,
      text: "Are you there?",
    })
    expect(offline.isError).toBe(true)
    expect(offline.text).toContain("Lasso is not reachable")
    await Bun.sleep(1200)

    await h.up()
    // Sent the moment it is back, before the relay has found it again.
    await w.send(w.annToken, "jess", "after one")
    await w.send(w.annToken, "jess", "after two")
    expect(await drain(c, 6000)).toEqual(["after one", "after two"])
    expect(await states()).toEqual([
      "before:delivered",
      "after one:delivered",
      "after two:delivered",
    ])
    // The reply that failed was never stored; the same key still answers.
    const retried = await c.tool("reply", {
      reply_token: before.meta.reply_token,
      text: "Back now.",
    })
    expect(retried.isError).toBe(false)
    const bots = (await h.call(w.annToken, "GET", `/v1/bots/jess/messages`)).json.messages
      .filter((m: any) => m.role === "bot")
      .map((m: any) => m.text)
    expect(bots).toEqual(["Back now."])
  }, 30_000)

  test("an event in flight when the server died is delivered once it is back, exactly once", async () => {
    // The relay is connected but Claude Code has not listed the tools: nothing is handed over yet.
    const c = await relay({ list: false })
    await w.send(w.annToken, "jess", "caught in the restart")
    await h.down()
    await h.up()
    await c.client.listTools()
    expect(await drain(c, 6000)).toEqual(["caught in the restart"])
    expect(await states()).toEqual(["caught in the restart:delivered"])
    // And a watch's run still works on the new server, with the same relay.
    const job = await c.tool("job_create", {
      name: "echo",
      cron: "0 3 * * *",
      time_zone: "UTC",
      command: "echo alive after the restart",
    })
    expect((await h.call(w.annToken, "POST", `/v1/jobs/${job.json.job.id}/run`)).status).toBe(202)
    expect((await c.next()).content).toContain("alive after the restart")
  }, 30_000)
})

test("a permission request can beat the relay stream back after restart", async () => {
  await h.store.setPermissionRelay("jess", true)
  await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo })
  await h.down()
  await h.up()
  const result = await raw("/relay/v1/rpc", {
    method: "POST",
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/claude/channel/permission_request",
      params: {
        request_id: "abcde",
        tool_name: "Bash",
        description: "List files",
        input_preview: "ls",
      },
    }),
  })
  expect(result.status).toBe(204)
  expect((await h.call(w.annToken, "GET", "/v1/asks")).json.asks).toMatchObject([
    { bot: "jess", category: "permission" },
  ])
})

describe("version skew", () => {
  test("Claude channel discovery falls back to the notification-capable handshake", async () => {
    const transport = relayTransport(h.url, w.jess.token, botDir)
    channels.push(transport)
    const notifications: string[] = []
    const send = await relayRequests(transport, (method) => notifications.push(method))
    expect((await send("server/discover", modernParams({}, clientInfo))).error?.code).toBe(-32601)
    expect(
      (await send("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo }))
        .result,
    ).toMatchObject({
      capabilities: { experimental: { "claude/channel": {} } },
    })
    await transport.send({ jsonrpc: "2.0", method: "notifications/initialized" })
    expect((await send("tools/list", {})).result?.tools).toBeArray()
    await w.send(w.annToken, "jess", "via Claude")
    await until(() => notifications.includes("notifications/claude/channel"))
    await until(async () => (await states())[0] === "via Claude:delivered")
  })

  test("a relay of the same major protocol is accepted, whatever its minor", async () => {
    direct = async () => false
    for (const protocol of ["1.0", "1.7", "1.0"]) {
      const made = await rpc("tools/call", { name: "job_list", arguments: {} }, { relay: protocol })
      expect(made.json.result.isError).toBeUndefined()
    }
  })

  test("a relay too old still discovers tools, and every tool says to update it", async () => {
    direct = async () => false
    for (const protocol of ["0.9", "", "banana"]) {
      const hello = await rpc("server/discover", {}, { relay: protocol })
      expect(hello.json.result._meta[prefix + "serverInfo"].name).toBe("chat")
      expect(
        (await rpc("tools/list", {}, { relay: protocol })).json.result.tools.length,
      ).toBeGreaterThan(5)
      const call = await rpc("tools/call", { name: "job_list", arguments: {} }, { relay: protocol })
      expect(call.json.result.isError).toBe(true)
      expect(call.json.result.content[0].text).toContain("lasso-chat-relay needs updating")
      const stream = await raw("/relay/v1/stream", { relay: protocol })
      const text = await stream.text()
      expect(text).toContain("event: closed")
      expect(text).toContain('"reason":"too_old"')
    }
    // Nothing was done for it, and nothing is handed to it.
    expect(await h.store.jobs.list(w.jess.id)).toEqual([])
    const newer = await rpc("tools/call", { name: "job_list", arguments: {} }, { relay: "2.0" })
    expect(newer.json.result.content[0].text).toContain("the server needs updating")
  })

  test("the relay endpoints take the bot's token and nothing else", async () => {
    for (const token of ["", "pb_wrong", w.annToken]) {
      for (const [method, path] of [
        ["POST", "/relay/v1/rpc"],
        ["GET", "/relay/v1/stream"],
        ["POST", "/relay/v1/ack"],
        ["POST", "/relay/v1/ops/op_x"],
        ["GET", "/relay/v1/ops/op_x/data"],
        ["POST", "/mcp"],
      ] as const) {
        const r = await raw(path, {
          method,
          headers: { Authorization: `Bearer ${token}` },
          ...(method === "POST" ? { body: "{}" } : {}),
        })
        expect(r.status).toBe(401)
      }
    }
    // Another bot cannot answer, or read, an operation that is not its own.
    const other = { Authorization: `Bearer ${w.other.token}` }
    expect((await raw("/relay/v1/ops/op_unknown/data", { headers: other })).status).toBe(404)
    expect(
      (await raw("/relay/v1/ops/op_unknown", { method: "POST", headers: other, body: "{}" }))
        .status,
    ).toBe(404)
    // A session id is a short opaque word.
    expect((await rpc("ping", {}, { session: "x" })).status).toBe(400)
  })
})

describe("bot tools over HTTP, with no relay", () => {
  async function post(
    method: string,
    params: Record<string, unknown>,
    headers = mcpHeaders(method, params),
  ) {
    headers.set("Authorization", `Bearer ${w.jess.token}`)
    const res = await fetch(`${h.url}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })
    expect(res.headers.has("Mcp-Session-Id")).toBe(false)
    const json: unknown = await res.json()
    return { status: res.status, json }
  }

  async function call(method: string, params = {}) {
    const { status, json } = await post(method, modernParams(params, clientInfo))
    expect(status).toBe(200)
    if (!json || typeof json !== "object" || !("result" in json)) throw new Error("expected result")
    const result = json.result
    if (!result || typeof result !== "object") throw new Error("invalid result")
    expect(result).toMatchObject({ resultType: "complete" })
    return result
  }

  async function tool(name: string, args: Record<string, unknown>) {
    const r = await call("tools/call", { name, arguments: args })
    if (!("content" in r) || !Array.isArray(r.content) || typeof r.content[0]?.text !== "string")
      throw new Error("expected a tool result with text")
    return { isError: "isError" in r && r.isError === true, text: r.content[0].text }
  }

  test("discovery advertises tools but no unsolicited channel; reply works without a session", async () => {
    const info = await call("server/discover")
    expect(info).toMatchObject({
      supportedVersions: [modern],
      capabilities: { tools: {} },
      instructions: expect.stringContaining("reply_token"),
    })
    expect(info).not.toHaveProperty("capabilities.experimental")
    expect((await raw("/mcp")).status).toBe(405)
    await w.send(w.annToken, "jess", "over http")
    const event = await h.claim(w.jess.token, "http-test")
    const reply = await tool("reply", { reply_token: event!.meta.reply_token, text: "Got it." })
    expect(reply.isError).toBe(false)
    expect(await states()).toEqual(["over http:delivered"])
  })

  test("rejects missing metadata, legacy versions and mismatched mirrors before a tool runs", async () => {
    expect((await post("initialize", { protocolVersion: "2025-11-25" })).status).toBe(400)
    const method = "notifications/initialized"
    const invalid = await raw("/mcp", {
      method: "POST",
      headers: Object.fromEntries(mcpHeaders(method, {})),
      body: JSON.stringify({ jsonrpc: "2.0", method, params: {} }),
    })
    expect(invalid.status).toBe(400)
    const params = modernParams({ name: "job_list" }, clientInfo)
    const headers = mcpHeaders("tools/call", params)
    headers.set("Mcp-Name", "job_delete")
    expect(await post("tools/call", params, headers)).toMatchObject({
      status: 400,
      json: { error: { code: -32020 } },
    })
    const old = "2025-11-25"
    headers.set("MCP-Protocol-Version", old)
    const legacy = { _meta: { ...params._meta, [prefix + "protocolVersion"]: old } }
    expect(await post("tools/call", legacy, headers)).toMatchObject({
      status: 400,
      json: { error: { code: -32022, data: { supported: [modern], requested: old } } },
    })
  })

  test("a session that still sends thread_id, and calls thread_read, keeps working", async () => {
    await w.send(w.annToken, "jess", "first")
    const e = (await h.claim(w.jess.token, "http-test"))!
    const stray = { thread_id: "t_from_an_old_tag", reply_token: e.meta.reply_token }

    const history = await tool("thread_read", stray)
    expect(history.isError).toBe(false)
    const read = JSON.parse(history.text)
    expect(read.bot).toBe("jess")
    expect(read.messages.map((m: any) => m.text)).toEqual(["first"])

    const asked = await tool("ask", {
      thread_id: "t_from_an_old_tag",
      question: "Go ahead?",
      dedupe_key: "go-ahead",
    })
    expect(asked.isError).toBe(false)
    expect((await h.call(w.annToken, "GET", "/v1/asks")).json.asks).toHaveLength(1)

    const reply = await tool("reply", { ...stray, text: "Done." })
    expect(reply.isError).toBe(false)
    const page = (await h.call(w.annToken, "GET", "/v1/bots/jess/messages")).json
    expect(page.bot).toBe("jess")
    expect(page.messages.map((m: any) => [m.role, m.text, m.bot])).toEqual([
      ["person", "first", "jess"],
      ["bot", "Done.", "jess"],
    ])
  })

  test("with nothing beside the bot, files stay where they are and a watch does not run", async () => {
    const up = await fetch(`${h.url}/v1/attachments`, {
      method: "POST",
      headers: { Authorization: `Bearer ${w.annToken}`, "X-Filename": "notes.txt" },
      body: "some notes",
    })
    const id = ((await up.json()) as any).attachment.id
    await h.call(w.annToken, "POST", `/v1/bots/jess/messages`, {
      text: "see file",
      attachments: [id],
    })
    const e = (await h.claim(w.jess.token, "http-test"))!
    const sent = await tool("reply", {
      reply_token: e.meta.reply_token,
      text: "here",
      attachments: ["report.pdf"],
    })
    expect(sent.isError).toBe(true)
    expect(sent.text).toContain("without lasso-chat-relay")

    const job = JSON.parse(
      (
        await tool("job_create", {
          name: "w",
          cron: "0 3 * * *",
          time_zone: "UTC",
          command: "echo hi",
        })
      ).text,
    ).job
    expect((await h.call(w.annToken, "POST", `/v1/jobs/${job.id}/run`)).status).toBe(202)
    await Bun.sleep(400)
    // Queued for a relay that is not there; never handed to the session.
    expect((await h.store.jobs.get(w.jess.id, "w")).running).toBe(true)
  })
})
