import { expect, test } from "bun:test"
import { AgentExits, startedMs } from "../src/exits.ts"
import type { Session } from "../src/transcript.ts"

const session: Session = { id: "s1", path: "/home/me/.claude/projects/x/s1.jsonl", machine: null }

const record = (more: Record<string, unknown> = {}) => ({
  address: "t1",
  state: "live",
  created_ms: 0,
  pid: 100,
  labels: { "lasso.kind": "agent" },
  turn: 0,
  status: { state: "idle" },
  foreground: { name: "claude", pid: 101 },
  ...more,
})
const shell = { foreground: { name: "bash", pid: 100 }, status: null }

const watch = (found: Session | undefined = session) => {
  const asked: Array<string> = []
  const exits = new AgentExits(
    (address) => {
      asked.push(address)
      return Promise.resolve(found)
    },
    () => startedMs + 1,
  )
  return { exits, asked }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

test("claude gone and its shell in front again is an exit, told once, with the session it ran", async () => {
  const { exits } = watch()
  expect(exits.observe([record()])).toEqual([])
  await settle()
  expect(exits.observe([record(shell)])).toEqual([{ address: "t1", session }])
  expect(exits.observe([record(shell)])).toEqual([])
})

test("a shell that never ran claude, and one found already at its prompt, are left alone", () => {
  const { exits } = watch()
  expect(exits.observe([record(shell)])).toEqual([])
  expect(exits.observe([record({ ...shell, labels: { "lasso.kind": "terminal" } })])).toEqual([])
})

test("only lasso's agents: a bot's claude exiting is not one", () => {
  const { exits } = watch()
  const bot = { labels: { "lasso.kind": "bot" } }
  exits.observe([record(bot)])
  expect(exits.observe([record({ ...bot, ...shell })])).toEqual([])
})

test("a terminal that ended by itself is an exit; a killed one (Close, Mark done) is not", () => {
  const { exits } = watch(undefined)
  const ended = { state: "finished", foreground: null, status: null }
  exits.observe([record()])
  expect(exits.observe([record({ ...ended, reason: "exited", exit_code: 0 })])).toEqual([
    { address: "t1", session: undefined },
  ])
  exits.observe([record({ address: "t2" })])
  expect(exits.observe([record({ address: "t2", ...ended, reason: "killed", signal: 1 })])).toEqual(
    [],
  )
})

test("a claude that died as it started is a failed start, not an exit", () => {
  const exits = new AgentExits(
    () => Promise.resolve(undefined),
    () => startedMs - 1,
  )
  exits.observe([record()])
  expect(exits.observe([record(shell)])).toEqual([])
})

test("something else in front while claude lives, and a restart under another process, are not exits", () => {
  const { exits } = watch()
  exits.observe([record()])
  expect(exits.observe([record({ foreground: { name: "vim", pid: 150 } })])).toEqual([])
  expect(exits.observe([record({ foreground: null })])).toEqual([])
  expect(exits.observe([record({ pid: 200, foreground: { name: "bash", pid: 200 } })])).toEqual([])
})

test("the session is read again when the turn or the status word moves, and the last one found is kept", async () => {
  const { exits, asked } = watch()
  exits.observe([record()])
  exits.observe([record()])
  expect(asked.length).toBe(1)
  exits.observe([record({ status: { state: "working" } })])
  exits.observe([record({ turn: 1 })])
  expect(asked.length).toBe(3)
})
