// An agent that left without lasso closing it: its asks leave the Inbox.
import { expect, test } from "bun:test"
import type { Terminal } from "@lasso/protocol"
import { AgentAsks } from "../src/agent-asks.ts"
import { AskOrphans } from "../src/ask-orphans.ts"
import { openStore } from "../src/store.ts"

const terminal = (address: string): Terminal => ({
  address,
  name: null,
  title: "Planning",
  cwd: "/p",
  program: "claude",
  live: true,
  status: { state: "idle", kind: null, msg: null },
  statusMs: null,
  turn: 1,
  labels: { "lasso.kind": "agent" },
  cols: 80,
  rows: 24,
  createdMs: 0,
})

const setup = () => {
  const now = { ms: 1_000_000 }
  const asks = new AgentAsks(openStore(":memory:"), { now: () => now.ms, undoMs: 60_000 })
  const fleet: { terminals: Terminal[] | undefined } = { terminals: [] }
  const sessions = new Map<string, string>()
  const orphans = new AskOrphans({
    asks,
    terminals: () => fleet.terminals,
    session: async (address) => {
      const id = sessions.get(address)
      return id ? { id } : undefined
    },
    now: () => now.ms,
    graceMs: 30_000,
  })
  const file = (address: string, session?: string) =>
    asks.create({ address, title: "Planning", session }, { question: "Which way?" }).ask.id
  const state = (id: string) => asks.openForInbox().some((one) => one.id === id)
  return { now, asks, fleet, sessions, orphans, file, state }
}

test("an ask whose terminal is gone leaves the Inbox after the grace", async () => {
  const s = setup()
  s.fleet.terminals = [terminal("t190")]
  const id = s.file("t190", "sess-a")
  expect(await s.orphans.pass()).toEqual([])

  s.fleet.terminals = []
  expect(await s.orphans.pass()).toEqual([])
  expect(s.state(id)).toBe(true)

  s.now.ms += 30_000
  expect(await s.orphans.pass()).toEqual([id])
  expect(s.state(id)).toBe(false)
})

test("a resumed agent keeps its ask: its session runs in a new terminal", async () => {
  const s = setup()
  const id = s.file("t190", "sess-a")
  s.fleet.terminals = [terminal("t191")]
  s.sessions.set("t191", "sess-a")
  await s.orphans.pass()
  s.now.ms += 60_000
  expect(await s.orphans.pass()).toEqual([])
  expect(s.state(id)).toBe(true)
})

test("only asks carried into a live omp import survive the original terminal", async () => {
  const { asks, file, state } = setup()
  const kept = file("t7", "source")
  const missing = file("t7", "source")
  const orphans = new AskOrphans({
    asks,
    terminals: () => [terminal("t8")],
    session: async () => ({
      id: "omp",
      imported: { session: "source", asks: new Set([kept]) },
    }),
    graceMs: 0,
  })
  expect(await orphans.pass()).toEqual([missing])
  expect(state(kept)).toBe(true)
})

test("a terminal back within the grace is not judged", async () => {
  const s = setup()
  const id = s.file("t190")
  s.fleet.terminals = []
  await s.orphans.pass()
  s.now.ms += 20_000
  s.fleet.terminals = [terminal("t190")]
  await s.orphans.pass()
  s.fleet.terminals = []
  s.now.ms += 20_000
  expect(await s.orphans.pass()).toEqual([])
  expect(s.state(id)).toBe(true)
})

test("nothing is judged while herdr-core is away or another machine is unreachable", async () => {
  const s = setup()
  const local = s.file("t5")
  const remote = s.file("minime/t2")
  s.fleet.terminals = undefined
  await s.orphans.pass()
  s.now.ms += 60_000
  expect(await s.orphans.pass()).toEqual([])

  s.fleet.terminals = [terminal("t9")]
  await s.orphans.pass()
  s.now.ms += 30_000
  expect(await s.orphans.pass()).toEqual([local])
  expect(s.state(remote)).toBe(true)
})

test("an ask with no terminal (claude.ai) is never an orphan", async () => {
  const s = setup()
  const id = s.file("")
  s.fleet.terminals = []
  await s.orphans.pass()
  s.now.ms += 60_000
  expect(await s.orphans.pass()).toEqual([])
  expect(s.state(id)).toBe(true)
})
