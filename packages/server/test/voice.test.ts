import { afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Fleet, Terminal } from "@throne/protocol"
import { action, actionTools, type ThroneAction } from "../src/actions.ts"
import { findAgent, plainScreen } from "../src/agents-find.ts"
import { handleRpc } from "./mcp-client.ts"
import { replyFooter, ReplyInbox } from "../src/replies.ts"
import { memoryStore } from "../src/store.ts"
import { voiceActions } from "../src/voice.ts"
import { Schema } from "effect"

const opened: Array<Db> = []
const fresh = async (): Promise<Db> => {
  const db = await memoryStore()
  opened.push(db)
  return db
}
afterEach(async () => {
  await Promise.all(opened.splice(0).map((db) => db.close()))
})

const terminal = (address: string, more: Partial<Terminal> = {}): Terminal => ({
  address,
  name: null,
  title: "",
  cwd: "/p/x",
  program: "claude",
  live: true,
  status: null,
  statusMs: null,
  turn: 1,
  labels: { "throne.kind": "agent" },
  cols: 80,
  rows: 24,
  createdMs: 0,
  ...more,
})

// ---- finding an agent ------------------------------------------------------------

test("an agent is found by address, name, title or a few of its words; ambiguity is refused", () => {
  const all = [
    terminal("t1", { title: "Fix the login page" }),
    terminal("t2", { title: "Hello world", name: "hello" }),
    terminal("t3", { title: "hello again", live: false }),
    terminal("macmini/t2", { title: "Say hello on the mini" }),
    terminal("t9", { title: "a shell", program: "bash", labels: {} }),
  ]
  expect(findAgent(all, "t1").address).toBe("t1")
  expect(findAgent(all, "t2", "macmini").address).toBe("macmini/t2")
  expect(findAgent(all, "the login agent").address).toBe("t1")
  expect(findAgent(all, "HELLO").address).toBe("t2")
  expect(findAgent(all, "say hello").address).toBe("macmini/t2")
  // A machine by this one's names is this machine.
  expect(findAgent(all, "t1", "local").address).toBe("t1")
  expect(() => findAgent(all, "nothing at all")).toThrow("no agent matches")
  expect(() => findAgent(all, "")).toThrow("say which agent")
  // Live ones win, then agents over shells; past that, which one is asked.
  const twins = [terminal("t5", { title: "deploy api" }), terminal("t6", { title: "deploy web" })]
  expect(() => findAgent(twins, "deploy")).toThrow(/t5 .*t6/)
})

test("a screen reads without its blank lines and the rules a TUI draws", () => {
  expect(plainScreen("\n\n● Hello.\n\n\n────────────\n❯ \n───────\n  ⏵⏵ bypass\n\n")).toBe(
    "● Hello.\n\n❯\n\n  ⏵⏵ bypass",
  )
})

// ---- the reply inbox ---------------------------------------------------------------

/** herdr-core's machine.exec, here: every machine is this one, its home a temp folder. */
const localExec =
  (home: string) => async (_machine: string | null, argv: ReadonlyArray<string>) => {
    const child = Bun.spawn([...argv], { env: { ...process.env, HOME: home }, stdout: "pipe" })
    const stdout = await new Response(child.stdout).text()
    return { code: await child.exited, stdout }
  }

test("a reply appended to its file is read once, a stretch at a time, and the tool answers too", async () => {
  const home = mkdtempSync(join(tmpdir(), "throne-replies-"))
  const inbox = new ReplyInbox(await fresh(), localExec(home))
  const { id, token } = await inbox.open({
    machine: "macmini",
    terminal: "macmini/t2",
    title: "hello",
  })
  expect(replyFooter(token)).toContain(`~/.throne-replies/${token}`)
  expect(await inbox.wait({ messageId: id, seconds: 0 })).toEqual([])
  mkdirSync(join(home, ".throne-replies"))
  writeFileSync(join(home, ".throne-replies", token), "four\n")
  const first = await inbox.wait({ messageId: id, seconds: 0 })
  expect(first.map((one) => one.text)).toEqual(["four"])
  expect(first[0]?.to).toBe("hello (macmini/t2)")
  // Read once; what is appended after is the next reply.
  expect(await inbox.wait({ messageId: id, seconds: 0 })).toEqual([])
  writeFileSync(join(home, ".throne-replies", token), "four\nfive, line one\nline two\n")
  expect((await inbox.wait({ messageId: id, seconds: 0 })).map((one) => one.text)).toEqual([
    "five, line one\nline two",
  ])
  expect(await inbox.answer(token, "six")).toEqual({ message_id: id })
  await expect(inbox.answer("not-a-token-at-all-really", "x")).rejects.toThrow("no message")
  expect((await inbox.wait({ seconds: 0 })).map((one) => one.via)).toEqual(["tool"])
  expect((await inbox.wait({ messageId: id, includeRead: true, seconds: 0 })).length).toBe(3)
  expect(readFileSync(join(home, ".throne-replies", token), "utf8")).toContain("five")
})

test("get_replies waits for an answer that comes", async () => {
  const home = mkdtempSync(join(tmpdir(), "throne-replies-"))
  const inbox = new ReplyInbox(await fresh(), localExec(home))
  const { id, token } = await inbox.open({ machine: null, terminal: "t1", title: "" })
  setTimeout(() => void inbox.answer(token, "done"), 300)
  const started = Date.now()
  const got = await inbox.wait({ messageId: id, seconds: 10 })
  expect(got.map((one) => one.text)).toEqual(["done"])
  expect(Date.now() - started).toBeLessThan(5000)
})

// ---- the voice tools ----------------------------------------------------------------

async function voiceWorld(holdRead?: Promise<void>) {
  const terminals: Array<Terminal> = [
    terminal("t1", { title: "Hello agent" }),
    terminal("macmini/t2", { title: "On the mini" }),
  ]
  const fleet = (): Fleet => ({ core: "test", connected: true, terminals })
  const pushed: Array<{ kind: string; title: string; body: string }> = []
  const chatCalls: Array<string> = []
  const asks = [
    {
      id: "ask_1",
      bot: "jessica",
      question: "Pay it?",
      options: [
        { id: "pay", label: "Pay now" },
        { id: "hold", label: "Hold" },
      ],
      allow_other: true,
      state: "open",
    },
  ]
  const chat = async (request: Request, rest: string) => {
    const body = request.method === "GET" ? "" : await request.text()
    const url = new URL(request.url)
    chatCalls.push(`${request.method} ${rest}${url.search} ${body}`)
    const after = url.searchParams.get("after")
    if (rest === "/bots/jessica/messages" && after !== null) {
      if (holdRead) await holdRead
      const reply = { role: "bot", in_reply_to: "m1", done: true }
      return Response.json({
        messages:
          after === "1"
            ? [
                { ...reply, cursor: "2", text: "wrong", in_reply_to: "other" },
                { ...reply, cursor: "3", text: "working", done: false },
              ]
            : [{ ...reply, cursor: "4", text: "finished" }],
      })
    }
    if (rest.startsWith("/bots/jessica/messages") && request.method === "GET") {
      return Response.json({
        bot: "jessica",
        messages: [
          { role: "person", text: "hi", created_at: "x", done: true },
          { role: "bot", text: "hello", created_at: "y", done: true },
          { role: "bot", text: "booked", created_at: "z", done: true, moved_from: "Travel" },
        ],
        older_cursor: null,
      })
    }
    if (rest === "/asks") return Response.json({ asks })
    return Response.json({ ok: true, message: { id: "m1", cursor: "1" } })
  }
  const settingsCalls: Array<string> = []
  const other: Array<ThroneAction> = [
    action({
      name: "get_naming",
      description: "x",
      method: "GET",
      path: "naming",
      run: () => ({ agents: true }),
    }),
    action({
      name: "update_naming",
      description: "x",
      method: "PATCH",
      path: "naming",
      input: Schema.Struct({ agents: Schema.Boolean }),
      run: ({ agents }) => void settingsCalls.push(`agents=${agents}`),
    }),
    action({
      name: "list_projects",
      description: "x",
      method: "GET",
      path: "projects",
      run: () => ({ projects: [{ name: "exa/throne", path: "/p/throne" }] }),
    }),
  ]
  const home = mkdtempSync(join(tmpdir(), "throne-voice-"))
  const replies = new ReplyInbox(await fresh(), localExec(home))
  const voice = voiceActions({
    fleet,
    call: async <T>(method: string) =>
      (method === "machine.list"
        ? { machines: [{ name: "macmini", host: "mini", state: "connected" }] }
        : {}) as T,
    replies,
    push: async (kind, notice) => {
      pushed.push({ kind, title: notice.title, body: notice.body })
      return 1
    },
    chat,
    actions: () => [...other, ...voice],
    hostname: "devbox",
  })
  const tools = actionTools([...other, ...voice])
  const tool = async (name: string, args: Record<string, unknown> = {}) => {
    const answer = (await handleRpc(
      { id: 1, method: "tools/call", params: { name, arguments: args } },
      tools,
    )) as { result: { content: Array<{ text: string }>; isError?: boolean } }
    const text = answer.result.content[0]?.text ?? ""
    return { text, error: answer.result.isError === true, json: () => JSON.parse(text) }
  }
  return { tool, pushed, chatCalls, settingsCalls, replies }
}

test("whoami maps a terminal, on its machine by name or hostname, to its agent", async () => {
  const { tool } = await voiceWorld()
  expect((await tool("whoami", { terminal: "t1" })).json()).toMatchObject({
    found: true,
    agent: { address: "t1", title: "Hello agent" },
  })
  expect((await tool("whoami", { pane_id: "t2", host: "mini" })).json().agent.address).toBe(
    "macmini/t2",
  )
  expect((await tool("whoami", { terminal: "t2" })).json()).toMatchObject({ found: false })
  expect((await tool("whoami", { terminal: "rm -rf" })).error).toBe(true)
})

test("list_hosts names this machine and the others; list_repos is list_projects", async () => {
  const { tool } = await voiceWorld()
  expect((await tool("list_hosts")).json().hosts.map((one: { host: string }) => one.host)).toEqual([
    "devbox",
    "macmini",
  ])
  expect((await tool("list_repos")).json().repos).toEqual([
    { name: "exa/throne", path: "/p/throne" },
  ])
  expect((await tool("list_repos", { host: "macmini" })).json().repos).toEqual([])
})

test("notify pushes to the devices that take agents' notifications, titled by its agent", async () => {
  const { tool, pushed } = await voiceWorld()
  expect((await tool("notify", { message: "Merge it?", pane_id: "t1" })).json()).toEqual({
    sent: true,
    devices: 1,
  })
  expect(pushed).toEqual([{ kind: "agent_notify", title: "Hello agent", body: "Merge it?" }])
  expect((await tool("notify", { message: " " })).error).toBe(true)
})

test("a bot's chat: send_bot writes in its conversation, read_bot_chat shows it and what it asks, answer_bot answers by label", async () => {
  const { tool, chatCalls } = await voiceWorld()
  expect((await tool("send_bot", { name: "Jessica", text: "hi" })).json()).toMatchObject({
    sent: true,
    bot: "jessica",
  })
  expect(chatCalls.at(-1)).toBe('POST /bots/jessica/messages {"text":"hi"}')
  const read = (await tool("read_bot_chat", { name: "jessica" })).json()
  expect(read.messages.map((one: { from: string }) => one.from)).toEqual([
    "person",
    "jessica",
    "jessica",
  ])
  expect(read.messages[2].moved_from).toBe("Travel")
  expect(read.pending).toEqual([
    { id: "ask_1", question: "Pay it?", options: ["Pay now", "Hold"], answer_in_words: true },
  ])
  await tool("answer_bot", { name: "jessica", id: "ask_1", value: "hold" })
  expect(chatCalls.at(-1)).toBe('POST /asks/ask_1/answer {"choice":"hold"}')
  await tool("answer_bot", { name: "jessica", id: "ask_1", value: "only half of it" })
  expect(chatCalls.at(-1)).toBe('POST /asks/ask_1/answer {"other":"only half of it"}')
  await tool("answer_bot", { name: "jessica", id: "ask_1", cancelled: true })
  expect(chatCalls.at(-1)).toBe("POST /asks/ask_1/drop ")
  expect((await tool("answer_bot", { name: "jessica", id: "ask_9", value: "x" })).error).toBe(true)
})

test("settings are read and changed a section at a time, through the section's own action", async () => {
  const { tool, settingsCalls } = await voiceWorld()
  expect((await tool("get_settings", { section: "naming" })).json()).toEqual({
    naming: { agents: true },
  })
  expect((await tool("get_settings")).json().naming).toEqual({ agents: true })
  await tool("update_settings", { section: "naming", change: { agents: false } })
  expect(settingsCalls).toEqual(["agents=false"])
  expect((await tool("update_settings", { section: "providers", change: {} })).error).toBe(true)
  expect((await tool("update_settings", { section: "naming", change: { agents: 3 } })).error).toBe(
    true,
  )
})

test("send_bot waits for a matching final reply or returns a resumable cursor", async () => {
  const { tool, chatCalls } = await voiceWorld()
  const name = "jessica"
  const pending = (await tool("send_bot", { name, text: "hi", wait_seconds: 0.05 })).json()
  expect(pending).toMatchObject({
    reply_status: "pending",
    updates: [{ text: "working" }],
    wait_for: { id: "m1", cursor: "3" },
  })
  const result = await tool("read_bot_chat", { name, wait_for: pending.wait_for, wait_seconds: 1 })
  expect(result.json()).toMatchObject({
    reply_status: "answered",
    reply: { text: "finished" },
    updates: [],
  })
  expect(chatCalls.filter((c) => c.startsWith("POST"))).toHaveLength(1)
  const direct = await tool("send_bot", { name, text: "hi", wait_seconds: 2, client_id: "retry" })
  expect(direct.json()).toMatchObject({
    reply_status: "answered",
    reply: { text: "finished" },
    updates: [{ text: "working" }],
  })
  expect(chatCalls).toContain('POST /bots/jessica/messages {"text":"hi","client_id":"retry"}')
})

test("a stalled chat read returns a cursor that a nonblocking read can resume", async () => {
  const gate = Promise.withResolvers<void>()
  const { tool } = await voiceWorld(gate.promise)
  const name = "jessica"
  const sent = await tool("send_bot", { name, text: "hi", wait_seconds: 0.05 })
  gate.resolve()
  expect(sent.json()).toMatchObject({
    reply_status: "pending",
    wait_for: { id: "m1", cursor: "1" },
  })
  const resumed = await tool("read_bot_chat", { name, wait_for: sent.json().wait_for })
  expect(resumed.json()).toMatchObject({
    updates: [{ text: "working" }],
    wait_for: { cursor: "3" },
  })
})

test("get_replies and reply_message are the reply inbox's", async () => {
  const { tool, replies } = await voiceWorld()
  const { id, token } = await replies.open({ machine: null, terminal: "t1", title: "Hello agent" })
  expect((await tool("get_replies", { message_id: id })).json()).toMatchObject({ replies: [] })
  expect((await tool("reply_message", { token, text: "4" })).json()).toEqual({
    ok: true,
    message_id: id,
  })
  expect((await tool("get_replies", { message_id: id })).json().replies[0]).toMatchObject({
    text: "4",
    to: "Hello agent (t1)",
  })
  expect((await tool("get_replies", { message_id: "msg_nope" })).error).toBe(true)
})
