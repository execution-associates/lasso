import { afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import { inboxItems, type Terminal } from "@throne/protocol"
import { AgentAsks, lineOf } from "../src/agent-asks.ts"
import {
  agentAskTools,
  askerOf,
  newAskOf,
  inboxAskTools,
  serveAgentAsks,
  type AgentAskDeps,
} from "../src/agent-asks-http.ts"
import { handleRpc } from "./mcp-client.ts"
import { memoryStore } from "../src/store.ts"

const dbs: Db[] = []
const freshDb = async (): Promise<Db> => {
  const db = await memoryStore()
  dbs.push(db)
  return db
}
afterEach(async () => {
  await Promise.all(dbs.splice(0).map((db) => db.close()))
})

const terminal = (address: string, more: Partial<Terminal> = {}): Terminal => ({
  address,
  name: null,
  title: "Sweep old agents",
  cwd: "/p",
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

const setup = async (now = { ms: 1_000_000 }) => {
  const asks = new AgentAsks(await freshDb(), { now: () => now.ms, undoMs: 60_000 })
  const filed: string[] = []
  const deps: AgentAskDeps = {
    asks,
    terminals: () => [terminal("t7")],
    filed: (id) => filed.push(id),
  }
  const call = async (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const request = new Request(`http://throne.test${path}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const response = (await serveAgentAsks(request, new URL(request.url), deps)) as Response
    const text = await response.text()
    let parsed: unknown = text
    try {
      parsed = JSON.parse(text)
    } catch {}
    return { status: response.status, body: parsed as Record<string, any> }
  }
  const agent = { "x-throne-terminal": "t7", "x-throne-session": "11111111-2222" }
  return { asks, deps, filed, call, agent, now }
}

test("a bot's terminal ask opens its bot page, including asks saved with an agent link", async () => {
  const address = "t1j4"
  const ledger = terminal(address, { labels: { "throne.kind": "bot", "throne.bot": "ledger" } })
  const request = new Request("http://throne.test", { headers: { "x-throne-terminal": address } })
  const asker = askerOf(request, [ledger])!
  expect(asker.page).toBe("/bot/ledger")
  const asks = new AgentAsks(await freshDb(), { terminals: () => [ledger] })
  await asks.create({ ...asker, page: "/agent/t1j4" }, { question: "Continue?" })
  expect((await asks.listOpen())[0]?.agent.page).toBe("/bot/ledger")
})

test("an agent's ask is filed as its terminal, with its title and page, and read back by the agent", async () => {
  const { call, agent, filed } = await setup()
  const made = await call(
    "POST",
    "/api/agent-asks/mine",
    {
      question: "Archive the old exa-website agent?",
      why: "It has no unmerged work.",
      options: [{ id: "yes", label: "Archive it" }, { label: "Keep it" }],
      blocking: true,
    },
    agent,
  )
  expect(made.status).toBe(201)
  expect(made.body.wait_command).toBe(`throne-ask-wait ${made.body.ask_id}`)
  expect(filed).toEqual([made.body.ask_id])
  const listed = await call("GET", "/api/agent-asks")
  const ask = listed.body.asks[0]
  expect(ask.agent).toEqual({
    address: "t7",
    title: "Sweep old agents",
    page: "/agent/t7",
    source: "tool",
  })
  expect(ask.options).toEqual([
    { id: "yes", label: "Archive it" },
    { id: "keep-it", label: "Keep it" },
  ])
  expect(ask.blocking).toBe(true)
  const status = await call("GET", `/api/agent-asks/mine/${ask.id}`, undefined, agent)
  expect(status.body.state).toBe("open")
  // Another terminal does not see it.
  const other = await call("GET", `/api/agent-asks/mine/${ask.id}`, undefined, {
    "x-throne-terminal": "t9",
  })
  expect(other.status).toBe(404)
  // No asker, no ask: the terminal is never a field the model fills.
  const anonymous = await call("POST", "/api/agent-asks/mine", { question: "x", terminal: "t7" })
  expect(anonymous.status).toBe(400)
})

test("own words, a dismissal that reads open until its undo has run out, and the stream of settled asks", async () => {
  const { call, agent, now } = await setup()
  const a = (await call("POST", "/api/agent-asks/mine", { question: "Which name?" }, agent)).body
    .ask_id as string
  const b = (
    await call("POST", "/api/agent-asks/mine", { question: "Delete?", options: ["Yes"] }, agent)
  ).body.ask_id as string
  const c = (
    await call("POST", "/api/agent-asks/mine", { question: "Other?", options: ["Ok"] }, agent)
  ).body.ask_id as string
  await call("POST", `/api/agent-asks/${a}/answer`, { other: "call it  throne-two" })
  await call("POST", `/api/agent-asks/${c}/answer`, { choice: "ok" })
  const dropped = await call("POST", `/api/agent-asks/${b}/drop`)
  expect(dropped.body.ask.state).toBe("dropped")
  expect(dropped.body.ask.reopen_until).toBeDefined()
  expect((await call("GET", `/api/agent-asks/mine/${b}`, undefined, agent)).body.state).toBe("open")
  // Undo, and drop again.
  expect((await call("POST", `/api/agent-asks/${b}/reopen`)).body.ask.state).toBe("open")
  await call("POST", `/api/agent-asks/${b}/drop`)
  const first = await call("GET", "/api/agent-asks/wait?terminal=t7&timeout=0")
  expect(first.body).toBe(`${a} answered - call it throne-two\n${c} answered ok Ok\n# cursor 2\n`)
  now.ms += 61_000
  const later = await call("GET", "/api/agent-asks/wait?terminal=t7&after=2&timeout=0")
  expect(later.body).toBe(`${b} dismissed\n# cursor 3\n`)
  expect((await call("GET", `/api/agent-asks/mine/${b}`, undefined, agent)).body.state).toBe(
    "dismissed",
  )
  // `after=now` skips what is already settled.
  const fresh = await call("GET", "/api/agent-asks/wait?terminal=t7&after=now&timeout=0")
  expect(fresh.body).toBe("# cursor 3\n")
  const mine = await call("GET", "/api/agent-asks/mine?state=answered", undefined, agent)
  expect(mine.body.asks.map((one: { ask_id: string }) => one.ask_id).sort()).toEqual([a, c].sort())
})

test("dedupe_key returns the open ask; withdraw takes it back; an expired ask is settled", async () => {
  const { call, agent, now } = await setup()
  const one = await call("POST", "/api/agent-asks/mine", { question: "Q", dedupe_key: "k" }, agent)
  const two = await call(
    "POST",
    "/api/agent-asks/mine",
    { question: "Q again", dedupe_key: "k" },
    agent,
  )
  expect(two.status).toBe(200)
  expect(two.body.ask_id).toBe(one.body.ask_id)
  const withdrawn = await call(
    "POST",
    `/api/agent-asks/mine/${one.body.ask_id}/withdraw`,
    undefined,
    agent,
  )
  expect(withdrawn.body.state).toBe("withdrawn")
  expect(
    (await call("POST", `/api/agent-asks/${one.body.ask_id}/answer`, { other: "late" })).status,
  ).toBe(409)
  const timed = await call(
    "POST",
    "/api/agent-asks/mine",
    { question: "Soon?", expires_in_minutes: 1 },
    agent,
  )
  now.ms += 61_000
  expect((await call("GET", `/api/agent-asks/${timed.body.ask_id}/wait?timeout=0`)).body).toBe(
    `${timed.body.ask_id} expired\n`,
  )
})

test("a hook's ask stands for its terminal's dialog: one Inbox item, withdrawn when answered in the terminal", async () => {
  const { call, agent, asks } = await setup()
  const blocked = terminal("t7", {
    status: { state: "blocked", kind: "question", msg: "Pick one" } as Terminal["status"],
    statusMs: 1,
  })
  expect(inboxItems({ terminals: [blocked], asks: [] }).map((one) => one.kind)).toEqual(["agent"])
  await call(
    "POST",
    "/api/agent-asks/mine",
    { question: "Pick one", options: ["A", "B"], source: "hook" },
    agent,
  )
  expect(
    inboxItems({ terminals: [blocked], asks: await asks.openForInbox() }).map((one) => one.kind),
  ).toEqual(["ask"])
  const gone = await call("POST", "/api/agent-asks/mine/hooked/withdraw", {}, agent)
  expect(gone.body.withdrawn).toBe(1)
  expect(
    inboxItems({ terminals: [blocked], asks: await asks.openForInbox() }).map((one) => one.kind),
  ).toEqual(["agent"])
  // A session outside herdr-core is named by its session id; its title is what the mod says.
  const outside = askerOf(
    new Request("http://x", {
      headers: { "x-throne-session": "abcdef12-3456", "x-throne-title": "scratch" },
    }),
    [],
  )
  expect(outside).toEqual({
    address: "session:abcdef12-3456",
    title: "scratch",
    session: "abcdef12-3456",
  })
  // A terminal-only ask (a permission prompt elsewhere) is shown, never answered from throne.
  const shown = await call(
    "POST",
    "/api/agent-asks/mine",
    { question: "Bash: rm -rf build", source: "hook", terminal_only: true, allow_other: false },
    { "x-throne-session": "abcdef12-3456" },
  )
  expect(
    (await call("POST", `/api/agent-asks/${shown.body.ask_id}/answer`, { other: "x" })).status,
  ).toBe(409)
})

test("ask_user and get_ask on /mcp ask as the MCP caller", async () => {
  const { deps } = await setup()
  const tools = agentAskTools(deps, () => ({ address: "", title: "claude.ai" }))
  const asked = (await handleRpc(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "ask_user",
        arguments: { question: "Ship it?", options: [{ id: "y", label: "Yes" }], quiet: true },
      },
    },
    tools,
  )) as { result: { content: Array<{ text: string }> } }
  const id = JSON.parse(asked.result.content[0]!.text).ask_id as string
  expect((await deps.asks.get(id)).agent.title).toBe("claude.ai")
  expect(await deps.asks.quiet(id)).toBe(true)
  await deps.asks.answer(id, { choice: "y" })
  const got = (await handleRpc(
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "get_ask", arguments: { ask_id: id } },
    },
    tools,
  )) as { result: { content: Array<{ text: string }> } }
  expect(JSON.parse(got.result.content[0]!.text)).toMatchObject({
    state: "answered",
    choice: "y",
    text: "Yes",
  })
  expect(lineOf(await deps.asks.statusOf({ address: "", title: "" }, id))).toBe(
    `${id} answered y Yes`,
  )
})

test("the mod's hooks ask on /mcp as the session they name, and a dialog's ask is a hook's", async () => {
  const { deps } = await setup()
  const tools = agentAskTools(deps, () => ({ address: "", title: "claude.ai" }))
  let rpc = 0
  const run = async (name: string, args: Record<string, unknown>) => {
    const got = (await handleRpc(
      { jsonrpc: "2.0", id: ++rpc, method: "tools/call", params: { name, arguments: args } },
      tools,
    )) as { result: { content: Array<{ text: string }>; isError?: boolean } }
    return got.result
  }
  const session = {
    id: "0b1c2d3e-aaaa-bbbb-cccc-000000000001",
    title: "Claude Code in site on box",
  }
  const asked = await run("ask_user", {
    question: "Which one?",
    options: [{ id: "o1", label: "A" }],
    session,
    dialog: "question",
  })
  const id = JSON.parse(asked.content[0]!.text).ask_id as string
  expect((await deps.asks.get(id)).agent).toMatchObject({
    address: `session:${session.id}`,
    title: session.title,
    source: "hook",
  })
  // Another session does not read it; the connector's own caller, the person's, reads any.
  expect(JSON.parse((await run("get_ask", { ask_id: id })).content[0]!.text).state).toBe("open")
  const other = { id: "0b1c2d3e-aaaa-bbbb-cccc-000000000002" }
  expect((await run("get_ask", { ask_id: id, session: other })).isError).toBe(true)
  expect(
    JSON.parse((await run("get_ask", { ask_id: id, session })).content[0]!.text),
  ).toMatchObject({ state: "open" })
  // A permission prompt: no options, shown only.
  const prompt = await run("ask_user", {
    question: "Allow Bash: ls?",
    options: [],
    allow_other: false,
    session,
    dialog: "permission",
  })
  const promptId = JSON.parse(prompt.content[0]!.text).ask_id as string
  expect((await deps.asks.get(promptId)).agent).toMatchObject({
    source: "hook",
    terminal_only: true,
  })
  expect(
    JSON.parse((await run("withdraw_ask", { ask_id: promptId, session })).content[0]!.text),
  ).toMatchObject({ state: "withdrawn" })
  expect((await run("ask_user", { question: "x?", session: { id: "no" } })).isError).toBe(true)
  expect((await run("ask_user", { question: "x?", dialog: "other" })).isError).toBe(true)
})

test("an ask on /mcp naming a session is the terminal's that runs it, wherever that is; one running nowhere stays the session's", async () => {
  const { deps } = await setup()
  const session = "0b1c2d3e-aaaa-bbbb-cccc-000000000001"
  const tools = agentAskTools(
    {
      ...deps,
      terminals: () => [terminal("t1"), terminal("gone/t2"), terminal("mini/t3", { title: "Far" })],
      // One machine never answers: the ask is not held up by it.
      session: (address) =>
        address === "gone/t2"
          ? Promise.reject(new Error("unreachable"))
          : Promise.resolve(address === "mini/t3" ? session : "another"),
      pushes: () => true,
    },
    () => ({ address: "", title: "claude.ai" }),
  )
  const file = async (id: string) => {
    const got = (await handleRpc(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "ask_user", arguments: { question: "Build it?", session: { id } } },
      },
      tools,
    )) as { result: { content: Array<{ text: string }> } }
    const out = JSON.parse(got.result.content[0]!.text)
    return { delivery: out.delivery, agent: (await deps.asks.get(out.ask_id)).agent }
  }
  expect(await file(session)).toMatchObject({
    delivery: "push",
    agent: { address: "mini/t3", title: "Far" },
  })
  expect(await file("0b1c2d3e-aaaa-bbbb-cccc-000000000009")).toMatchObject({
    delivery: "pull",
    agent: { address: "session:0b1c2d3e-aaaa-bbbb-cccc-000000000009" },
  })
})

test("closed asks for Done: settled ones newest first, with when, within the days asked for", async () => {
  const { call, agent, now } = await setup()
  const file = async (question: string) =>
    (await call("POST", "/api/agent-asks/mine", { question, options: ["Yes", "No"] }, agent)).body
      .ask_id as string
  const old = await file("Old one?")
  await call("POST", `/api/agent-asks/${old}/answer`, { choice: "yes" })
  now.ms += 8 * 86_400_000
  const answered = await file("Merge?")
  now.ms += 1000
  await call("POST", `/api/agent-asks/${answered}/answer`, { choice: "no" })
  const withdrawn = await file("Rebase?")
  now.ms += 1000
  await call("POST", `/api/agent-asks/mine/${withdrawn}/withdraw`, undefined, agent)
  const open = await file("Still open?")
  const listed = await call("GET", "/api/agent-asks?state=closed")
  expect(listed.status).toBe(200)
  const asks = listed.body.asks as Array<Record<string, any>>
  expect(asks.map((one) => one.id)).toEqual([withdrawn, answered])
  expect(asks[0]).toMatchObject({ state: "withdrawn", closed_at: new Date(now.ms).toISOString() })
  expect(asks[1]).toMatchObject({ state: "answered", answer: { choice: "no", label: "No" } })
  expect(asks.some((one) => one.id === open)).toBe(false)
  // The open list is as it was.
  expect((await call("GET", "/api/agent-asks")).body.asks.map((one: any) => one.id)).toEqual([open])
  const longer = await call("GET", "/api/agent-asks?state=closed&days=30")
  expect(longer.body.asks.map((one: any) => one.id)).toEqual([withdrawn, answered, old])
  expect((await call("GET", "/api/agent-asks?state=closed&days=0")).status).toBe(400)
})

test("the mod's /asks lists what the person can answer from the asker's session: its open asks with their options, and its bot's", async () => {
  const { call, agent, deps } = await setup()
  const made = await call(
    "POST",
    "/api/agent-asks/mine",
    { question: "Ship it?", why: "CI is green.", options: [{ id: "yes", label: "Ship" }, "Wait"] },
    agent,
  )
  // A dialog's mirror is up in the session itself, and another agent's ask is not this one's.
  await call(
    "POST",
    "/api/agent-asks/mine",
    { question: "Pick one", options: ["A", "B"], source: "hook" },
    agent,
  )
  await call(
    "POST",
    "/api/agent-asks/mine",
    { question: "Theirs?", options: ["A"] },
    { "x-throne-terminal": "t9", "x-throne-session": "99999999-0000" },
  )
  const open = await call("GET", "/api/agent-asks/mine/open", undefined, agent)
  expect(open.status).toBe(200)
  expect(open.body.asks.map((one: any) => one.question)).toEqual(["Ship it?"])
  expect(open.body.asks[0]).toMatchObject({
    id: made.body.ask_id,
    why: "CI is green.",
    options: [{ id: "yes", label: "Ship" }, { label: "Wait" }],
    allow_other: true,
  })
  // A resumed session's new terminal still lists what its session asked.
  const resumed = await call("GET", "/api/agent-asks/mine/open", undefined, {
    "x-throne-terminal": "t8",
    "x-throne-session": agent["x-throne-session"],
  })
  expect(resumed.body.asks.map((one: any) => one.id)).toEqual([made.body.ask_id])
  // A bot's asks are chat's: throne adds them for the terminal that runs the bot.
  const withBot: AgentAskDeps = {
    ...deps,
    botAsks: async (address) =>
      address === "t7" ? [{ id: "ask_1", bot: "exa", question: "Send?" }] : [],
  }
  const request = new Request("http://throne.test/api/agent-asks/mine/open", { headers: agent })
  const both = (await (
    (await serveAgentAsks(request, new URL(request.url), withBot)) as Response
  ).json()) as { asks: Array<{ id: string }> }
  expect(both.asks.map((one) => one.id)).toEqual([made.body.ask_id, "ask_1"])
  // Answered, it is gone from the list.
  await call("POST", `/api/agent-asks/${made.body.ask_id}/answer`, { choice: "yes" })
  const after = await call("GET", "/api/agent-asks/mine/open", undefined, agent)
  expect(after.body.asks).toEqual([])
})

test("an option may carry a link: kept, checked by scheme, and reported with the answer", async () => {
  const { call, agent } = await setup()
  const sms = "sms:/open?addresses=+15551234567,+15557654321&body=Running 10 min late"
  const made = await call(
    "POST",
    "/api/agent-asks/mine",
    {
      question: "Text Curtis and Dana?",
      options: [
        { id: "send", label: "Send to both", url: sms },
        { id: "wa", label: "WhatsApp", url: "https://wa.me/15551234567?text=hi" },
        { id: "skip", label: "Skip" },
      ],
    },
    agent,
  )
  expect(made.status).toBe(201)
  const ask = (await call("GET", "/api/agent-asks")).body.asks[0]
  expect(ask.options).toEqual([
    { id: "send", label: "Send to both", url: sms.replace(/ /g, "%20") },
    { id: "wa", label: "WhatsApp", url: "https://wa.me/15551234567?text=hi" },
    { id: "skip", label: "Skip" },
  ])
  await call("POST", `/api/agent-asks/${ask.id}/answer`, { choice: "send" })
  const status = await call("GET", `/api/agent-asks/mine/${ask.id}`, undefined, agent)
  expect(status.body).toMatchObject({
    state: "answered",
    choice: "send",
    text: "Send to both",
    url: sms.replace(/ /g, "%20"),
  })

  for (const url of [
    "javascript:alert(1)",
    "data:text/html,hi",
    "http://example.com",
    "JavaScript:alert(1)",
    "https://",
    "sms:",
    `sms:+1&body=${"x".repeat(4100)}`,
    "tel:+1\n2",
  ]) {
    const refused = await call(
      "POST",
      "/api/agent-asks/mine",
      { question: "x", options: [{ label: "Go", url }] },
      agent,
    )
    expect(refused.status).toBe(400)
  }
  for (const url of ["tel:+15551234567", "mailto:a@b.c?subject=x", "SMS:+15551234567"]) {
    const ok = await call(
      "POST",
      "/api/agent-asks/mine",
      { question: "x", options: [{ label: "Go", url }] },
      agent,
    )
    expect(ok.status).toBe(201)
  }
})

test("throne-ask's form keeps --option and --option-url in the order given", async () => {
  const { deps } = await setup()
  const form = new URLSearchParams()
  form.append("question", "Text Curtis?")
  form.append("option_url", "Send to Curtis=sms:+15551234567&body=a=b")
  form.append("option", "Not now")
  const request = new Request("http://throne.test/api/agent-asks/mine", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-throne-terminal": "t7",
    },
    body: form.toString(),
  })
  const response = (await serveAgentAsks(request, new URL(request.url), deps)) as Response
  expect(response.status).toBe(201)
  const [ask] = await deps.asks.listOpen()
  expect(ask?.options).toEqual([
    { id: "send-to-curtis", label: "Send to Curtis", url: "sms:+15551234567&body=a=b" },
    { id: "not-now", label: "Not now" },
  ])
})

test("closing or archiving an agent takes back its open asks, and only its own", async () => {
  const { asks, call, agent } = await setup()
  const mine = await call("POST", "/api/agent-asks/mine", { question: "Ship it?" }, agent)
  const answered = await call("POST", "/api/agent-asks/mine", { question: "Which?" }, agent)
  await call("POST", `/api/agent-asks/${answered.body.ask_id}/answer`, { other: "that one" })
  const other = await call(
    "POST",
    "/api/agent-asks/mine",
    { question: "Theirs" },
    { "x-throne-terminal": "t8" },
  )
  expect(await asks.withdrawTerminal("t7")).toBe(1)
  expect((await asks.get(mine.body.ask_id)).state).toBe("withdrawn")
  expect((await asks.get(answered.body.ask_id)).state).toBe("answered")
  expect((await asks.openForInbox()).map((one) => one.id)).toEqual([other.body.ask_id])
})

test("the person's /mcp tools list, answer, drop and reopen every agent's asks, as the Inbox counts them", async () => {
  const { deps } = await setup()
  // Asks from three askers: two agents' terminals and claude.ai.
  const a = await deps.asks.create(
    { address: "t1", title: "One" },
    { question: "Ship?", options: [{ id: "y", label: "Yes" }] },
  )
  const b = await deps.asks.create({ address: "t2", title: "Two" }, { question: "Which?" })
  const c = await deps.asks.create({ address: "", title: "claude.ai" }, { question: "Now?" })
  const tools = inboxAskTools(deps)
  let rpc = 0
  const run = async (name: string, args: Record<string, unknown> = {}) => {
    const got = (await handleRpc(
      { jsonrpc: "2.0", id: ++rpc, method: "tools/call", params: { name, arguments: args } },
      tools,
    )) as { result: { content: Array<{ text: string }>; isError?: boolean } }
    const out = got.result.content[0]!.text
    return got.result.isError ? { isError: true, error: out } : JSON.parse(out)
  }
  const openIds = async () =>
    ((await run("agent_ask_list")).asks as Array<{ id: string; state: string }>)
      .filter((one) => one.state === "open")
      .map((one) => one.id)
  const inboxIds = async () =>
    inboxItems({ terminals: [], asks: await deps.asks.openForInbox() }).flatMap((one) =>
      one.kind === "ask" ? [one.ask.id] : [],
    )

  // Not only the caller's: every asker's, the same set the Inbox counts.
  expect((await openIds()).toSorted()).toEqual([a.ask.id, b.ask.id, c.ask.id].toSorted())
  expect((await openIds()).toSorted()).toEqual((await inboxIds()).toSorted())

  expect((await run("agent_ask_answer", { ask_id: a.ask.id, choice: "y" })).ask.state).toBe(
    "answered",
  )
  expect((await deps.asks.statusOf({ address: "t1", title: "One" }, a.ask.id)).choice).toBe("y")
  expect(
    (await run("agent_ask_answer", { ask_id: b.ask.id, other: "the left one" })).ask.state,
  ).toBe("answered")
  // Neither or both of choice and other is refused.
  expect((await run("agent_ask_answer", { ask_id: c.ask.id })).isError).toBe(true)

  expect((await run("agent_ask_drop", { ask_id: c.ask.id })).ask.state).toBe("dropped")
  expect(await inboxIds()).toEqual([])
  expect((await run("agent_ask_reopen", { ask_id: c.ask.id })).ask.state).toBe("open")
  expect(await openIds()).toEqual([c.ask.id])
  expect(await inboxIds()).toEqual([c.ask.id])

  const closed = (await run("agent_ask_list", { state: "closed" })).asks as Array<{ id: string }>
  expect(closed.map((one) => one.id).toSorted()).toEqual([a.ask.id, b.ask.id].toSorted())
  expect((await run("agent_ask_list", { state: "all" })).isError).toBe(true)
})

test("a dialog's questions are answered all at once or not at all, and dismissed together", async () => {
  const { call, agent, deps } = await setup()
  const file = async (index: number, size: number, question: string) =>
    (
      await call(
        "POST",
        "/api/agent-asks/mine",
        {
          source: "hook",
          question,
          options: [{ id: "o0", label: "Yes" }],
          group: { key: "dialog:k", index, size },
        },
        agent,
      )
    ).body.ask_id as string
  const first = await file(0, 3, "First?")
  const second = await file(1, 3, "Second?")
  const answers = [
    { ask: first, choice: "o0" },
    { ask: second, other: "my words" },
  ]
  // The third has not arrived yet: nothing is answered.
  const early = await call("POST", "/api/agent-asks/answers", { answers })
  expect(early.status).toBe(409)
  const third = await file(2, 3, "Third?")
  // A part of the dialog's answers is refused, and leaves every question open.
  const part = await call("POST", "/api/agent-asks/answers", { answers })
  expect(part.status).toBe(409)
  const open = (await call("GET", "/api/agent-asks")).body.asks as Array<{ state: string }>
  expect(open.map((one) => one.state)).toEqual(["open", "open", "open"])
  // The Inbox shows the dialog once.
  const items = inboxItems({ terminals: deps.terminals(), asks: await deps.asks.listOpen() })
  expect(items.map((one) => (one.kind === "ask" ? one.ask.id : ""))).toEqual([first])
  // Every answer at once.
  const all = await call("POST", "/api/agent-asks/answers", {
    answers: [...answers, { ask: third, choice: "o0" }],
  })
  expect(all.status).toBe(200)
  expect(all.body.asks.map((one: { state: string }) => one.state)).toEqual([
    "answered",
    "answered",
    "answered",
  ])
  expect(
    (await call("GET", `/api/agent-asks/mine/${second}`, undefined, agent)).body,
  ).toMatchObject({ state: "answered", choice: null, text: "my words" })

  // Another dialog: dismissing one question dismisses it, and Undo brings it back whole.
  const fileB = async (index: number) =>
    (
      await call(
        "POST",
        "/api/agent-asks/mine",
        { source: "hook", question: `B${index}?`, group: { key: "dialog:b", index, size: 2 } },
        agent,
      )
    ).body.ask_id as string
  const b0 = await fileB(0)
  const b1 = await fileB(1)
  await call("POST", `/api/agent-asks/${b1}/drop`)
  const dropped = (await call("GET", "/api/agent-asks")).body.asks as Array<{
    id: string
    state: string
  }>
  expect(dropped.filter((one) => one.id === b0 || one.id === b1).map((one) => one.state)).toEqual([
    "dropped",
    "dropped",
  ])
  await call("POST", `/api/agent-asks/${b0}/reopen`)
  const back = (await call("GET", "/api/agent-asks")).body.asks as Array<{ state: string }>
  expect(back.map((one) => one.state)).toEqual(["open", "open"])
  // A dialog's answers name its own questions only.
  const stray = await call("POST", "/api/agent-asks/answers", {
    answers: [
      { ask: b0, other: "x" },
      { ask: first, choice: "o0" },
    ],
  })
  expect(stray.status).toBe(400)
})

test("throne's own alert takes no answer, lists below every ask, and is only throne's to file", async () => {
  const { asks, now } = await setup()
  const throne = { address: "", title: "Throne" }
  const { ask: alert } = await asks.create(throne, { question: "1 push is stuck", alert: true })
  expect(alert).toMatchObject({ alert: true, options: [], allow_other: false })
  await expect(asks.answer(alert.id, { other: "ok" })).rejects.toThrow("an alert takes no answer")
  now.ms += 3600_000
  const { ask } = await asks.create(throne, { ...newAskOf({ question: "Ship?", alert: true }) })
  expect(ask.alert).toBeUndefined()
  const items = inboxItems({ terminals: [], asks: await asks.listOpen() })
  expect(items.map((one) => (one.kind === "ask" ? one.ask.id : one.kind))).toEqual([
    ask.id,
    alert.id,
  ])
  expect((await asks.drop(alert.id)).state).toBe("dropped")
})
