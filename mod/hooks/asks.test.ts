// Run with: claude plugin test mod
import { expect, test } from "claude-code/testing"
import {
  ASKS_NOTE,
  ASKS_NOTE_ID,
  ASK_TOOLS,
  answerText,
  askId,
  askNext,
  dialogAsks,
  dialogResult,
  permissionQuestion,
  planAsk,
  planFirstOption,
  blockedAsk,
  blockedAnswer,
  blockedReason,
  inboxAnswers,
  resultJson,
  sessionTitle,
  withAsksNote,
} from "./asks"

test("the ask tools, and the note naming them only where they are", () => {
  expect(ASK_TOOLS.map((one) => one.name)).toEqual([
    "ask_user",
    "get_ask",
    "withdraw_ask",
    "list_my_asks",
  ])
  // The asker is never an argument the model fills.
  for (const tool of ASK_TOOLS) {
    expect(Object.keys(tool.inputSchema.properties)).not.toContain("terminal")
  }
  const sections = [{ id: "a", text: "x", scope: "session" as const }]
  expect(withAsksNote(sections, false)).toEqual(sections)
  const noted = withAsksNote(withAsksNote(sections, true), true)
  expect(noted.filter((one) => one.id === ASKS_NOTE_ID).length).toBe(1)
  // The answer is typed into the session's terminal; the Monitor is only for a pull.
  expect(ASKS_NOTE).toContain("[throne inbox] <ask_id> answered <choice> <text>")
  expect(ASKS_NOTE).toContain("You need no Monitor")
  expect(ASKS_NOTE).toContain("throne-ask-wait <ask_id>")
})

test("after ask_user: nothing to arm when throne types the answer, the Monitor when it does not", () => {
  const pushed = askNext({ delivery: "push", wait_command: "throne-ask-wait aask_1" })
  expect(pushed).toContain("[throne inbox] <ask_id> answered <choice> <text>")
  expect(pushed).toContain("No Monitor is needed")
  expect(pushed).not.toContain("Arm the Monitor")
  // A pull, and a throne from before it said which: the wait command, as it always was.
  for (const filed of [
    { delivery: "pull", wait_command: "throne-ask-wait aask_1" },
    { wait_command: "throne-ask-wait aask_1" },
  ]) {
    expect(askNext(filed)).toContain("Arm the Monitor tool on: throne-ask-wait aask_1")
  }
})

test("a dialog's questions become asks, and throne's answers its result", () => {
  const questions = [
    {
      question: "Which db?",
      header: "DB",
      options: [
        { label: "Postgres", description: "the usual" },
        { label: "SQLite", description: "" },
      ],
      multiSelect: false,
    },
    { question: "Name?", header: "Name", options: [], multiSelect: false, kind: "text" },
  ]
  const asks = dialogAsks(questions, "dialog:k")!
  // Two questions are one dialog: throne shows one card and sends both answers at once.
  expect(asks[0]).toEqual({
    question: "Which db?",
    why: "Postgres: the usual",
    options: [
      { id: "o1", label: "Postgres" },
      { id: "o2", label: "SQLite" },
    ],
    allow_other: true,
    group: { key: "dialog:k", index: 0, size: 2 },
  })
  expect(asks[1]?.options).toEqual([])
  expect(asks[1]?.group).toEqual({ key: "dialog:k", index: 1, size: 2 })
  // One question stands alone.
  expect(dialogAsks([questions[0]], "dialog:k")![0]).not.toHaveProperty("group")
  expect(dialogResult(questions, ["Postgres", "throne-two"])).toEqual({
    questions,
    answers: { "Which db?": "Postgres", "Name?": "throne-two" },
  })
  // A multi-select or a number stays in the terminal alone.
  expect(dialogAsks([{ ...questions[0], multiSelect: true }], "k")).toBeNull()
  expect(dialogAsks([{ question: "How many?", kind: "number" }], "k")).toBeNull()
  expect(dialogAsks([], "k")).toBeNull()
})

test("ids, answers and permission prompts as the person reads them", () => {
  expect(askId("aask_AbC-12_x")).toBe("aask_AbC-12_x")
  expect(askId("../x")).toBeNull()
  expect(answerText({ state: "answered", text: "Yes" })).toBe("Yes")
  expect(answerText({ state: "dismissed", text: null })).toBeNull()
  expect(permissionQuestion("Bash", { command: "rm -rf  build" })).toBe("Allow Bash: rm -rf build?")
  expect(permissionQuestion("WebFetch", {})).toBe("Allow WebFetch?")
})

test("a session outside throne's terminals is called by its folder and machine; a connector's answer is its JSON", () => {
  expect(sessionTitle("/home/t/src/site", "box.example.test\n")).toBe("Claude Code in site on box")
  expect(sessionTitle("/", "")).toBe("A Claude Code session")
  expect(sessionTitle("/srv/app", "bad!name")).toBe("Claude Code in app")
  expect(resultJson({ content: [{ type: "text", text: '{"ask_id":"aask_x"}' }] })).toEqual({
    ask_id: "aask_x",
  })
  expect(resultJson({ content: [{ type: "text", text: "refused" }] })).toBeNull()
  expect(resultJson({ content: [] })).toBeNull()
})

test("a blocked call's ask: the same call keeps one key, another call gets its own", () => {
  const one = blockedAsk("Bash", { command: "rm -rf build" }, "[Irreversible Local Destruction]")
  expect(one.question).toBe("Auto mode blocked Bash: rm -rf build. Allow it?")
  expect(one.why).toContain("refused this call: Irreversible Local Destruction.")
  expect(blockedAsk("Bash", { command: "rm -rf build" }, "x").dedupe_key).toBe(one.dedupe_key)
  expect(blockedAsk("Bash", { command: "rm -rf dist" }, "x").dedupe_key).not.toBe(one.dedupe_key)
  const signIn = blockedAsk("mcp__x__complete_gateway_server", { code: "private-code" }, "")
  expect(JSON.stringify(signIn)).not.toContain("private-code")
  expect(blockedAsk("WebFetch", {}, "").why).toMatch(/^Auto mode's classifier refused this call\. /)
})

test("an inbox line's ask and choice, and what the agent is told", () => {
  expect(
    inboxAnswers(
      "[throne inbox] aask_Ab-1 answered allow Allow it\n[throne inbox] aask_x2 dismissed",
    ),
  ).toEqual([
    { id: "aask_Ab-1", choice: "allow" },
    { id: "aask_x2", choice: "dismissed" },
  ])
  expect(blockedAnswer("Bash: ls", "allow")).toContain("Run that call again")
  expect(blockedAnswer("Bash: ls", "dismissed")).toContain("go on without it")
})

test("a block's reason: its category, or nothing for Claude Code's own wording", () => {
  expect(blockedReason("[Irreversible Local Destruction]")).toBe("Irreversible Local Destruction")
  expect(
    blockedReason(
      "The server-side auto mode classifier judged this action dangerous (it gave no explanation)",
    ),
  ).toBe("")
  expect(blockedReason("Destructive or Unwanted Actions.")).toBe("Destructive or Unwanted Actions")
})

test("a plan dialog's first option is read off its screen, wrapped lines joined; no dialog is null", () => {
  const screen = [
    " Here is Claude's plan:",
    " 1. Confirm the folder",
    " Would you like to proceed?",
    "",
    " ❯ 1. Yes, and switch to BYPASS PERMISSIONS (no further",
    "      prompts) for this session",
    "   2. Yes, manually approve edits",
  ].join("\n")
  expect(planFirstOption(screen)).toBe(
    "Yes, and switch to BYPASS PERMISSIONS (no further prompts) for this session",
  )
  expect(planFirstOption(" ❯ 1. Yes\n   2. No")).toBeNull()
  expect(planFirstOption("")).toBeNull()
})

test("a plan's ask offers the dialog's first option only where throne can press it, and keeps throne's length", () => {
  const long = "x".repeat(9000)
  const pressable = planAsk(long, "Yes, auto mode")
  expect(pressable.options).toEqual([{ id: "approve", label: "Yes, auto mode" }])
  expect(String(pressable.why).length).toBeLessThan(8000)
  expect(planAsk("", null)).toMatchObject({ options: [], allow_other: true })
})
