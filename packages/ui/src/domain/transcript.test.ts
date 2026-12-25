import { describe, expect, it } from "vitest"
import { working } from "./fleet.fixtures.ts"
import {
  type ChatEvent,
  chatOfRecords,
  heldRecords,
  ownWords,
  shouldQueueChat,
  withNewer,
} from "./transcript.ts"

const user = (content: unknown, extra: Record<string, unknown> = {}) => ({
  type: "user",
  message: { role: "user", content },
  ...extra,
})
const assistant = (...content: ReadonlyArray<unknown>) => ({
  type: "assistant",
  message: { role: "assistant", content },
})

describe("a session's transcript as a chat", () => {
  it("steers a working omp session directly unless older messages are in line", () => {
    const agent = { ...working("t1"), program: "omp" }
    expect(shouldQueueChat(agent)).toBe(false)
    expect(shouldQueueChat({ ...agent, program: null, labels: { "throne.harness": "omp" } })).toBe(
      false,
    )
    expect(shouldQueueChat({ ...agent, queued: [{ id: "q", text: "first", at: 3 }] })).toBe(true)
  })

  it("does not send past a newer working status or a message already in line", () => {
    const ended = [
      { type: "system", subtype: "turn_duration", timestamp: new Date(5).toISOString() },
    ]
    const agent = working("t1")
    expect(shouldQueueChat({ ...agent, statusMs: 6 }, ended)).toBe(true)
    expect(shouldQueueChat({ ...agent, queued: [{ id: "q", text: "first", at: 3 }] }, ended)).toBe(
      true,
    )
    expect(shouldQueueChat(agent, [{ ...ended[0], isSidechain: true }])).toBe(true)
    expect(
      shouldQueueChat({
        ...agent,
        status: { state: "working", kind: null, msg: "1 shell still running" },
      }),
    ).toBe(false)
  })

  it("shows a command the session ran itself, and its whole answer", () => {
    const ran = (content: string) => ({ type: "system", subtype: "local_command", content })
    expect(
      chatOfRecords([
        ran("<command-name>/pet</command-name>\n<command-args>list</command-args>"),
        ran("<local-command-stdout>Pick one.\n  1  Pebble\n  2  Fern</local-command-stdout>"),
      ]),
    ).toEqual([
      { kind: "note", text: "/pet list", command: true },
      { kind: "note", text: "Pick one.\n  1  Pebble\n  2  Fern", command: true },
    ])
  })

  it("reads the person's words, replies and thinking", () => {
    const chat = chatOfRecords([
      user("Fix the login page"),
      assistant(
        { type: "thinking", thinking: "Look at the form first." },
        { type: "text", text: "On it." },
      ),
    ])
    expect(chat.map((event) => [event.kind, event.text])).toEqual([
      ["user", "Fix the login page"],
      ["thinking", "Look at the form first."],
      ["text", "On it."],
    ])
  })

  it("carries pasted images with the person's words, and a tool's screenshots with its call", () => {
    const img = (ref: string) => ({
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "…" },
      throne_image: ref,
    })
    const src = (ref: string) => `/img?ref=${ref}`
    const chat = chatOfRecords(
      [
        user([img("s:1:0"), { type: "text", text: "Same problem, different shape." }]),
        user([img("s:2:0")]),
        assistant({ type: "tool_use", id: "c1", name: "mcp__x__take_screenshot", input: {} }),
        user([{ type: "tool_result", tool_use_id: "c1", content: [img("s:4:0")] }]),
      ],
      null,
      src,
    )
    expect(chat.map((event) => [event.kind, event.text, event.images])).toEqual([
      ["user", "Same problem, different shape.", ["/img?ref=s:1:0"]],
      ["user", "", ["/img?ref=s:2:0"]],
      ["tool", undefined, ["/img?ref=s:4:0"]],
    ])
    // Without a way to their bytes, images are left out.
    expect(chatOfRecords([user([img("s:2:0")])])).toEqual([])
  })

  it("joins a tool's result to its call, with the path short and the result's first line", () => {
    const chat = chatOfRecords(
      [
        assistant({
          type: "tool_use",
          id: "c1",
          name: "Read",
          input: { file_path: "/w/app/src/login.ts" },
        }),
        user([{ type: "tool_result", tool_use_id: "c1", content: "export const login = 1\nmore" }]),
      ],
      "/w/app",
    )
    expect(chat).toHaveLength(1)
    expect(chat[0]).toMatchObject({
      kind: "tool",
      name: "Read",
      target: "src/login.ts",
      summary: "export const login = 1",
      output: "export const login = 1\nmore",
    })
  })

  it("draws an edit as a small diff with its counts", () => {
    const [edit] = chatOfRecords([
      assistant({
        type: "tool_use",
        id: "e1",
        name: "Edit",
        input: { file_path: "a.ts", old_string: "one", new_string: "two\nthree" },
      }),
    ])
    expect(edit).toMatchObject({ kind: "tool", added: 2, removed: 1 })
    expect(edit?.diff).toBe("@@ -1 +2 @@\n-one\n+two\n+three")
  })

  it("keeps the todo list, a subagent's task and a child terminal as their own events", () => {
    const chat = chatOfRecords([
      assistant({
        type: "tool_use",
        id: "t1",
        name: "TodoWrite",
        input: {
          todos: [
            { content: "Read", status: "completed" },
            { content: "Fix", status: "in_progress" },
          ],
        },
      }),
      assistant({
        type: "tool_use",
        id: "k1",
        name: "Task",
        input: { description: "Find callers" },
      }),
      user([
        {
          type: "tool_result",
          tool_use_id: "k1",
          content: [{ type: "text", text: "Three callers." }],
        },
      ]),
      assistant({
        type: "tool_use",
        id: "b1",
        name: "Bash",
        input: { command: "hc run --bg -- bun test --watch" },
      }),
    ])
    expect(chat.map((event) => event.kind)).toEqual(["todos", "task", "spawn"])
    expect(chat[0]?.todos).toEqual([
      { text: "Read", state: "done" },
      { text: "Fix", state: "active" },
    ])
    expect(chat[1]?.summary).toBe("Three callers.")
    expect(chat[2]?.text).toBe("bun test --watch")
  })

  it("replaces omp todo operations with the returned snapshot and ignores failed changes", () => {
    const chat = chatOfRecords([
      assistant({ type: "tool_use", id: "t", name: "todo", input: { op: "done" } }),
      user([
        {
          type: "tool_result",
          tool_use_id: "t",
          throne_todos: [
            { content: "Read", status: "completed", phase: "Plan" },
            { content: "Fix", status: "in_progress", phase: "Build" },
            { content: "Check", status: "pending", phase: "Build" },
          ],
        },
      ]),
      assistant({ type: "tool_use", id: "x", name: "todo", input: { op: "drop" } }),
      user([{ type: "tool_result", tool_use_id: "x", is_error: true, content: "No such task" }]),
    ])
    expect(chat[0]).toEqual({
      kind: "todos",
      todos: [
        { text: "Read", state: "done", phase: "Plan" },
        { text: "Fix", state: "active", phase: "Build" },
        { text: "Check", state: "pending", phase: "Build" },
      ],
    })
    expect(chat[1]).toMatchObject({ kind: "tool", failed: true })
  })

  it("tracks each omp job by its assigned id, not the shared tool id or requested name", () => {
    const records = [
      assistant({
        type: "tool_use",
        id: "t",
        name: "Task",
        input: {
          tasks: [
            { name: "Web", task: "Edit page" },
            { name: "Check", task: "Test" },
          ],
        },
      }),
      user([
        {
          type: "tool_result",
          tool_use_id: "t",
          throne_agents: [
            { id: "Web-2", text: "Edit page" },
            { id: "Check", text: "Test" },
          ],
        },
      ]),
      { type: "throne-agent-end", id: "Check", status: "failed" },
    ]
    const chat = chatOfRecords(records)
    expect(chat.map((event) => [event.name, event.summary])).toEqual([
      ["Web-2", "working"],
      ["Check", "failed"],
    ])
    expect(chat[1]?.done).toBe(true)
    expect(withNewer({ records }, [{ type: "throne-agents-end" }], null).events[0]?.done).toBe(true)
  })

  it("runs a Claude subagent again when SendMessage resumes it, until its new notice", () => {
    const notice = (use: string, status: string) =>
      user(
        `<task-notification><task-id>a1</task-id><tool-use-id>${use}</tool-use-id><status>${status}</status></task-notification>`,
      )
    const records = [
      assistant({
        type: "tool_use",
        id: "one",
        name: "Agent",
        input: { subagent_type: "throne:astra", description: "Port stores" },
      }),
      user([{ type: "tool_result", tool_use_id: "one", content: "Launched" }], {
        toolUseResult: { status: "async_launched", agentId: "a1" },
      }),
      notice("one", "failed"),
      assistant({
        type: "tool_use",
        id: "two",
        name: "SendMessage",
        input: { to: "a1", summary: "Rerun the smoke test", message: "Carry on" },
      }),
      user([{ type: "tool_result", tool_use_id: "two", content: '{"success":true}' }], {
        toolUseResult: { success: true, resumedAgentId: "a1" },
      }),
      assistant({
        type: "tool_use",
        id: "three",
        name: "SendMessage",
        input: { to: "teammate", summary: "Hello" },
      }),
      user([{ type: "tool_result", tool_use_id: "three", content: "Delivered" }]),
    ]
    const running = (chat: ReadonlyArray<ChatEvent>) =>
      chat.filter((event) => event.kind === "task" && !event.done).map((e) => [e.name, e.text])
    expect(running(chatOfRecords(records))).toEqual([["throne:astra", "Rerun the smoke test"]])
    expect(chatOfRecords(records).find((e) => e.id === "three")?.kind).toBe("tool")
    expect(running(chatOfRecords([...records, notice("two", "completed")]))).toEqual([])
    // The earlier run's notice, recorded late, leaves the resumed run running.
    expect(running(chatOfRecords([...records, notice("one", "completed")]))).toEqual([
      ["throne:astra", "Rerun the smoke test"],
    ])
    // The resume's result read again after its notice does not reopen it.
    expect(running(chatOfRecords([...records, notice("two", "completed"), records[4]]))).toEqual([])
    // A tail page without the launch still shows the resumed agent, from the result's text.
    const tail = [
      records[3],
      user([
        {
          type: "tool_result",
          tool_use_id: "two",
          content: [{ type: "text", text: '{"success":true,"resumedAgentId":"a1"}' }],
        },
      ]),
    ]
    expect(running(chatOfRecords(tail))).toEqual([[undefined, "Rerun the smoke test"]])
  })

  it("ends a Claude subagent on a notice queued into a running turn, saying nothing", () => {
    const records = [
      assistant({ type: "tool_use", id: "one", name: "Agent", input: { description: "Docs" } }),
      user([{ type: "tool_result", tool_use_id: "one", content: "Launched" }], {
        toolUseResult: { status: "async_launched", agentId: "a1" },
      }),
      {
        type: "attachment",
        attachment: {
          type: "queued_command",
          prompt:
            "<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n<summary>Agent finished</summary>\n</task-notification>",
        },
      },
    ]
    const chat = chatOfRecords(records)
    expect(chat.map((event) => [event.kind, event.done, event.summary])).toEqual([
      ["task", true, "Agent finished"],
    ])
  })

  it("names each subagent's model, the one Claude Code resolved over the one asked for", () => {
    const chat = chatOfRecords([
      assistant({
        type: "tool_use",
        id: "one",
        name: "Agent",
        input: { description: "Docs", model: "sonnet" },
      }),
      user([{ type: "tool_result", tool_use_id: "one", content: "Launched" }], {
        toolUseResult: {
          status: "async_launched",
          agentId: "a1",
          resolvedModel: "claude-sonnet-5-6",
        },
      }),
      assistant({
        type: "tool_use",
        id: "two",
        name: "Agent",
        input: { description: "Tests", model: "opus" },
      }),
    ])
    expect(chat.map((event) => event.model)).toEqual(["claude-sonnet-5-6", "opus"])
  })

  it("keeps Claude background agents through launch until their own completion notice", () => {
    const records = [
      assistant({
        type: "tool_use",
        id: "one",
        name: "Agent",
        input: { name: "UI", description: "Edit page" },
      }),
      user([{ type: "tool_result", tool_use_id: "one", content: "Launched" }], {
        toolUseResult: { status: "async_launched", agentId: "a1" },
      }),
      assistant({
        type: "tool_use",
        id: "two",
        name: "Task",
        input: { subagent_type: "reviewer" },
      }),
      user([{ type: "tool_result", tool_use_id: "two", content: "Looks good" }]),
      user(
        "<task-notification><task-id>shell</task-id><status>completed</status></task-notification>",
      ),
    ]
    const chat = chatOfRecords(records)
    expect(chat.filter((event) => event.kind === "task" && !event.done).map((e) => e.name)).toEqual(
      ["UI"],
    )
    for (const tag of ["<task-id>a1</task-id>", "<tool-use-id>one</tool-use-id>"]) {
      const notice = user(
        `<task-notification>${tag}<status>failed</status><summary>Failed</summary></task-notification>`,
      )
      expect(withNewer({ records }, [notice], null).events[0]).toMatchObject({
        done: true,
        summary: "Failed",
      })
    }
  })

  it("shows a compacted conversation's summary as one quiet line", () => {
    const chat = chatOfRecords([
      user("This session is being continued from a previous conversation…", {
        isCompactSummary: true,
      }),
      user("carry on"),
    ])
    expect(chat.map((event) => [event.kind, event.text])).toEqual([
      ["note", "Earlier conversation summarized to free context"],
      ["user", "carry on"],
    ])
  })

  it("marks an interruption and leaves out side chains, meta turns and unknown records", () => {
    const chat = chatOfRecords([
      { type: "summary", summary: "x" },
      user("caveat", { isMeta: true }),
      assistant({ type: "text", text: "from a subagent" }),
      { ...assistant({ type: "text", text: "sidechain" }), isSidechain: true },
      user([{ type: "text", text: "[Request interrupted by user]" }]),
      user("<command-name>/compact</command-name><command-args></command-args>"),
      "not even an object",
    ])
    expect(chat.map((event) => [event.kind, event.text])).toEqual([
      ["text", "from a subagent"],
      ["interrupted", undefined],
      ["note", "/compact"],
    ])
  })
})

describe("a background task's notice", () => {
  it("is one quiet note, not the person's message", () => {
    const text = [
      "<task-notification>",
      "<task-id>bbx1wtzbw</task-id>",
      "<output-file>/tmp/x.output</output-file>",
      "<status>completed</status>",
      '<summary>Monitor "the v9 ask" stream ended</summary>',
      "<event>aask_85 answered full Full v9</event>",
      "If this event is something the user would act on now, send a PushNotification.",
      "</task-notification>",
    ].join("\n")
    const events = chatOfRecords([
      {
        type: "user",
        origin: { kind: "task-notification", producer: "session-task" },
        message: { role: "user", content: text },
      },
    ])
    expect(events).toEqual([
      { kind: "note", text: 'Monitor "the v9 ask" stream ended · aask_85 answered full Full v9' },
    ])
  })
})

describe("the person's words", () => {
  it("drops Claude Code's wrapper round what was pasted, keeping the text", () => {
    expect(
      ownWords(
        '\n\n<pasted_content id="7f46">\nLog in to Verizon.\n/tmp/a.jpeg\n</pasted_content>\n',
      ),
    ).toBe("Log in to Verizon.\n/tmp/a.jpeg")
    expect(
      ownWords(
        'see <pasted_content id="1">this</pasted_content> and <pasted_content id="2">that</pasted_content>',
      ),
    ).toBe("see this and that")
    expect(ownWords('<pasted_content id="ace9">\nhi\n</pasted_content id="ace9">')).toBe("hi")
    expect(ownWords("plain words")).toBe("plain words")
  })

  it("a turn of pasted text reads as the person's own, without the tags", () => {
    const chat = chatOfRecords([
      {
        type: "user",
        message: { role: "user", content: '<pasted_content id="9">hello</pasted_content>' },
      },
    ])
    expect(chat).toEqual([{ kind: "user", text: "hello" }])
  })
})

describe("a message sent while the agent worked", () => {
  const queued = (prompt: unknown, origin: Record<string, unknown>, commandMode = "prompt") => ({
    type: "attachment",
    attachment: { type: "queued_command", prompt, commandMode, origin },
  })

  it("reads as the person's words, typed or sent through throne as them", () => {
    const chat = chatOfRecords([
      queued("use the README", { kind: "plugin", name: "throne", asUser: true }),
      queued("and close yourself after", { kind: "human" }),
    ])
    expect(chat).toEqual([
      { kind: "user", text: "use the README", midTurn: true },
      { kind: "user", text: "and close yourself after", midTurn: true },
    ])
  })

  it("leaves out what is not theirs: a channel's post, a peer, a task's notice", () => {
    const chat = chatOfRecords([
      queued("<channel>hi</channel>", { kind: "channel", server: "mattermost" }),
      queued("<cross-session-message>x</cross-session-message>", { kind: "peer" }),
      queued(
        "<task-notification>done</task-notification>",
        { kind: "task-notification" },
        "task-notification",
      ),
      queued("from a plugin", { kind: "plugin", name: "other" }),
    ])
    expect(chat).toEqual([])
  })
})

describe("a chat a reply arrives in", () => {
  // Where each event stays for good: its index less base (agent/Chat.ts keys rows by it).
  const places = (chat: { events: ReadonlyArray<{ text?: string }>; base: number }) =>
    new Map(chat.events.map((event, index) => [event.text, index - chat.base]))

  it("keeps every row's place once earlier pages were read", () => {
    // Two earlier events were read above the first page: base 2.
    const held = { records: [user("one"), user("two"), user("three")], base: 2 }
    const before = places({ events: chatOfRecords(held.records), base: 2 })
    const after = withNewer(held, [user("four")], null)
    expect(after.base).toBe(2)
    for (const [text, place] of before) expect(places(after).get(text)).toBe(place)
  })

  it("keeps every row's place when the oldest records are let go", () => {
    const records = Array.from({ length: heldRecords }, (_, at) => user(`m${at}`))
    const held = { records, base: 0 }
    const before = places({ events: chatOfRecords(records), base: 0 })
    const after = withNewer(held, [user("newest"), user("newer still")], null)
    expect(after.records.length).toBe(heldRecords)
    expect(after.base).toBe(-2)
    for (const [text, place] of places(after))
      if (before.has(text)) expect(place).toBe(before.get(text))
  })
})

describe("plan mode's plan", () => {
  it("comes from its plan file when ExitPlanMode is called with no input", () => {
    const path = "/home/me/.claude/plans/a-plan.md"
    const events = chatOfRecords([
      assistant({
        type: "tool_use",
        id: "w",
        name: "Write",
        input: { file_path: path, content: "# Plan\n\n1. Old" },
      }),
      user([{ type: "tool_result", tool_use_id: "w", content: "File created" }]),
      assistant({
        type: "tool_use",
        id: "e",
        name: "Edit",
        input: { file_path: path, old_string: "1. Old", new_string: "1. New" },
      }),
      user([{ type: "tool_result", tool_use_id: "e", content: "ok" }]),
      assistant({ type: "tool_use", id: "x", name: "ExitPlanMode", input: {} }),
    ])
    const exit = events.find((event) => event.name === "ExitPlanMode")
    expect(JSON.parse(exit?.input ?? "{}")).toEqual({ plan: "# Plan\n\n1. New" })
  })

  it("keeps the plan ExitPlanMode was given", () => {
    const events = chatOfRecords([
      assistant({ type: "tool_use", id: "x", name: "ExitPlanMode", input: { plan: "# Given" } }),
    ])
    expect(JSON.parse(events[0]?.input ?? "{}")).toEqual({ plan: "# Given" })
  })
})
