import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createTestApp } from "../vendor/tui/dist/index.js"
import { type Answer, promptApp, type Question, readQuestions, recordAnswers } from "../src/ask.ts"

function asked(question: Question) {
  const given: Answer[] = []
  const app = createTestApp({ columns: 50, ...promptApp(question, (answer) => given.push(answer)) })
  return { app, given }
}

test("a text question checks its pattern and says the hint until the answer fits", () => {
  const { app, given } = asked({
    id: "branch",
    type: "text",
    message: "Branch",
    pattern: "^[a-z-]+$",
    hint: "lowercase and dashes",
  })
  app.type("Fix It")
  app.press("enter")
  expect(app.screen().join("\n")).toContain("lowercase and dashes")
  expect(given).toEqual([])
  for (let index = 0; index < 6; index++) {
    app.press("backspace")
  }
  app.type("fix-it")
  app.press("enter")
  expect(given).toEqual(["fix-it"])
})

test("select, multiselect and confirm answer with values; Escape cancels with null", () => {
  const pick = asked({ id: "env", type: "select", message: "Where", items: ["staging", "prod"] })
  pick.app.press("down")
  pick.app.press("enter")
  expect(pick.given).toEqual(["prod"])

  const many = asked({
    id: "regions",
    type: "multiselect",
    message: "Regions",
    items: [{ value: "iad1", label: "Virginia" }, "sfo1"],
    default: ["sfo1"],
  })
  many.app.press("space")
  many.app.press("enter")
  expect(many.given).toEqual([["iad1", "sfo1"]])

  const sure = asked({ id: "go", type: "confirm", message: "Go?", default: true })
  sure.app.press("enter")
  expect(sure.given).toEqual([true])

  const gone = asked({ id: "name", type: "text", message: "Name" })
  gone.app.press("escape")
  expect(gone.given).toEqual([null])
})

test("readQuestions takes a well-formed set and refuses anything else", () => {
  const dir = mkdtempSync(join(tmpdir(), "pane-ask-"))
  const path = join(dir, "questions.json")
  writeFileSync(
    path,
    JSON.stringify({ id: "s1", questions: [{ id: "a", type: "confirm", message: "A?" }] }),
  )
  expect(readQuestions(path).id).toBe("s1")
  writeFileSync(path, JSON.stringify({ questions: [] }))
  expect(() => readQuestions(path)).toThrow("{id, questions")
  writeFileSync(
    path,
    JSON.stringify({ id: "s2", questions: [{ id: "a", type: "slider", message: "A" }] }),
  )
  expect(() => readQuestions(path)).toThrow("unknown question type: slider")
  writeFileSync(path, '{"id": "s3", "questions": [')
  expect(() => readQuestions(path)).toThrow()
})

test("each answer set is one JSON line in answers.jsonl", () => {
  const dir = mkdtempSync(join(tmpdir(), "pane-ask-"))
  const path = join(dir, "answers.jsonl")
  recordAnswers(path, { set: "s1", values: { a: true }, cancelled: false, at: "t1" })
  recordAnswers(path, { set: "s2", values: {}, cancelled: true, at: "t2" })
  const lines = readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
  expect(lines.map((line) => [line.set, line.cancelled])).toEqual([
    ["s1", false],
    ["s2", true],
  ])
})
