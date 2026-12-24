import type { Terminal } from "./fleet.ts"

/** A live, quiet terminal for tests; pass what the test is about. */
export const terminal = (address: string, fields: Partial<Terminal> = {}): Terminal => ({
  address,
  name: address,
  title: "",
  cwd: "/work/app",
  program: "claude",
  live: true,
  status: null,
  statusMs: null,
  turn: 0,
  labels: {},
  cols: 120,
  rows: 40,
  createdMs: 0,
  ...fields,
})

export const blocked = (address: string, statusMs: number, msg: string | null = null): Terminal =>
  terminal(address, {
    status: { state: "blocked", kind: msg === null ? "permission" : "question", msg },
    statusMs,
  })

export const done = (address: string, statusMs: number, fields: Partial<Terminal> = {}): Terminal =>
  terminal(address, {
    status: { state: "done", kind: null, msg: "All green." },
    statusMs,
    turn: 1,
    ...fields,
  })

export const working = (address: string): Terminal =>
  terminal(address, { status: { state: "working", kind: null, msg: null }, statusMs: 1 })

/** A terminal throne started. */
export const thrones = { "throne.kind": "agent" }

/** A bot's terminal: `from`, or a quiet one, labelled as throne labels a bot's. */
export const bot = (
  name: string,
  address: string,
  from: Terminal = terminal(address),
): Terminal => ({
  ...from,
  address,
  name,
  labels: { "throne.kind": "bot", "throne.bot": name },
})
