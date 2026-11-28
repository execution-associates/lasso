// Run with: claude plugin test next/mod
import { describe, expect, test } from "claude-code/testing"
import {
  REPLY_CHECK,
  SKILLS_NOTE,
  SKILLS_NOTE_ID,
  checkReply,
  freshReplyCheck,
  noteApplies,
  withNote,
} from "./skillsnote"

const routed = (id: string) => id.includes("/")
const BASE = [
  { id: "intro", text: "i", scope: "shared" as const },
  { id: "env", text: "e", scope: "session" as const },
]

describe("the skills note", () => {
  test("it applies to a gateway model, and to any prompt while the main loop's turn is on one", () => {
    expect(noteApplies("deepseek/v4-flash", "", routed)).toBe(true)
    expect(noteApplies("claude-fable-5-2", "", routed)).toBe(false)
    expect(noteApplies("claude-fable-5-2", "claude-fable-5-2", routed)).toBe(false)
    // a Claude session whose turn fell back to a gateway model
    expect(noteApplies("claude-fable-5-2", "deepseek/v4-flash", routed)).toBe(true)
  })
  test("it is one session section, appended last, never twice; absent when it does not apply", () => {
    const on = withNote(BASE, true)
    expect(on.map((s) => s.id)).toEqual(["intro", "env", SKILLS_NOTE_ID])
    expect(on.at(-1)).toEqual({ id: SKILLS_NOTE_ID, text: SKILLS_NOTE, scope: "session" })
    expect(withNote(on, true).map((s) => s.id)).toEqual(["intro", "env", SKILLS_NOTE_ID])
    expect(withNote(BASE, false)).toEqual(BASE)
    expect(withNote(on, false)).toEqual(BASE)
  })
  test("its words: skills whose description covers the task, before the first reply, and no model named", () => {
    expect(SKILLS_NOTE).toContain("whose description covers what you are about to do")
    expect(SKILLS_NOTE).toContain("When none covers it, go ahead without one")
    expect(SKILLS_NOTE).toContain("before your first reply")
    expect(SKILLS_NOTE).not.toMatch(/claude|anthropic|deepseek|model/i)
    expect(SKILLS_NOTE.length).toBeLessThan(400)
  })
})

describe("the first-reply check", () => {
  test("a gateway model's first reply is refused once, and the retry goes through", () => {
    const s = freshReplyCheck()
    expect(checkReply(s, "mcp__lasso-chat__reply", true)).toBe(REPLY_CHECK)
    expect(checkReply(s, "mcp__lasso-chat__reply", true)).toBe(null)
    expect(checkReply(s, "mcp__lasso-chat__reply", true)).toBe(null)
  })
  test("a skill loaded first lets the first reply through", () => {
    const s = freshReplyCheck()
    expect(checkReply(s, "Skill", true)).toBe(null)
    expect(checkReply(s, "mcp__lasso-chat__reply", true)).toBe(null)
  })
  test("a Claude model and other tools are never refused", () => {
    const s = freshReplyCheck()
    expect(checkReply(s, "mcp__lasso-chat__reply", false)).toBe(null)
    expect(checkReply(s, "mcp__lasso-chat__ask", true)).toBe(null)
    expect(checkReply(s, "Bash", true)).toBe(null)
    expect(s.checked).toBe(false)
  })
})
