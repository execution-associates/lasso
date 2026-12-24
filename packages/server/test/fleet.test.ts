import { expect, test } from "bun:test"
import { FleetWatch } from "../src/fleet.ts"

const event = (seq: number, type: string, terminal: string, data: unknown) =>
  `${JSON.stringify({ jsonrpc: "2.0", method: "event", params: { seq, type, terminal, data } })}\n`

const record = (address: string, more: Record<string, unknown> = {}) => ({
  address,
  state: "live",
  created_ms: 1,
  cols: 80,
  rows: 24,
  labels: {},
  turn: 0,
  ...more,
})

const watch = () => {
  const fleet = new FleetWatch()
  fleet.replace(10, [record("t1")])
  return fleet
}
const one = (fleet: FleetWatch, address = "t1") =>
  fleet.snapshot().terminals.find((terminal) => terminal.address === address)

test("created adds, removed drops, and lines may arrive split anywhere", () => {
  const fleet = watch()
  const line = event(11, "created", "t2", record("t2", { created_ms: 2 }))
  fleet.feed(line.slice(0, 20))
  expect(one(fleet, "t2")).toBeUndefined()
  fleet.feed(line.slice(20))
  expect(fleet.snapshot().terminals.map((terminal) => terminal.address)).toEqual(["t1", "t2"])
  fleet.feed(event(12, "removed", "t1", {}))
  expect(one(fleet)).toBeUndefined()
})

test("a status report sets the status and stamps when", () => {
  const fleet = watch()
  fleet.feed(
    event(11, "status", "t1", {
      status: { state: "blocked", kind: "question", msg: "answer: A? (x · y)" },
      records: {},
      reported: true,
    }),
  )
  const terminal = one(fleet)
  expect(terminal?.status).toEqual({
    state: "blocked",
    kind: "question",
    msg: "answer: A? (x · y)",
  })
  expect(terminal?.statusMs).toBeGreaterThan(0)
})

test("when the status changed is herdr-core's: its record's status_ms, kept while the word stays", () => {
  const fleet = new FleetWatch()
  fleet.replace(10, [
    record("t1", { status: { state: "working", msg: "Reading" }, status_ms: 1234 }),
  ])
  expect(one(fleet)?.statusMs).toBe(1234)
  // A new message under the same word is no change of status.
  fleet.feed(
    event(11, "status", "t1", { status: { state: "working", msg: "Editing" }, records: {} }),
  )
  expect(one(fleet)).toMatchObject({ statusMs: 1234, status: { msg: "Editing" } })
  // An event that carries herdr-core's own stamp is taken as it is.
  fleet.feed(event(12, "status", "t1", { status: { state: "done", msg: null }, status_ms: 5678 }))
  expect(one(fleet)?.statusMs).toBe(5678)
  // Without one, a new word is stamped when it arrived.
  fleet.feed(event(13, "status", "t1", { status: { state: "idle" }, records: {} }))
  expect(one(fleet)?.statusMs).toBeGreaterThan(5678)
})

test("a turn's ending word never replaces the terminal's state", () => {
  const fleet = watch()
  fleet.feed(event(11, "turn", "t1", { turn: 3, state: "blocked" }))
  expect(one(fleet)).toMatchObject({ live: true, turn: 3 })
})

test("finished ends it, and an event at or below the snapshot's seq is ignored", () => {
  const fleet = watch()
  fleet.feed(event(10, "removed", "t1", {}))
  expect(one(fleet)?.live).toBe(true)
  fleet.feed(event(11, "finished", "t1", { reason: "exited", exit_code: 0 }))
  expect(one(fleet)).toMatchObject({ live: false, program: null })
})

test("foreground, title, size and labels replace their part of the record", () => {
  const fleet = watch()
  fleet.feed(event(11, "foreground", "t1", { name: "claude", cwd: "/work" }))
  fleet.feed(event(12, "title", "t1", { title: "Fix the thing" }))
  fleet.feed(event(13, "size", "t1", { cols: 120, rows: 40 }))
  fleet.feed(event(14, "labels", "t1", { labels: { "throne.kind": "agent" } }))
  expect(one(fleet)).toMatchObject({
    program: "claude",
    cwd: "/work",
    title: "Fix the thing",
    cols: 120,
    rows: 40,
    labels: { "throne.kind": "agent" },
  })
})

test("missed starts over from its snapshot", () => {
  const fleet = watch()
  fleet.feed(
    `${JSON.stringify({ method: "missed", params: { seq: 50, terminals: [record("t9")] } })}\n`,
  )
  expect(fleet.snapshot().terminals.map((terminal) => terminal.address)).toEqual(["t9"])
  fleet.feed(event(50, "removed", "t9", {}))
  expect(one(fleet, "t9")).toBeDefined()
})

test("a permission dialog read off the screen rides its status, and only that status", () => {
  const fleet = watch()
  fleet.feed(
    event(11, "status", "t1", {
      status: { state: "blocked", kind: "permission", msg: "permission prompt" },
      records: {},
      reported: true,
    }),
  )
  const since = one(fleet)?.statusMs ?? null
  const dialog = { title: "Bash command", body: "ls -la", question: "Do you want to proceed?" }
  fleet.describe("t1", "permission prompt", since, dialog)
  expect(one(fleet)?.status?.permission).toEqual(dialog)
  // A read about another status, come back late, leaves the dialog shown as it is.
  fleet.describe("t1", "permission prompt", (since ?? 0) - 1, { ...dialog, body: "rm -rf build" })
  fleet.describe("t1", "approve Bash: ls", since, { ...dialog, body: "rm -rf build" })
  expect(one(fleet)?.status?.permission).toEqual(dialog)
  // A newer read of the same status replaces it: the next dialog came up under it.
  const next = { ...dialog, body: "git push" }
  fleet.describe("t1", "permission prompt", since, next)
  expect(one(fleet)?.status?.permission).toEqual(next)
})
