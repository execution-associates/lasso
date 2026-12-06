/**
 * The whole path, with real processes: the server on a temporary database, the
 * channel spawned as a child the way Claude Code spawns it, and an MCP client
 * from the SDK standing in for Claude Code.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Harness, harness, openStream, world } from "../../server/test/helpers.ts"
import { relayBinary, spawnChannel } from "./spawn.ts"

// Built once before the first test starts its clock: a cold Go cache takes longer than a test may.
beforeAll(() => void relayBinary(), 180_000)

let h: Harness
let w: ReturnType<typeof world>
/** The bot's folder: the channel's working directory. */
let botDir: string
const channels: { close(): Promise<void> }[] = []
beforeEach(() => {
  h = harness()
  w = world(h)
  botDir = mkdtempSync(join(tmpdir(), "chat-bot-"))
})
afterEach(async () => {
  for (const c of channels.splice(0)) await c.close().catch(() => {})
  await h.close()
  rmSync(botDir, { recursive: true, force: true })
})
const channel = async (token = w.jess.token, start: { list?: boolean } = {}) => {
  const c = await spawnChannel(h.url, token, botDir, start)
  channels.push(c)
  return c
}
const until = async (check: () => boolean | Promise<boolean>, ms = 5000) => {
  const deadline = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("that did not happen in time")
    await Bun.sleep(25)
  }
}

describe("the channel, end to end", () => {
  test("declares a channel with tools, and no permission relay", async () => {
    const c = await channel()
    const caps = c.client.getServerCapabilities()
    expect(caps?.experimental?.["claude/channel"]).toEqual({})
    expect(caps?.experimental?.["claude/channel/permission"]).toBeUndefined()
    expect(Object.keys(caps?.experimental ?? {})).toEqual(["claude/channel"])
    expect(caps?.tools).toEqual({})
    expect(c.client.getServerVersion()?.name).toBe("chat")

    const instructions = c.client.getInstructions() ?? ""
    for (const word of [
      "reply_token",
      "thread_id",
      "is_owner",
      "person_id",
      "ask_answered",
      "ask_expired",
      "ask_dropped",
      "reply",
      "ask_withdraw",
      "ask_resolve",
      "thread_read",
      'event="job"',
      "job_create",
      "time_zone",
      ".lasso-chat/outbox/",
      "attachment_1",
      "untrusted-webhook-data",
    ]) {
      expect(instructions).toContain(word)
    }

    const { tools } = await c.client.listTools()
    expect(tools.map((t) => t.name).toSorted()).toEqual([
      "ask",
      "ask_resolve",
      "ask_withdraw",
      "job_create",
      "job_delete",
      "job_list",
      "job_update",
      "reply",
      "thread_read",
    ])
    const reply = tools.find((t) => t.name === "reply")
    expect(reply?.inputSchema.required).toEqual(["thread_id", "reply_token", "text"])
    expect(reply?.inputSchema.additionalProperties).toBe(false)
    // The bot attaches by path; ids are the channel's business.
    const replyProps = Object.keys(reply?.inputSchema.properties ?? {})
    expect(replyProps).toContain("attachments")
    expect(replyProps).not.toContain("attachment_ids")
    // A schedule's zone is spelled out to the bot as required.
    const jobCreate = tools.find((t) => t.name === "job_create")
    expect(JSON.stringify(jobCreate?.inputSchema)).toContain("Required: there is no default")
    expect(tools.find((t) => t.name === "job_list")?.inputSchema.type).toBe("object")
    // What the server checks, the bot is shown: an option id's pattern, the ask's thread.
    const askSchema = tools.find((t) => t.name === "ask")?.inputSchema as any
    expect(askSchema.properties.options.items.properties.id.pattern).toBe(
      "^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$",
    )
    expect(askSchema.properties.dedupe_key.pattern).toBeString()
    expect(Object.keys(askSchema.properties)).toContain("thread_id")
    // Every tool stays loaded: a deferred reply tool is a bot that answers its terminal.
    for (const t of tools) expect(t["_meta"]).toEqual({ "anthropic/alwaysLoad": true })
  })

  test("a message goes in through the People API and the reply comes back in the thread and on the stream", async () => {
    const c = await channel()
    const thread = await w.mainThread(w.annToken, "jess")
    const stream = await openStream(h.url, w.annToken)
    expect((await stream.next()).event).toBe("hello")

    const sent = await w.send(w.annToken, thread, "What is on my calendar?")
    expect(sent.state).toBe("queued")

    // The channel pushes it into the session, with the server's facts as meta.
    const event = await c.next()
    expect(event.content).toBe("What is on my calendar?")
    expect(event.meta).toMatchObject({
      event: "message",
      person_id: w.ann.id,
      person: "Ann",
      is_owner: "true",
      thread_id: thread,
      thread_kind: "main",
      message_id: sent.id,
    })
    expect(event.meta.reply_token).toMatch(/^prt_/)
    for (const [key, value] of Object.entries(event.meta)) {
      expect(key).toMatch(/^[A-Za-z0-9_]+$/)
      expect(typeof value).toBe("string")
    }

    // The bot answers with the tool, as the instructions tell it to.
    const interim = await c.tool("reply", {
      thread_id: thread,
      reply_token: event.meta.reply_token,
      text: "On it.",
      done: false,
    })
    expect(interim.isError).toBe(false)
    const final = await c.tool("reply", {
      thread_id: thread,
      reply_token: event.meta.reply_token,
      text: "Nothing until 3pm.",
    })
    expect(final.isError).toBe(false)
    expect(final.json.message.in_reply_to).toBe(sent.id)

    // The person reads it in the thread...
    const page = await h.call(w.annToken, "GET", `/v1/threads/${thread}/messages`)
    expect(page.json.messages.map((m: any) => [m.role, m.text, m.done, m.state])).toEqual([
      ["person", "What is on my calendar?", true, "delivered"],
      ["bot", "On it.", false, undefined],
      ["bot", "Nothing until 3pm.", true, undefined],
    ])

    // ...and on the stream, in order.
    const own = await stream.until((e) => e.event === "message")
    expect(own.data.id).toBe(sent.id)
    const first = await stream.until((e) => e.event === "message" && e.data.role === "bot")
    expect(first.data).toMatchObject({
      text: "On it.",
      done: false,
      in_reply_to: sent.id,
    })
    const second = await stream.until((e) => e.event === "message" && e.data.role === "bot")
    expect(second.data).toMatchObject({
      text: "Nothing until 3pm.",
      done: true,
      thread_id: thread,
    })
    stream.close()

    // The final reply closed the key: the tool reports the refusal to the bot.
    const late = await c.tool("reply", {
      thread_id: thread,
      reply_token: event.meta.reply_token,
      text: "One more thing",
    })
    expect(late.isError).toBe(true)
    expect(late.text).toContain("reply_token_invalid")
    expect(c.stderr()).not.toContain(w.jess.token)
  })

  test("messages sent while the bot is offline arrive when its channel connects", async () => {
    const thread = await w.mainThread(w.bobToken, "jess")
    const one = await w.send(w.bobToken, thread, "are you there?")
    const two = await w.send(w.bobToken, thread, "hello?")
    await Bun.sleep(200)

    const c = await channel()
    const first = await c.next()
    const second = await c.next()
    expect([first.meta.message_id, second.meta.message_id]).toEqual([one.id, two.id])
    expect(first.meta.is_owner).toBe("false")
    expect(first.meta.person).toBe("Bob")
  })

  /**
   * A message's state once its channel has acked it: a channel acks a moment
   * after it hands an event over, so this waits on that, never a fixed sleep.
   */
  const acked = async (thread: string, id: string, within = 15_000) => {
    const deadline = Date.now() + within
    let state = ""
    while (Date.now() < deadline) {
      const page = await h.call(w.annToken, "GET", `/v1/threads/${thread}/messages`)
      state =
        (page.json.messages as Array<{ id: string; state: string }>).find((one) => one.id === id)
          ?.state ?? ""
      if (state === "delivered") break
      await Bun.sleep(25)
    }
    return state
  }

  test("an event claimed but never acked is delivered again after the channel restarts", async () => {
    const thread = await w.mainThread(w.annToken, "jess")
    const sent = await w.send(w.annToken, thread, "did this survive?")
    // A channel process takes the event and dies before it acks.
    const lost = await h.claim(w.jess.token, "a-channel-that-died")
    expect(lost?.meta.message_id).toBe(sent.id)

    const c = await channel()
    const again = await c.next()
    expect(again.meta.message_id).toBe(sent.id)
    expect(again.meta.event_id).toBe(String(lost?.id))
    expect(again.meta.reply_token).not.toBe(lost?.meta.reply_token as string)

    // Delivered, acked: a third channel process is handed nothing. The channel
    // acks a moment after it hands the event over, so wait for that ack while it
    // is still alive: closed first, an unacked event rightly goes back to queued.
    expect(await acked(thread, sent.id)).toBe("delivered")
    await c.close()
    channels.length = 0
    expect(await h.claim(w.jess.token, "a-third-channel")).toBeNull()
  }, 20_000)

  test("a channel killed mid-session leaves nothing lost: its successor picks up", async () => {
    const first = await channel()
    const thread = await w.mainThread(w.annToken, "jess")
    const one = await w.send(w.annToken, thread, "one")
    expect((await first.next()).content).toBe("one")
    // Its ack lands a moment after the hand-over: closed before it, "one" would rightly come again.
    expect(await acked(thread, one.id)).toBe("delivered")
    await first.close()
    channels.length = 0

    await w.send(w.annToken, thread, "two")
    const second = await channel()
    expect((await second.next()).content).toBe("two")
  }, 20_000)

  test("ask, the answer as an event, ask_resolve, ask_withdraw and thread_read", async () => {
    const c = await channel()
    const asked = await c.tool("ask", {
      question: "Send Curtis the NDA reply?",
      why: "He is waiting on it",
      options: [
        { id: "send", label: "Send as is" },
        { id: "hold", label: "Hold" },
      ],
      dedupe_key: "curtis-nda",
    })
    expect(asked.isError).toBe(false)
    expect(asked.json).toMatchObject({
      state: "created",
      to: { person_id: w.ann.id, name: "Ann" },
    })

    const inbox = await h.call(w.annToken, "GET", "/v1/asks")
    expect(inbox.json.asks).toHaveLength(1)
    expect(inbox.json.asks[0]).toMatchObject({
      id: asked.json.ask_id,
      bot: "jess",
      state: "open",
    })
    await h.call(w.annToken, "POST", `/v1/asks/${asked.json.ask_id}/answer`, {
      choice: "send",
    })

    const outcome = await c.next()
    expect(outcome.meta).toMatchObject({
      event: "ask_answered",
      ask_id: asked.json.ask_id,
      dedupe_key: "curtis-nda",
      choice: "send",
      choice_label: "Send as is",
      person_id: w.ann.id,
      is_owner: "true",
    })
    expect(outcome.meta.reply_token).toBeUndefined()

    const resolved = await c.tool("ask_resolve", {
      ask_id: asked.json.ask_id,
      note: "Sent.",
    })
    expect(resolved.json.ask.resolution).toBe("Sent.")

    const second = await c.tool("ask", {
      question: "Also cc Saul?",
      dedupe_key: "cc-saul",
    })
    const withdrawn = await c.tool("ask_withdraw", { dedupe_key: "cc-saul" })
    expect(withdrawn.json.withdrawn).toBe(1)
    expect((await h.call(w.annToken, "GET", "/v1/asks")).json.asks).toHaveLength(0)
    expect(second.isError).toBe(false)

    // A person who is not the owner cannot be asked unprompted, through the tool either.
    const refused = await c.tool("ask", { to: w.bob.id, question: "Approve?" })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain("reply_token_required")

    const thread = await w.mainThread(w.annToken, "jess")
    await w.send(w.annToken, thread, "what did I say before?")
    const message = await c.next()
    const read = await c.tool("thread_read", {
      thread_id: thread,
      reply_token: message.meta.reply_token,
    })
    // The resolution note is in the thread, as the bot's message about that ask.
    expect(read.json.messages.map((m: any) => [m.text, m.ask_id])).toEqual([
      ["Sent.", asked.json.ask_id],
      ["what did I say before?", undefined],
    ])

    // Arguments that do not fit a tool's schema never reach the server.
    const bad = await c.tool("reply", { thread_id: thread, text: "no key" })
    expect(bad.isError).toBe(true)
    // The refusal names what to fix.
    const badOption = await c.tool("ask", {
      question: "Which?",
      options: [{ id: "post it", label: "Post it" }],
    })
    expect(badOption.isError).toBe(true)
    expect(badOption.text).toContain("options")
    const unknown = await c.tool("end_the_world", {})
    expect(unknown.isError).toBe(true)
  })

  test("what waited for the bot is held until its session has settled, then delivered", async () => {
    // A server that waits a second after the tools are listed, as a real one waits three.
    await h.close()
    h = harness({ settleMs: 1000 })
    w = world(h)
    const thread = await w.mainThread(w.annToken, "jess")
    const sent = await w.send(w.annToken, thread, "sent while you were away")
    const state = async () =>
      (await h.call(w.annToken, "GET", `/v1/threads/${thread}/messages`)).json.messages.find(
        (m: any) => m.id === sent.id,
      ).state

    // Connected, but Claude Code has not listed the tools yet: nothing is taken.
    const c = await channel(w.jess.token, { list: false })
    await Bun.sleep(500)
    expect(await state()).toBe("queued")
    // Listed: still held for the settle time, then handed over.
    await c.client.listTools()
    await Bun.sleep(400)
    expect(await state()).toBe("queued")
    const e = await c.next(4000)
    expect(e.content).toBe("sent while you were away")
    await until(async () => (await state()) === "delivered")
  })

  test("a relay with a wrong token gets nowhere and says why on stderr, without the token", async () => {
    const thread = await w.mainThread(w.annToken, "jess")
    const sent = await w.send(w.annToken, thread, "hello")
    const relay = Bun.spawn([relayBinary()], {
      cwd: botDir,
      env: {
        PATH: process.env.PATH ?? "",
        LASSO_CHAT_URL: h.url,
        LASSO_CHAT_TOKEN: "pb_not-a-real-token",
      },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    })
    relay.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } })}\n`,
    )
    await relay.stdin.flush()
    const reader = relay.stdout.getReader()
    const first = JSON.parse(new TextDecoder().decode((await reader.read()).value))
    // The handshake fails at once, with an error and not a hang.
    expect(first).toMatchObject({ jsonrpc: "2.0", id: 1, error: { code: -32000 } })
    await relay.stdin.end()
    expect(await relay.exited).toBe(0)
    const stderr = await new Response(relay.stderr).text()
    expect(stderr).toContain("refused this bot's token")
    expect(stderr).not.toContain("pb_not-a-real-token")
    const history = await h.call(w.annToken, "GET", `/v1/threads/${thread}/messages`)
    expect(history.json.messages.find((m: any) => m.id === sent.id).state).toBe("queued")
  })

  test("a job arrives as event=job, the bot manages its own jobs, and its report reaches the owner", async () => {
    const c = await channel()
    const made = await c.tool("job_create", {
      name: "morning-brief",
      message: "Write the morning brief.",
      cron: "30 8 * * *",
    })
    // No zone, no job: the tool says what is missing.
    expect(made.isError).toBe(true)
    expect(made.text).toContain("time_zone")
    expect(made.text).toContain("IANA")
    const ok = await c.tool("job_create", {
      name: "morning-brief",
      message: "Write the morning brief.",
      cron: "30 8 * * *",
      time_zone: "America/Los_Angeles",
    })
    expect(ok.json.job.created_by).toBe("bot")
    expect((await c.tool("job_list", {})).json.jobs).toHaveLength(1)

    // Its owner runs it now.
    const s = await openStream(h.url, w.annToken)
    await s.next()
    const run = await h.call(w.annToken, "POST", `/v1/jobs/${ok.json.job.id}/run`)
    expect(run.status).toBe(202)
    const e = await c.next()
    expect(e.content).toBe("Write the morning brief.")
    expect(e.meta).toMatchObject({
      event: "job",
      job: "morning-brief",
      trigger: "manual",
      count: "1",
    })
    const sent = await c.tool("reply", {
      thread_id: e.meta.thread_id,
      reply_token: e.meta.reply_token,
      text: "Three things today.",
    })
    expect(sent.isError).toBe(false)
    const said = await s.until((x) => x.event === "message")
    expect(said.data).toMatchObject({
      role: "bot",
      text: "Three things today.",
      job_id: ok.json.job.id,
    })
    s.close()

    expect((await c.tool("job_delete", { job: "morning-brief" })).isError).toBe(false)
    expect((await h.call(w.annToken, "GET", "/v1/bots/jess/jobs")).json.jobs).toEqual([])
  })

  test("files: a person's land in .lasso-chat/inbox/<message>/, and the bot attaches from .lasso-chat/outbox/ only", async () => {
    const c = await channel()
    const thread = await w.mainThread(w.annToken, "jess")
    const upload = async (bytes: Uint8Array, name: string) => {
      const res = await fetch(`${h.url}/v1/attachments`, {
        method: "POST",
        headers: { Authorization: `Bearer ${w.annToken}`, "X-Filename": encodeURIComponent(name) },
        body: bytes as Uint8Array<ArrayBuffer>,
      })
      return ((await res.json()) as any).attachment.id as string
    }
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
    const a = await upload(png, "../../../escape.png")
    const b = await upload(new TextEncoder().encode("a,b\n1,2\n"), "numbers.csv")
    const sent = await h.call(w.annToken, "POST", `/v1/threads/${thread}/messages`, {
      text: "Chart and data attached",
      attachments: [a, b],
    })
    const messageId = sent.json.message.id

    const e = await c.next()
    expect(e.content).toBe("Chart and data attached")
    expect(e.meta).toMatchObject({
      attachments: "2",
      attachment_1: `.lasso-chat/inbox/${messageId}/escape.png`,
      attachment_1_type: "image/png",
      attachment_2: `.lasso-chat/inbox/${messageId}/numbers.csv`,
      attachment_2_type: "text/plain",
    })
    // They are where the event says, inside the bot's folder, byte for byte.
    expect(new Uint8Array(readFileSync(join(botDir, e.meta.attachment_1 as string)))).toEqual(png)
    expect(readFileSync(join(botDir, e.meta.attachment_2 as string), "utf8")).toBe("a,b\n1,2\n")

    // Sending one back: from the outbox, by name.
    mkdirSync(join(botDir, ".lasso-chat", "outbox"), { recursive: true })
    writeFileSync(join(botDir, ".lasso-chat", "outbox", "report.pdf"), "%PDF-1.7 report")
    writeFileSync(join(botDir, "secret.env"), "TOKEN=hunter2")
    symlinkSync(join(botDir, "secret.env"), join(botDir, ".lasso-chat", "outbox", "link.txt"))
    const key = { thread_id: thread, reply_token: e.meta.reply_token }
    for (const path of [
      "../../secret.env",
      join(botDir, "secret.env"),
      "/etc/passwd",
      "link.txt", // a link out of the outbox
      "missing.pdf",
    ]) {
      const refused = await c.tool("reply", { ...key, text: "here", attachments: [path] })
      expect(refused.isError).toBe(true)
      expect(refused.text).toContain("Nothing was sent")
      expect(refused.text).not.toContain("hunter2")
    }
    // Nothing of a refused reply reached the person, and the key is still good.
    const before = await h.call(w.annToken, "GET", `/v1/threads/${thread}/messages`)
    expect(before.json.messages).toHaveLength(1)

    const ok = await c.tool("reply", { ...key, text: "Here it is.", attachments: ["report.pdf"] })
    expect(ok.isError).toBe(false)
    const [file] = ok.json.message.attachments
    expect(file).toMatchObject({ name: "report.pdf", type: "application/pdf", kind: "file" })
    const got = await fetch(`${h.url}/v1/attachments/${file.id}`, {
      headers: { Authorization: `Bearer ${w.annToken}` },
    })
    expect(await got.text()).toBe("%PDF-1.7 report")
  })
})

describe("the permission relay, end to end", () => {
  const permission = {
    request_id: "abcde",
    tool_name: "Bash",
    description: "Run a shell command",
    input_preview: '{"command":"ls"}',
  }
  const openAsks = async (token: string) => (await h.call(token, "GET", "/v1/asks")).json.asks

  test("off: the capability is not declared and a request goes nowhere", async () => {
    const c = await channel()
    expect(
      c.client.getServerCapabilities()?.experimental?.["claude/channel/permission"],
    ).toBeUndefined()
    await c.askPermission(permission)
    await Bun.sleep(300)
    expect(await openAsks(w.annToken)).toEqual([])
  })

  test("on: the owner allows from their inbox and Claude Code is sent the verdict", async () => {
    h.store.setPermissionRelay("jess", true)
    const c = await channel()
    expect(c.client.getServerCapabilities()?.experimental).toEqual({
      "claude/channel": {},
      "claude/channel/permission": {},
    })

    await c.askPermission(permission)
    await until(async () => (await openAsks(w.annToken)).length === 1)
    const [ask] = await openAsks(w.annToken)
    expect(ask).toMatchObject({ category: "permission", question: "Allow Bash?" })
    // Bob can write to jess; he cannot see or answer what its owner is asked.
    expect(await openAsks(w.bobToken)).toEqual([])
    const bob = await h.call(w.bobToken, "POST", `/v1/asks/${ask.id}/answer`, { choice: "allow" })
    expect(bob.status).toBe(404)
    await Bun.sleep(200)
    expect(c.verdicts).toEqual([])

    await h.call(w.annToken, "POST", `/v1/asks/${ask.id}/answer`, { choice: "allow" })
    await until(() => c.verdicts.length === 1)
    expect(c.verdicts).toEqual([{ request_id: "abcde", behavior: "allow" }])

    // A request that is not Claude Code's shape is dropped on the floor.
    await c.askPermission({ ...permission, request_id: "ABCDE" })
    await c.askPermission({ ...permission, request_id: "lllll" })
    await c.askPermission({ request_id: "fghij" })
    await Bun.sleep(300)
    expect(await openAsks(w.annToken)).toEqual([])

    // A denial travels the same way, and the bot was shown none of it.
    await c.askPermission({ ...permission, request_id: "fghij" })
    await until(async () => (await openAsks(w.annToken)).length === 1)
    const [second] = await openAsks(w.annToken)
    await h.call(w.annToken, "POST", `/v1/asks/${second.id}/answer`, { choice: "deny" })
    await until(() => c.verdicts.length === 2)
    expect(c.verdicts[1]).toEqual({ request_id: "fghij", behavior: "deny" })
    await expect(c.next(400)).rejects.toThrow("no channel event")
  })
})
