// Run with: claude plugin test next/mod
// /asks: the command, the pane it opens and what a press sends. The test's own
// hooks stand for the engine and for throne.
import { describe, expect, test } from "claude-code/testing"
import { askRoute, asksLine, bandRows, HEADS_UP_PLUGIN, paneAsks } from "./asks-pane"

const PANE = {
  plugin: "throne",
  component: "Pane",
  requestId: "throne-asks",
  surface: "terminal",
  props: {
    title: "Asks",
    isFocused: true,
    bodyColumns: 60,
    placement: "dock",
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

const AGENT_ASK = {
  id: "aask_one",
  question: "Ship it?",
  why: "CI is green.",
  options: [
    { id: "yes", label: "Ship" },
    { id: "no", label: "Wait" },
  ],
  allow_other: true,
  blocking: true,
}
const BOT_ASK = {
  id: "ask_7",
  bot: "exa",
  question: "Send the invoice?",
  options: [{ id: "send", label: "Send" }],
  allow_other: false,
}

/** The engine and a throne holding `open` asks; an answered or dismissed ask leaves them. */
function world(
  on: any,
  open: any[],
  o: { status?: number; refuse?: string; viewed?: boolean; terminal?: string } = {},
) {
  const sent: Array<{ method: string; path: string; body: any }> = []
  const opened: any[] = []
  const closed: string[] = []
  const toasts: string[] = []
  const commands: any[] = []
  const wakes: Array<() => void> = []
  on("env.get", async (_$: unknown, e: { name: string }) => ({
    value: e.name === "HC_TERMINAL_ID" ? o.terminal : undefined,
  }))
  on("session.surfaces", async () => ({ value: [] }))
  on("session.start", async (_$: any, e: any) => ({ cwd: e.cwd }))
  on("session.id", async () => ({ value: "0b1c2d3e-aaaa-bbbb-cccc-000000000001" }))
  on("session.cwd", async () => ({ value: "/home/t/src/site" }))
  on("process.run", async () => ({
    value: {
      exitCode: 0,
      stdout: "box\n",
      stderr: "",
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }))
  on("tool.register", async (_$: any, e: any) => ({ value: { tool: `mcp__throne__${e.name}` } }))
  on("command.register", async (_$: any, e: any) => {
    commands.push(e)
    return { value: { command: e.name } }
  })
  on("ui.open", async (_$: any, e: any) => {
    opened.push(e)
    return { value: { isPlaced: true } }
  })
  on("ui.close", async (_$: any, e: any) => {
    closed.push(e.id)
    return { value: undefined }
  })
  on("ui.toast", async (_$: any, e: any) => {
    toasts.push(String(e?.text ?? e))
    return { value: undefined }
  })
  on("ui.invalidate", async () => ({ value: undefined }))
  on("http.fetch", async (_$: any, e: any) => {
    const method = e.init?.method ?? "GET"
    const path = e.url.replace(/^https?:\/\/[^/]+/, "")
    let body: any = null
    try {
      body = JSON.parse(e.init?.body ?? "null")
    } catch {}
    sent.push({ method, path, body })
    const answer = (value: unknown, status = 200) => ({
      value: { status, ok: status < 300, headers: {}, text: JSON.stringify(value) },
    })
    if (path === "/api/agent-asks/mine/open") {
      return o.status
        ? answer({ error: "not found" }, o.status)
        : answer({ asks: open, viewed: o.viewed === true })
    }
    if (path.startsWith("/api/agent-asks/mine/viewed")) {
      // Claude Code's hook types predate Promise.withResolvers.
      await new Promise<void>((wake) => wakes.push(wake))
      return answer({ viewed: o.viewed === true })
    }
    if (method === "POST" && /\/(answer|drop)$/.test(path)) {
      if (o.refuse) return answer({ error: o.refuse }, 409)
      const id = path.split("/").at(-2)
      const at = open.findIndex((one) => one.id === id)
      if (at >= 0) open.splice(at, 1)
      return answer({ ask: {} })
    }
    return answer({ asks: [] })
  })
  return { sent, opened, closed, toasts, commands, wakes }
}

const start = ($: any) => $.session.start({ cwd: "/", surface: "terminal", isInteractive: true })
const run = ($: any) => $.command.run({ command: "asks", args: "" })
const posts = (sent: Array<{ method: string; path: string; body: any }>) =>
  sent.filter((one) => one.method === "POST").map((one) => [one.path, one.body])

describe("/asks", () => {
  test("a session with a throne has the command, and with nothing open it says so and opens no pane", async ($, on) => {
    const w = world(on, [])
    await start($)
    expect(w.commands.map((one) => one.name)).toEqual(["asks"])
    const ran = await run($)
    expect(ran.text).toBe("No open asks from this session.")
    expect(ran.isTextDisplayOnly).toBe(true)
    expect(w.opened).toEqual([])
  })

  test("the pane draws each ask, and an option's press answers it as the person", async ($, on) => {
    const w = world(on, [{ ...AGENT_ASK }, { ...BOT_ASK }])
    await start($)
    const ran = await run($)
    expect(ran.text).toBe("2 open asks, in the Asks pane.")
    expect(w.opened[0]).toMatchObject({ id: "throne-asks", focus: true, closeOnEscape: true })
    let ui = await $.ui.mount(PANE)
    expect((await ui.find({ type: "Text", text: /Ship it/ }))?.text).toBe("(blocking) Ship it?")
    expect(await ui.find({ type: "Text", text: /CI is green/ })).toBeDefined()
    // The bot's ask takes its option alone: no field for other words.
    expect((await ui.findAll({ type: "Input" })).map((one: any) => one.key)).toEqual([
      "aask_one:say",
    ])
    await ui.press({ key: "aask_one:choose:yes" })
    expect(posts(w.sent)).toEqual([["/api/agent-asks/aask_one/answer", { choice: "yes" }]])
    await ui.unmount()
    // One is left: the pane stays, and the bot's ask goes to chat.
    expect(w.closed).toEqual([])
    ui = await $.ui.mount(PANE)
    expect(await ui.find({ type: "Text", text: /Ship it/ })).toBeUndefined()
    await ui.press({ key: "ask_7:choose:send" })
    expect(posts(w.sent).at(-1)).toEqual(["/api/chat/asks/ask_7/answer", { choice: "send" }])
    expect(w.closed).toEqual(["throne-asks"])
    expect(w.toasts).toEqual(["Answered. No asks left."])
    await ui.unmount()
  })

  test("the person's own words and a dismissal", async ($, on) => {
    const w = world(on, [{ ...AGENT_ASK }, { ...AGENT_ASK, id: "aask_two" }])
    await start($)
    await run($)
    let ui = await $.ui.mount(PANE)
    await $.ui.input({ plugin: "throne", key: "aask_one:say", text: "  " })
    expect(posts(w.sent)).toEqual([])
    await $.ui.input({ plugin: "throne", key: "aask_one:say", text: " after lunch " })
    expect(posts(w.sent)).toEqual([["/api/agent-asks/aask_one/answer", { other: "after lunch" }]])
    await ui.unmount()
    ui = await $.ui.mount(PANE)
    // The newest ask's Dismiss is on the digit after its two options.
    expect((await ui.find({ key: "aask_two:dismiss" }))?.props?.hotkey).toBe("3")
    await ui.press({ key: "aask_two:dismiss" })
    expect(posts(w.sent).at(-1)).toEqual(["/api/agent-asks/aask_two/drop", {}])
    expect(w.toasts).toEqual(["Dismissed. No asks left."])
    await ui.unmount()
  })

  test("a refusal stays in the pane, and an older throne is named", async ($, on) => {
    const w = world(on, [{ ...AGENT_ASK }], { refuse: "that ask is withdrawn" })
    await start($)
    await run($)
    let ui = await $.ui.mount(PANE)
    await ui.press({ key: "aask_one:choose:no" })
    await ui.unmount()
    ui = await $.ui.mount(PANE)
    expect((await ui.find({ type: "Text", text: /refused/ }))?.text).toBe(
      "throne refused: that ask is withdrawn",
    )
    expect(w.closed).toEqual([])
    await ui.unmount()
  })

  test("a throne without the listing says to update", async ($, on) => {
    world(on, [], { status: 404 })
    await start($)
    expect((await run($)).text).toBe("This throne is older than /asks: update throne to use it.")
  })
})

const BAND = {
  plugin: "throne",
  component: "AbovePrompt",
  surface: "terminal",
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: true,
    maxRows: 12,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 12 },
    view: {},
  },
} as const
const settle = () => new Promise((resolve) => setTimeout(() => resolve(undefined), 30))

describe("the band above the prompt", () => {
  test("the first open ask is in the band while the turn runs, its options on the digits", async ($, on) => {
    const w = world(on, [{ ...AGENT_ASK }, { ...BOT_ASK }])
    await start($)
    await settle()
    let ui = await $.ui.mount(BAND)
    expect(await ui.find({ type: "Text", text: /Ship it/ })).toBeDefined()
    expect(await ui.find({ type: "Text", text: /Send the invoice/ })).toBeUndefined()
    const buttons = await ui.findAll({ type: "Button" })
    expect(buttons.map((one: any) => [one.key, one.props?.hotkey])).toEqual([
      ["band:aask_one:choose:yes", "1"],
      ["band:aask_one:choose:no", "2"],
      ["band:aask_one:words", "3"],
      ["band:aask_one:dismiss", "4"],
      ["band:more", undefined],
    ])
    // Nothing in the band takes typing: the prompt keeps the keys.
    expect(await ui.findAll({ type: "Input" })).toEqual([])
    await ui.press({ key: "band:aask_one:choose:yes" })
    expect(posts(w.sent)).toEqual([["/api/agent-asks/aask_one/answer", { choice: "yes" }]])
    await ui.unmount()
    // The next ask moves up; it takes no words of the person's own.
    ui = await $.ui.mount(BAND)
    expect(await ui.find({ type: "Text", text: /Send the invoice/ })).toBeDefined()
    // With one ask left the button still opens the pane.
    expect(await ui.find({ key: "band:more", text: /^\/asks$/ })).toBeDefined()
    expect(await ui.find({ key: "band:ask_7:words" })).toBeUndefined()
    await ui.press({ key: "band:ask_7:dismiss" })
    expect(posts(w.sent).at(-1)).toEqual(["/api/chat/asks/ask_7/drop", {}])
    expect(w.closed).toEqual([])
    await ui.unmount()
    ui = await $.ui.mount(BAND)
    expect(await ui.find({ type: "Text", text: /Ship it|Send the invoice/ })).toBeUndefined()
    await ui.unmount()
  })

  test("while throne's Asks tab shows them, the band is one line and leaves the digits alone", async ($, on) => {
    world(on, [{ ...AGENT_ASK }, { ...BOT_ASK }], { viewed: true })
    await start($)
    await settle()
    const ui = await $.ui.mount(BAND)
    expect(await ui.find({ type: "Text", text: /Ship it/ })).toBeDefined()
    expect(await ui.find({ type: "Text", text: /CI is green/ })).toBeUndefined()
    const buttons = await ui.findAll({ type: "Button" })
    expect(buttons.map((one: any) => [one.key, one.props?.hotkey])).toEqual([
      ["band:more", undefined],
    ])
    expect(await ui.find({ key: "band:more", text: /^\+1 more \(\/asks\)$/ })).toBeDefined()
    await ui.unmount()
  })

  test("a newer ask replaces the one in the band as soon as it is filed", async ($, on) => {
    const open: any[] = [{ ...AGENT_ASK, created_at: "2026-12-01T10:00:00.000Z" }]
    world(on, open)
    await start($)
    await settle()
    let ui = await $.ui.mount(BAND)
    expect(await ui.find({ type: "Text", text: /Ship it/ })).toBeDefined()
    await ui.unmount()
    // Throne lists oldest first; the newer ask still takes the band, and its digits.
    open.push({
      ...AGENT_ASK,
      id: "aask_two",
      question: "Merge it?",
      blocking: false,
      created_at: "2026-12-01T10:05:00.000Z",
    })
    await $.tool.run({ tool: "ask_user", question: "Merge it?" })
    await settle()
    ui = await $.ui.mount(BAND)
    expect(await ui.find({ type: "Text", text: /Merge it/ })).toBeDefined()
    expect(await ui.find({ type: "Text", text: /Ship it/ })).toBeUndefined()
    expect((await ui.find({ key: "band:aask_two:choose:yes" }))?.props?.hotkey).toBe("1")
    expect(await ui.find({ key: "band:more" })).toBeDefined()
    await ui.unmount()
  })

  test("own words open a focused box headed with that ask, and its Enter answers that ask", async ($, on) => {
    const w = world(on, [{ ...AGENT_ASK }, { ...AGENT_ASK, id: "aask_two", question: "Other?" }])
    await start($)
    await settle()
    const band = await $.ui.mount(BAND)
    await band.press({ key: "band:aask_one:words" })
    await band.unmount()
    expect(w.opened[0]).toMatchObject({ id: "throne-ask-words", focus: true, closeOnEscape: true })
    const box = await $.ui.mount({ ...PANE, requestId: "throne-ask-words" })
    expect((await box.find({ type: "Text", text: /Ship it/ }))?.text).toBe("Ship it?")
    expect((await box.find({ type: "Input" }))?.props?.autoFocus).toBe(true)
    await $.ui.input({ plugin: "throne", key: "words:aask_one", text: "   " })
    expect(posts(w.sent)).toEqual([])
    await $.ui.input({ plugin: "throne", key: "words:aask_one", text: " tomorrow " })
    expect(posts(w.sent)).toEqual([["/api/agent-asks/aask_one/answer", { other: "tomorrow" }]])
    expect(w.closed).toEqual(["throne-ask-words"])
    await box.unmount()
  })

  test("more asks open the pane, and the band leaves them to it", async ($, on) => {
    const w = world(on, [{ ...AGENT_ASK }, { ...BOT_ASK }])
    await start($)
    await settle()
    let ui = await $.ui.mount(BAND)
    await ui.press({ key: "band:more" })
    expect(w.opened[0]).toMatchObject({ id: "throne-asks", focus: true })
    await ui.unmount()
    ui = await $.ui.mount(BAND)
    expect(await ui.find({ type: "Text", text: /Ship it/ })).toBeUndefined()
    await ui.unmount()
  })

  test("a survey holds the band", async ($, on) => {
    world(on, [{ ...AGENT_ASK }])
    await start($)
    await settle()
    const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, hasSurvey: true } })
    expect(await ui.find({ type: "Text", text: /Ship it/ })).toBeUndefined()
    await ui.unmount()
  })

  test("a Heads up note goes first: the ask's row steps aside until the note closes", async ($, on) => {
    world(on, [{ ...AGENT_ASK }])
    await start($)
    await settle()
    const band = await $.ui.mount(BAND)
    expect(await band.find({ type: "Text", text: /Ship it/ })).toBeDefined()
    await band.unmount()
    const row = (plugin: string, text: string) => ({
      plugin,
      tree: { type: "Text", props: {}, children: [text] },
    })
    const LIST = { ...BAND, component: "AbovePromptList" } as const
    let list = await $.ui.mount({
      ...LIST,
      props: { ...BAND.props, rows: [row("throne", "Ship it?"), row(HEADS_UP_PLUGIN, "Heads up")] },
    })
    expect(await list.find({ type: "Text", text: /Heads up/ })).toBeDefined()
    expect(await list.find({ type: "Text", text: /Ship it/ })).toBeUndefined()
    await list.unmount()
    list = await $.ui.mount({
      ...LIST,
      props: { ...BAND.props, rows: [row("throne", "Ship it?")] },
    })
    expect(await list.find({ type: "Text", text: /Ship it/ })).toBeDefined()
    await list.unmount()
  })

  test("the idle band drops an ask answered elsewhere before its inbox line arrives", async ($, on) => {
    const open = [{ ...AGENT_ASK }]
    const w = world(on, open, { terminal: "t7" })
    await start($)
    await settle()
    const idle = { ...BAND, props: { ...BAND.props, isWorking: false } }
    let ui = await $.ui.mount(idle)
    expect(await ui.find({ key: "band:aask_one:choose:yes" })).toBeDefined()
    await ui.unmount()
    // The page stays on the same tab. Only the view poll's timeout wakes the mod.
    open.splice(0)
    w.wakes.shift()!()
    await settle()
    ui = await $.ui.mount(idle)
    expect(await ui.find({ type: "Text", text: /Ship it/ })).toBeUndefined()
    expect(await ui.findAll({ type: "Button" })).toEqual([])
    expect(w.wakes).toEqual([])
    await ui.unmount()
  })

  test("an ask settled in throne leaves the band when its line is typed into the session", async ($, on) => {
    const open = [{ ...AGENT_ASK }]
    world(on, open)
    on("prompt.submit", async (_$: any, e: any) => ({ text: e.text }))
    await start($)
    await settle()
    let ui = await $.ui.mount(BAND)
    expect(await ui.find({ type: "Text", text: /Ship it/ })).toBeDefined()
    await ui.unmount()
    open.splice(0)
    await $.prompt.submit({ text: "[throne inbox] aask_one answered yes Ship" })
    await settle()
    ui = await $.ui.mount(BAND)
    expect(await ui.find({ type: "Text", text: /Ship it/ })).toBeUndefined()
    await ui.unmount()
  })
})

describe("the pane's pure parts", () => {
  test("what is not an ask is left out, and an ask's route follows whose it is", () => {
    expect(
      paneAsks([AGENT_ASK, null, { id: "../x", question: "?" }, { id: "ok" }, BOT_ASK]),
    ).toEqual([
      {
        id: "aask_one",
        question: "Ship it?",
        why: "CI is green.",
        options: AGENT_ASK.options,
        allowOther: true,
        blocking: true,
      },
      {
        id: "ask_7",
        question: "Send the invoice?",
        options: BOT_ASK.options,
        allowOther: false,
        blocking: false,
      },
    ])
    expect(paneAsks("no")).toEqual([])
    // Newest first, whoever asked; an ask without a time goes after, in throne's order.
    expect(
      paneAsks([
        { ...AGENT_ASK, created_at: "2026-12-01T10:00:00.000Z" },
        { ...AGENT_ASK, id: "aask_late", created_at: "2026-12-01T10:09:00.000Z" },
        { ...BOT_ASK, created_at: "2026-12-01T10:05:00.000Z" },
        { ...BOT_ASK, id: "ask_8" },
        { ...BOT_ASK, id: "ask_9" },
      ]).map((one) => one.id),
    ).toEqual(["aask_late", "ask_7", "aask_one", "ask_8", "ask_9"])

    expect(askRoute("aask_one", "drop")).toBe("/api/agent-asks/aask_one/drop")
    expect(askRoute("ask_7", "answer")).toBe("/api/chat/asks/ask_7/answer")
    expect(asksLine(1, true)).toBe("1 open ask, in the Asks pane.")
    expect(asksLine(2, false)).toContain("no room")

    const ask = { plugin: "throne" }
    const note = { plugin: HEADS_UP_PLUGIN }
    const other = { plugin: "notes" }
    expect(bandRows([ask, note, other], "throne")).toEqual([note, other])
    const alone = [ask, other]
    expect(bandRows(alone, "throne")).toBe(alone)
    // Before the ask has drawn, there is no row of its own to take away.
    expect(bandRows([ask, note], null)).toEqual([ask, note])
  })
})
