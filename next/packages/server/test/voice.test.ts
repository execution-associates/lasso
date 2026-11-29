import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Fleet, Terminal } from "@lasso/protocol"
import { action, actionTools, type LassoAction } from "../src/actions.ts"
import { findAgent, plainScreen } from "../src/agents-find.ts"
import { BrowserTools, type StdioPeer } from "../src/browser-tools.ts"
import { BrowserStore, BrowserTokens } from "../src/browsers.ts"
import { handleRpc } from "../src/mcp.ts"
import { replyFooter, ReplyInbox } from "../src/replies.ts"
import { openStore } from "../src/store.ts"
import { voiceActions } from "../src/voice.ts"
import { Schema } from "effect"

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
  labels: { "lasso.kind": "agent" },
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
    terminal("minime/t2", { title: "Say hello on the mini" }),
    terminal("t9", { title: "a shell", program: "bash", labels: {} }),
  ]
  expect(findAgent(all, "t1").address).toBe("t1")
  expect(findAgent(all, "t2", "minime").address).toBe("minime/t2")
  expect(findAgent(all, "the login agent").address).toBe("t1")
  expect(findAgent(all, "HELLO").address).toBe("t2")
  expect(findAgent(all, "say hello").address).toBe("minime/t2")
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
  const home = mkdtempSync(join(tmpdir(), "lasso-replies-"))
  const inbox = new ReplyInbox(openStore(":memory:"), localExec(home))
  const { id, token } = inbox.open({ machine: "minime", terminal: "minime/t2", title: "hello" })
  expect(replyFooter(token)).toContain(`~/.lasso-replies/${token}`)
  expect(await inbox.wait({ messageId: id, seconds: 0 })).toEqual([])
  mkdirSync(join(home, ".lasso-replies"))
  writeFileSync(join(home, ".lasso-replies", token), "four\n")
  const first = await inbox.wait({ messageId: id, seconds: 0 })
  expect(first.map((one) => one.text)).toEqual(["four"])
  expect(first[0]?.to).toBe("hello (minime/t2)")
  // Read once; what is appended after is the next reply.
  expect(await inbox.wait({ messageId: id, seconds: 0 })).toEqual([])
  writeFileSync(join(home, ".lasso-replies", token), "four\nfive, line one\nline two\n")
  expect((await inbox.wait({ messageId: id, seconds: 0 })).map((one) => one.text)).toEqual([
    "five, line one\nline two",
  ])
  expect(inbox.answer(token, "six")).toEqual({ message_id: id })
  expect(() => inbox.answer("not-a-token-at-all-really", "x")).toThrow("no message")
  expect((await inbox.wait({ seconds: 0 })).map((one) => one.via)).toEqual(["tool"])
  expect((await inbox.wait({ messageId: id, includeRead: true, seconds: 0 })).length).toBe(3)
  expect(readFileSync(join(home, ".lasso-replies", token), "utf8")).toContain("five")
})

test("get_replies waits for an answer that comes", async () => {
  const home = mkdtempSync(join(tmpdir(), "lasso-replies-"))
  const inbox = new ReplyInbox(openStore(":memory:"), localExec(home))
  const { id, token } = inbox.open({ machine: null, terminal: "t1", title: "" })
  setTimeout(() => inbox.answer(token, "done"), 300)
  const started = Date.now()
  const got = await inbox.wait({ messageId: id, seconds: 10 })
  expect(got.map((one) => one.text)).toEqual(["done"])
  expect(Date.now() - started).toBeLessThan(5000)
})

// ---- the voice tools ----------------------------------------------------------------

function voiceWorld() {
  const terminals: Array<Terminal> = [
    terminal("t1", { title: "Hello agent" }),
    terminal("minime/t2", { title: "On the mini" }),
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
    chatCalls.push(`${request.method} ${rest} ${body}`)
    if (rest === "/threads" && request.method === "GET") {
      return Response.json({ threads: [{ id: "t_j", bot: "jessica", kind: "main" }] })
    }
    if (rest === "/threads" && request.method === "POST") {
      return Response.json({ thread: { id: "t_new", bot: "olivia", kind: "main" } })
    }
    if (rest.startsWith("/threads/t_j/messages") && request.method === "GET") {
      return Response.json({
        messages: [
          { role: "person", text: "hi", created_at: "x", done: true },
          { role: "bot", text: "hello", created_at: "y", done: true },
        ],
        older_cursor: null,
      })
    }
    if (rest.startsWith("/asks?")) return Response.json({ asks })
    return Response.json({ ok: true, message: { id: "m1" } })
  }
  const settingsCalls: Array<string> = []
  const other: Array<LassoAction> = [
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
      run: () => ({ projects: [{ name: "exa/lasso", path: "/p/lasso" }] }),
    }),
  ]
  const home = mkdtempSync(join(tmpdir(), "lasso-voice-"))
  const replies = new ReplyInbox(openStore(":memory:"), localExec(home))
  const voice = voiceActions({
    fleet,
    call: async <T>(method: string) =>
      (method === "machine.list"
        ? { machines: [{ name: "minime", host: "mini", state: "connected" }] }
        : {}) as T,
    replies,
    push: async (kind, notice) => {
      pushed.push({ kind, title: notice.title, body: notice.body })
      return 1
    },
    chat,
    actions: () => [...other, ...voice],
    hostname: "titan",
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
  const { tool } = voiceWorld()
  expect((await tool("whoami", { terminal: "t1" })).json()).toMatchObject({
    found: true,
    agent: { address: "t1", title: "Hello agent" },
  })
  expect((await tool("whoami", { pane_id: "t2", host: "mini" })).json().agent.address).toBe(
    "minime/t2",
  )
  expect((await tool("whoami", { terminal: "t2" })).json()).toMatchObject({ found: false })
  expect((await tool("whoami", { terminal: "rm -rf" })).error).toBe(true)
})

test("list_hosts names this machine and the others; list_repos is list_projects", async () => {
  const { tool } = voiceWorld()
  expect((await tool("list_hosts")).json().hosts.map((one: { host: string }) => one.host)).toEqual([
    "titan",
    "minime",
  ])
  expect((await tool("list_repos")).json().repos).toEqual([{ name: "exa/lasso", path: "/p/lasso" }])
  expect((await tool("list_repos", { host: "minime" })).json().repos).toEqual([])
})

test("notify pushes to the devices that take agents' notifications, titled by its agent", async () => {
  const { tool, pushed } = voiceWorld()
  expect((await tool("notify", { message: "Merge it?", pane_id: "t1" })).json()).toEqual({
    sent: true,
    devices: 1,
  })
  expect(pushed).toEqual([{ kind: "agent_notify", title: "Hello agent", body: "Merge it?" }])
  expect((await tool("notify", { message: " " })).error).toBe(true)
})

test("a bot's chat: send_bot writes in its main thread, read_bot_chat shows it and what it asks, answer_bot answers by label", async () => {
  const { tool, chatCalls } = voiceWorld()
  expect((await tool("send_bot", { name: "Jessica", text: "hi" })).json()).toMatchObject({
    sent: true,
    thread: "t_j",
  })
  expect(chatCalls.at(-1)).toBe('POST /threads/t_j/messages {"text":"hi"}')
  // A bot with no thread yet gets its main one.
  await tool("send_bot", { name: "olivia", text: "yo" })
  expect(chatCalls).toContain('POST /threads {"bot":"olivia"}')
  const read = (await tool("read_bot_chat", { name: "jessica" })).json()
  expect(read.messages.map((one: { from: string }) => one.from)).toEqual(["person", "jessica"])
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
  const { tool, settingsCalls } = voiceWorld()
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

test("get_replies and reply_message are the reply inbox's", async () => {
  const { tool, replies } = voiceWorld()
  const { id, token } = replies.open({ machine: null, terminal: "t1", title: "Hello agent" })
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

// ---- the browser tools ----------------------------------------------------------------

/** chrome-devtools-mcp, faked: it lists two tools and echoes a call with a picture. */
function fakeDevtools(log: Array<string>) {
  return (command: string, args: ReadonlyArray<string>): StdioPeer => {
    log.push(`spawn ${command} ${args.join(" ")}`)
    const lines: Array<(line: string) => void> = []
    return {
      write: (line) => {
        const message = JSON.parse(line) as { id?: number; method: string; params?: any }
        if (message.id === undefined) return
        const result =
          message.method === "tools/list"
            ? {
                tools: [
                  {
                    name: "take_screenshot",
                    description: "Take a screenshot.",
                    inputSchema: { type: "object", properties: { fullPage: { type: "boolean" } } },
                  },
                  { name: "list_pages", description: "List pages." },
                ],
              }
            : message.method === "tools/call"
              ? {
                  content: [
                    { type: "text", text: JSON.stringify(message.params) },
                    { type: "image", data: "aGk=", mimeType: "image/png" },
                  ],
                }
              : {}
        queueMicrotask(() => {
          for (const listener of lines) {
            listener(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }))
          }
        })
      },
      onLine: (listener) => void lines.push(listener),
      onExit: () => {},
      kill: () => log.push("kill"),
    }
  }
}

test("the browser tools are chrome-devtools-mcp's, each with browser, one child per browser used", async () => {
  const db = openStore(":memory:")
  const store = new BrowserStore(db)
  store.create({
    id: "local",
    name: "Local",
    kind: "remote",
    cdpUrl: "http://127.0.0.1:9222",
    proxy: null,
    proxyBypass: null,
    headless: true,
    extraArgs: [],
    idleStopMinutes: 30,
    grants: ["agents"],
    defaultForAgents: true,
  })
  store.create({
    id: "minime",
    name: "Mac mini",
    kind: "remote",
    cdpUrl: "http://127.0.0.1:9333",
    proxy: null,
    proxyBypass: null,
    headless: false,
    extraArgs: [],
    idleStopMinutes: 30,
    grants: [],
    defaultForAgents: false,
  })
  const log: Array<string> = []
  const dir = mkdtempSync(join(tmpdir(), "lasso-btools-"))
  const tools = new BrowserTools({
    store,
    tokens: new BrowserTokens(join(dir, "key")),
    localBase: () => "http://127.0.0.1:8390",
    devtools: () => "/bin/chrome-devtools-mcp",
    spawn: fakeDevtools(log),
  })
  const listed = await tools.asTools()
  expect(listed.map((one) => one.name)).toEqual(["browser_take_screenshot", "browser_list_pages"])
  expect(
    (listed[0]!.inputSchema as { properties: Record<string, unknown> }).properties,
  ).toHaveProperty("browser")
  const answer = (await handleRpc(
    {
      id: 1,
      method: "tools/call",
      params: {
        name: "browser_take_screenshot",
        arguments: { fullPage: true, browser: "mac mini" },
      },
    },
    async () => listed,
  )) as { result: { content: Array<{ type: string; text?: string }> } }
  // The call goes as it came, less browser, and its picture comes back untouched.
  expect(JSON.parse(answer.result.content[0]!.text!)).toEqual({
    name: "take_screenshot",
    arguments: { fullPage: true },
  })
  expect(answer.result.content[1]).toEqual({ type: "image", data: "aGk=", mimeType: "image/png" })
  const spawned = log.filter((line) => line.startsWith("spawn"))
  expect(spawned.length).toBe(2)
  expect(spawned[0]).toContain("/cdp/b/local/admin.")
  expect(spawned[1]).toContain("/cdp/b/minime/admin.")
  await expect(tools.call("list_pages", { browser: "nope" })).rejects.toThrow("no browser")
  tools.stopAll()
  expect(log.filter((line) => line === "kill").length).toBe(2)
})

test("with no browser yet there are no browser tools, and once there is one there are", async () => {
  const store = new BrowserStore(openStore(":memory:"))
  const log: Array<string> = []
  const tools = new BrowserTools({
    store,
    tokens: new BrowserTokens(join(mkdtempSync(join(tmpdir(), "lasso-btools-")), "key")),
    localBase: () => "http://127.0.0.1:8390",
    devtools: () => "/bin/chrome-devtools-mcp",
    spawn: fakeDevtools(log),
  })
  expect(await tools.asTools()).toEqual([])
  expect(tools.reason).toContain("no browser")
  store.create({
    id: "local",
    name: "local",
    kind: "remote",
    cdpUrl: "http://127.0.0.1:9222",
    proxy: null,
    proxyBypass: null,
    headless: true,
    extraArgs: [],
    idleStopMinutes: 30,
    grants: ["agents"],
    defaultForAgents: true,
  })
  expect((await tools.asTools()).length).toBe(2)
  tools.stopAll()
})
