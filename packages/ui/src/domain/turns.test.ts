import { describe, expect, it } from "vitest"
import type { ChatEvent } from "./transcript.ts"
import {
  commandHead,
  countsOf,
  partialInput,
  pendingPlan,
  planOf,
  runLine,
  toolLabel,
  turnsOf,
  workLine,
} from "./turns.ts"

const tool = (name: string, input: Record<string, unknown>, rest: Partial<ChatEvent> = {}) =>
  ({
    kind: "tool",
    name,
    target: String(input.file_path ?? input.command ?? input.pattern ?? ""),
    input: JSON.stringify(input),
    output: "ok",
    done: true,
    ...rest,
  }) as ChatEvent

describe("a session as turns", () => {
  it("keeps a command and its answer in sight after the reply, folding neither", () => {
    const [turn] = turnsOf([
      { kind: "user", text: "Say ready" },
      { kind: "text", text: "Ready." },
      { kind: "note", text: "/pet list", command: true },
      { kind: "note", text: "Pick one.\n  1  Pebble", command: true },
    ])
    expect(turn!.work).toEqual([])
    expect(turn!.answer.map(({ event }) => event.text)).toEqual(["Ready."])
    expect(turn!.after.map(({ event }) => event.text)).toEqual([
      "/pet list",
      "Pick one.\n  1  Pebble",
    ])
  })

  it("heads each turn with what was asked, folds the work, and ends on the answer", () => {
    const turns = turnsOf([
      { kind: "user", text: "Fix the login", at: 0 },
      { kind: "text", text: "Looking at the form.", at: 1000 },
      tool("Read", { file_path: "/w/src/login.ts" }, { at: 2000 }),
      tool("Bash", { command: "cd /w && bun test" }, { at: 3000 }),
      { kind: "text", text: "Fixed: the form posts to /api/login now.", at: 192_000 },
      { kind: "turnEnd", files: [{ path: "src/login.ts", added: 3, removed: 1 }] },
      { kind: "user", text: "Thanks" },
      { kind: "text", text: "Any time." },
    ])
    expect(turns).toHaveLength(2)
    const [first, second] = turns
    expect(first!.prompt?.text).toBe("Fix the login")
    expect(first!.work.map(({ event }) => event.kind)).toEqual(["text", "tool", "tool"])
    expect(first!.answer.map(({ event }) => event.text)).toEqual([
      "Fixed: the form posts to /api/login now.",
    ])
    expect(first!.after.map(({ event }) => event.kind)).toEqual(["turnEnd"])
    expect(workLine(first!, false)).toBe("Worked for 3m 12s · read 1 file, ran 1 command")
    // A turn with no work is all answer.
    expect(second!.work).toEqual([])
    expect(second!.answer.map(({ event }) => event.text)).toEqual(["Any time."])
  })

  it("output written before a last tool call reads in full, not folded as narration", () => {
    const design = "Here are the screens.\n\n```\n+------+\n| 9:41 |\n+------+\n```"
    const [turn] = turnsOf([
      { kind: "user", text: "Design the views" },
      { kind: "text", text: "Sketching them now." },
      { kind: "text", text: design },
      tool("mcp__throne__ask_user", { question: "Which next?" }),
      { kind: "text", text: "Waiting on your pick." },
    ])
    expect(turn!.work.map(({ event }) => event.text ?? event.kind)).toEqual([
      "Sketching them now.",
      "tool",
    ])
    expect(turn!.answer.map(({ event }) => event.text)).toEqual([design, "Waiting on your pick."])
  })

  it("a note first on a page read back is its turn's work, not a turn's start", () => {
    const page: ReadonlyArray<ChatEvent> = [
      { kind: "note", text: "Earlier conversation summarized to free context" },
      tool("Bash", { command: "ls" }),
      { kind: "text", text: "Done." },
    ]
    // The session's own first event: the note heads the turn.
    expect(turnsOf(page)[0]!.prompt?.kind).toBe("note")
    // With earlier events still to read, the turn has no start yet, and
    // the same shape it has once the page before arrives.
    const [cut] = turnsOf(page, true)
    expect(cut!.prompt).toBeUndefined()
    expect(cut!.work.map(({ event }) => event.kind)).toEqual(["note", "tool"])
    const [whole] = turnsOf([{ kind: "user", text: "Go" }, ...page], true)
    expect(whole!.prompt?.text).toBe("Go")
    expect(whole!.work.map(({ event }) => event.kind)).toEqual(["note", "tool"])
  })

  it("a running turn says so, and what it is doing now", () => {
    const [turn] = turnsOf([
      { kind: "user", text: "Go", at: 0 },
      { kind: "tool", name: "Bash", target: "cd /w && npm run build", input: "{}", at: 1000 },
    ])
    expect(workLine(turn!, true, 100_000)).toBe("Working 1m 40s · ran 1 command")
  })
})

describe("a tool call as a row", () => {
  it("names a question once, live and after the answer is recorded", () => {
    expect(toolLabel({ kind: "tool", name: "ask" })).toMatchObject({
      verb: "Asking",
      target: "a question",
      context: "",
    })
    expect(toolLabel(tool("AskUserQuestion", {}))).toMatchObject({
      verb: "Asked",
      target: "a question",
      context: "",
    })
  })

  it("says what it did by state, the target first and its context quieter", () => {
    expect(
      toolLabel(tool("Read", { file_path: "/w/src/a/login.ts", offset: 10, limit: 20 })),
    ).toMatchObject({
      kind: "read",
      verb: "Read",
      target: "login.ts",
      context: "/w/src/a",
      detail: "lines 10–29",
    })
    expect(
      toolLabel(tool("Bash", { command: "cd ~/scratch/x && cd ui && sed -n 1,200p a.ts" })),
    ).toMatchObject({ kind: "command", verb: "Ran", target: "sed -n 1,200p a.ts" })
    expect(
      toolLabel({ kind: "tool", name: "Bash", target: "ls", input: '{"command":"ls"}' }),
    ).toMatchObject({ verb: "Running", running: true })
    expect(
      toolLabel(
        tool("Edit", { file_path: "/w/a.ts" }, { failed: true, summary: "failed: no match" }),
      ),
    ).toMatchObject({ verb: "Tried to edit", failed: true })
    expect(toolLabel(tool("mcp__throne__list_agents", {}))).toMatchObject({
      kind: "mcp",
      target: "list_agents",
      context: "throne",
    })
    expect(toolLabel(tool("Skill", { skill: "wrap", args: "minor" }))).toMatchObject({
      kind: "skill",
      verb: "Used skill",
      target: "wrap",
      context: "",
      detail: "minor",
    })
    expect(countsOf([tool("Skill", { skill: "wrap" })])).toEqual(["used skill wrap"])
    expect(
      runLine([
        tool("Skill", { skill: "wrap" }),
        tool("Bash", { command: "a" }),
        tool("Skill", { skill: "run" }),
        tool("Skill", { skill: "wrap" }),
      ]),
    ).toBe("Used skills wrap, run · Ran 1 command")
  })

  it("a run of calls reads as counts by kind", () => {
    const run = [
      tool("Bash", { command: "a" }),
      tool("Bash", { command: "b" }),
      tool("Read", { file_path: "/x" }),
      tool("Edit", { file_path: "/y" }),
    ]
    expect(countsOf(run)).toEqual(["ran 2 commands", "read 1 file", "edited 1 file"])
    expect(runLine(run)).toBe("Ran 2 commands · Read 1 file · Edited 1 file")
    expect(commandHead('cd "/a b" ; cd c && git status')).toBe("git status")
  })
})

describe("a message sent while the agent worked", () => {
  it("starts its own turn, its reply read in full above the work that goes on", () => {
    const turns = turnsOf([
      { kind: "user", text: "Build it" },
      tool("Bash", { command: "a" }),
      { kind: "user", text: "document it in the README", midTurn: true },
      { kind: "text", text: "Agreed. Adding a README section." },
      tool("Bash", { command: "b" }),
      { kind: "text", text: "Done." },
    ])
    expect(turns).toHaveLength(2)
    const second = turns[1]!
    expect(second.prompt?.text).toBe("document it in the README")
    expect(second.lead.map(({ event }) => event.text)).toEqual(["Agreed. Adding a README section."])
    expect(second.work.map(({ event }) => event.kind)).toEqual(["tool"])
    expect(second.answer.map(({ event }) => event.text)).toEqual(["Done."])
  })

  it("a reply of text alone is the turn's answer, and a typed turn has no lead", () => {
    const [alone] = turnsOf([
      { kind: "user", text: "status?", midTurn: true },
      { kind: "text", text: "Halfway." },
    ])
    expect(alone!.lead).toEqual([])
    expect(alone!.answer.map(({ event }) => event.text)).toEqual(["Halfway."])
    const [typed] = turnsOf([
      { kind: "user", text: "Fix it" },
      { kind: "text", text: "Looking." },
      tool("Bash", { command: "a" }),
    ])
    expect(typed!.lead).toEqual([])
  })
})

describe("partialInput", () => {
  it("reads a streaming command as far as it has come", () => {
    const at = (raw: string) => {
      const input = partialInput(raw)
      return input === undefined ? undefined : (JSON.parse(input) as Record<string, unknown>)
    }
    expect(at('{"command": "cd /x && git fet')).toEqual({ command: "cd /x && git fet" })
    expect(at('{"command": "ls", "descr')).toEqual({ command: "ls" })
    expect(at('{"command": "ls", "description":')).toEqual({ command: "ls" })
    expect(at('{"command": "echo \\')).toEqual({ command: "echo \\" })
    expect(at('{"edits": [{"old": "a"')).toEqual({ edits: [{ old: "a" }] })
    expect(at('{"comm')).toBeUndefined()
    expect(at("")).toBeUndefined()
  })

  it("gives a streaming Bash call its row, not its JSON", () => {
    const label = toolLabel({
      kind: "tool",
      name: "Bash",
      input: partialInput('{"command": "cd /a && git fetch -q origin'),
    } as ChatEvent)
    expect(label.verb).toBe("Running")
    expect(label.target).toBe("git fetch -q origin")
  })
})

describe("a plan put to the person", () => {
  // A call its dialog still holds: no result yet.
  const waiting = (input: Record<string, unknown>): ChatEvent => ({
    kind: "tool",
    name: "ExitPlanMode",
    input: JSON.stringify(input),
  })
  const asked = waiting({ plan: "# Ship it\n\n1. Build" })

  it("reads the plan of an ExitPlanMode call and names it as a plan", () => {
    expect(planOf(asked)).toBe("# Ship it\n\n1. Build")
    expect(planOf(tool("Bash", { command: "ls" }))).toBeUndefined()
    expect(toolLabel(asked)).toMatchObject({ verb: "Presenting", target: "a plan" })
  })

  it("is pending only while its call awaits an answer", () => {
    expect(pendingPlan([tool("Bash", { command: "ls" }), asked])).toBe("# Ship it\n\n1. Build")
    expect(pendingPlan([tool("ExitPlanMode", { plan: "old" })])).toBeUndefined()
    // An answered newer call hides an older unanswered one.
    expect(pendingPlan([asked, tool("ExitPlanMode", { plan: "new" })])).toBeUndefined()
    expect(pendingPlan([waiting({})])).toBeUndefined()
  })
})
