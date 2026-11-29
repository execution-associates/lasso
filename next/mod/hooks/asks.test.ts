// Run with: claude plugin test next/mod
import { expect, test } from "claude-code/testing"
import {
  ASKS_NOTE,
  ASKS_NOTE_ID,
  ASK_TOOLS,
  answerText,
  askId,
  dialogAsks,
  dialogResult,
  permissionQuestion,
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
  expect(ASKS_NOTE).toContain("lasso-ask-wait <ask_id>")
  expect(ASKS_NOTE).toContain("lasso-ask-wait --label <label>")
  expect(ASKS_NOTE).toContain("labels")
})

test("a dialog's questions become asks labelled question, and lasso's answers its result", () => {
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
  const asks = dialogAsks(questions)!
  expect(asks[0]).toEqual({
    question: "Which db?",
    why: "Postgres: the usual",
    options: [
      { id: "o1", label: "Postgres" },
      { id: "o2", label: "SQLite" },
    ],
    allow_other: true,
    labels: ["question", "q1-of-2"],
  })
  expect(asks[1]?.options).toEqual([])
  expect(dialogResult(questions, ["Postgres", "lasso-next"])).toEqual({
    questions,
    answers: { "Which db?": "Postgres", "Name?": "lasso-next" },
  })
  // A multi-select or a number stays in the terminal alone.
  expect(dialogAsks([{ ...questions[0], multiSelect: true }])).toBeNull()
  expect(dialogAsks([{ question: "How many?", kind: "number" }])).toBeNull()
  expect(dialogAsks([])).toBeNull()
})

test("ids, answers and permission prompts as the person reads them", () => {
  expect(askId("aask_AbC-12_x")).toBe("aask_AbC-12_x")
  expect(askId("../x")).toBeNull()
  expect(answerText({ state: "answered", text: "Yes" })).toBe("Yes")
  expect(answerText({ state: "dismissed", text: null })).toBeNull()
  expect(permissionQuestion("Bash", { command: "rm -rf  build" })).toBe("Allow Bash: rm -rf build?")
  expect(permissionQuestion("WebFetch", {})).toBe("Allow WebFetch?")
})

test("a session outside lasso's terminals is called by its folder and machine; a connector's answer is its JSON", () => {
  expect(sessionTitle("/home/t/src/site", "box.example.test\n")).toBe("Claude Code in site on box")
  expect(sessionTitle("/", "")).toBe("A Claude Code session")
  expect(sessionTitle("/srv/app", "bad!name")).toBe("Claude Code in app")
  expect(resultJson({ content: [{ type: "text", text: '{"ask_id":"aask_x"}' }] })).toEqual({
    ask_id: "aask_x",
  })
  expect(resultJson({ content: [{ type: "text", text: "refused" }] })).toBeNull()
  expect(resultJson({ content: [] })).toBeNull()
})
