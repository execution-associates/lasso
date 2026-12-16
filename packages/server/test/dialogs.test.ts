import { expect, test } from "bun:test"
import {
  answerDialog,
  answerInWords,
  answerPermission,
  checkAnswers,
  DialogError,
  denyRow,
  ownRowTicked,
  permissionDialog,
} from "../src/dialogs.ts"

/** Records what was pressed and pasted; the screen is what the test says. */
function terminal(screens: Array<string> = []) {
  const done: Array<string> = []
  return {
    done,
    deps: {
      keys: async (key: string) => void done.push(key),
      paste: async (text: string) => void done.push(`paste:${text}`),
      screen: async () => screens.shift() ?? "",
      sleep: async () => {},
    },
  }
}

const color = {
  header: "Color",
  text: "Which color?",
  options: ["Red", "Green", "Blue"],
  multi: false,
}
const fruit = {
  header: "Fruits",
  text: "Which fruits?",
  options: ["Apple", "Pear", "Plum"],
  multi: true,
}

test("a single select is its option's number, and moves on", async () => {
  const t = terminal()
  await answerDialog(t.deps, [color], [["Green"]])
  expect(t.done).toEqual(["2"])
})

test("several questions: numbers, Right after a multi select's ticks, then Submit on the review", async () => {
  const t = terminal()
  await answerDialog(t.deps, [color, fruit], [["Green"], ["Apple", "Plum"]])
  expect(t.done).toEqual(["2", "1", "3", "right", "1"])
})

test("own words: the field's number then the words for a single select", async () => {
  const t = terminal()
  await answerDialog(t.deps, [color, color], [["Zoë the Great"], ["Red"]])
  expect(t.done).toEqual(["4", "paste:Zoë the Great", "1", "1"])
})

test("own words in a multi select: moved to, pasted, ticked again when Enter unticked it, then Next", async () => {
  const unticked = "  3. [ ] Plum\n❯ 4. [ ] delta words\n     Next"
  const t = terminal([unticked])
  await answerDialog(t.deps, [fruit], [["Pear", "delta words"]])
  expect(t.done).toEqual(["2", "down", "down", "paste:delta words", "enter", "tab", "enter", "1"])
  const ticked = terminal(["❯ 4. [✔] delta words"])
  await answerDialog(ticked.deps, [fruit], [["delta words"]])
  expect(ticked.done).toEqual(["down", "down", "down", "paste:delta words", "tab", "enter", "1"])
  expect(ownRowTicked("❯ 4. [✔] x", 4)).toBe(true)
})

test("answers that do not fit the dialog are refused before any key", () => {
  expect(() => checkAnswers([color], [])).toThrow(DialogError)
  expect(() => checkAnswers([color], [["Red", "Blue"]])).toThrow("takes one answer")
  expect(() => checkAnswers([fruit], [["a", "b"]])).toThrow("one answer in words")
  expect(() => checkAnswers([color], [[" "]])).toThrow("has no answer")
  expect(() => checkAnswers([color], [["two\nlines"]])).toThrow("one line")
})

test("own words for a one-question dialog, and a permission's Yes and No", async () => {
  const t = terminal()
  await answerInWords(t.deps, 2, " Zoë ")
  expect(t.done).toEqual(["3", "paste:Zoë"])
  await expect(answerInWords(t.deps, 2, "")).rejects.toThrow(DialogError)

  const screen = " Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and always allow\n   4. No\n"
  expect(denyRow(screen)).toBe("4")
  const allow = terminal()
  await answerPermission(allow.deps, true)
  expect(allow.done).toEqual(["1"])
  const deny = terminal([screen])
  await answerPermission(deny.deps, false)
  expect(deny.done).toEqual(["4"])
  const unknown = terminal(["something else"])
  await answerPermission(unknown.deps, false)
  expect(unknown.done).toEqual(["esc"])
})

test("a transcript's questions count only when herdr-core's status names their first", async () => {
  const { asksOnScreen } = await import("../src/api-terminals.ts")
  expect(asksOnScreen("answer: Which one? (A · B)", "Which one?")).toBe(true)
  // Options with parentheses defeat the parse, not the match on the question.
  expect(asksOnScreen("answer: Which one? (A (fast) · B)", "Which one?")).toBe(true)
  expect(asksOnScreen("answer: Which one? (A · B)", "Another?")).toBe(false)
  // No message names no question: the transcript does not supply the dialog.
  expect(asksOnScreen("", "Which one?")).toBe(false)
})

// Screens as Claude Code 2.1.348 drew them.
const bashDialog = [
  "● Agent(Run ls -la)",
  "  ⎿  Backgrounded agent (↓ to manage · ctrl+o to expand)",
  "────────────────────────────────────────────────────────────",
  " Bash command · from the general-purpose agent                         ",
  "",
  "   List all files in the perm-dialog directory",
  "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
  "   ls -la",
  "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
  " Rule Bash from command line arguments says to ask.",
  " /permissions to update rules",
  "",
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. No",
  "",
  " tab to amend · ctrl+x ctrl+k twice to stop background agents · esc to cancel",
].join("\n")

test("a permission dialog is read off its screen: what asks, what it would do, its question", () => {
  expect(permissionDialog(bashDialog)).toEqual({
    title: "Bash command · from the general-purpose agent",
    body: "  List all files in the perm-dialog directory\n  ls -la\nRule Bash from command line arguments says to ask.",
    question: "Do you want to proceed?",
  })
})

test("a file's dialog and a fetch's dialog keep their own question and fields", () => {
  const write = [
    "────────────────────────────────────────────────────────────",
    " Create file",
    " notes.txt",
    "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
    "  1 hello",
    "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
    " Do you want to create notes.txt?",
    " ❯ 1. Yes",
    "   3. No",
  ].join("\n")
  expect(permissionDialog(write)).toEqual({
    title: "Create file",
    body: "notes.txt\n 1 hello",
    question: "Do you want to create notes.txt?",
  })
  const fetch = [
    "────────────────────────────────────────────────────────────",
    " Fetch · from the web-fetch agent",
    " Claude wants to fetch content from example.com",
    "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
    " url: https://example.com/",
    " │ prompt: What is the title?",
    "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
    " Do you want to allow Claude to fetch this content?",
    " ❯ 1. Yes",
  ].join("\n")
  expect(permissionDialog(fetch)?.body).toBe(
    "Claude wants to fetch content from example.com\nurl: https://example.com/\nprompt: What is the title?",
  )
})

test("a screen without a permission dialog reads as none", () => {
  expect(
    permissionDialog(
      "● Done.\n────────────────────────────────────────────────────────────\n❯ \n────────────────────────────────────────────────────────────",
    ),
  ).toBeUndefined()
  expect(permissionDialog("Do you want to proceed?")).toBeUndefined()
  // A question in the chat, under a Markdown rule, has no numbered options below it.
  const chat = [
    "─".repeat(40),
    "● Fixed it.",
    "  Would you like me to also update the tests?",
    "",
    "❯ ",
  ]
  expect(permissionDialog(chat.join("\n"))).toBeUndefined()
})
