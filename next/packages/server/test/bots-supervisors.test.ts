// Transitions the first supervisor did not handle, run against both. Set
// LASSO_TEST_OLD_SUPERVISOR=1 to see the old one fail them.
import { expect, test } from "bun:test"
import { Effect } from "effect"
import { MachineTest } from "@typeonce/effect-machine/testing"
import type { Fleet, Terminal } from "@lasso/protocol"
import { Bots, type Core } from "../src/bots.ts"
import { MachineBots, botMachine } from "../src/bots-machine.ts"
import { openStore } from "../src/store.ts"

const Supervisor = process.env.LASSO_TEST_OLD_SUPERVISOR === "1" ? Bots : MachineBots

const terminal = (address: string, bot: string): Terminal => ({
  address,
  name: null,
  title: "",
  cwd: "/bots/x",
  program: "claude",
  live: true,
  status: null,
  statusMs: null,
  turn: 0,
  labels: { "lasso.kind": "bot", "lasso.bot": bot },
  cols: 80,
  rows: 24,
  createdMs: 0,
})

function world() {
  let clock = 1_000_000
  let fail = false
  let next = 1
  let gate: Promise<void> | null = null
  const terminals: Array<Terminal> = []
  const runs: Array<Record<string, unknown>> = []
  const core: Core = {
    connected: () => true,
    fleet: (): Fleet => ({ core: "test", connected: true, terminals }),
    run: async (params) => {
      runs.push(params)
      if (gate) await gate
      if (fail) throw new Error("cannot start")
      const address = `t${next++}`
      terminals.push(
        terminal(address, (params.labels as Record<string, string>)["lasso.bot"] ?? ""),
      )
      return { address }
    },
    kill: async (address) => {
      const index = terminals.findIndex((one) => one.address === address)
      if (index >= 0) terminals.splice(index, 1)
    },
    read: async () => "",
    keys: async () => {},
    sandbox: async (bot) => `lasso-bot-${bot.name}`,
    mod: async () => null,
    resolve: async () => ({}),
  }
  const bots = new Supervisor(openStore(":memory:"), core, () => clock, 5)
  return {
    bots,
    runs,
    terminals,
    advance: (ms: number) => (clock += ms),
    setFail: (value: boolean) => (fail = value),
    hold: () => {
      let open = () => {}
      gate = new Promise((resolve) => (open = resolve))
      return () => {
        gate = null
        open()
      }
    },
    crash: () => terminals.splice(0),
  }
}

const resumes = (run: Record<string, unknown> | undefined) =>
  ((run?.argv ?? []) as ReadonlyArray<string>).includes("--continue")

test("a resume that dies at once starts fresh even once the backoff is past the window", async () => {
  const w = world()
  w.bots.save({ name: "jess", folder: "/bots/jess" })
  await w.bots.tick()
  w.advance(120_000)
  await w.bots.tick()
  // herdr-core refuses a few starts, so the backoff grows past 20 s.
  w.setFail(true)
  w.crash()
  for (let pass = 0; pass < 6; pass++) {
    await w.bots.tick()
    w.advance(64_000)
  }
  w.setFail(false)
  // Now every resume dies at once: there is no conversation left.
  for (let pass = 0; pass < 6; pass++) {
    await w.bots.tick()
    w.crash()
    // Seen gone on the next pass, five seconds later.
    w.advance(5_000)
    await w.bots.tick()
    w.advance(64_000)
  }
  const after = w.runs.slice(7)
  expect(after.length).toBeGreaterThan(2)
  expect(after.some((run) => !resumes(run))).toBe(true)
})

test("a bot stopped while its launch is on its way does not stay up", async () => {
  const w = world()
  w.bots.save({ name: "jess", folder: "/bots/jess" })
  const open = w.hold()
  const pass = w.bots.tick()
  await new Promise((resolve) => setTimeout(resolve, 5))
  await w.bots.stop("jess")
  open()
  await pass
  await w.bots.tick()
  expect(w.terminals.length).toBe(0)
})

test("a start by hand while the supervisor is launching starts the bot once", async () => {
  const w = world()
  w.bots.save({ name: "jess", folder: "/bots/jess" })
  const open = w.hold()
  const pass = w.bots.tick()
  await new Promise((resolve) => setTimeout(resolve, 5))
  const started = w.bots.start("jess")
  await new Promise((resolve) => setTimeout(resolve, 5))
  open()
  await Promise.all([pass, started])
  expect(w.terminals.length).toBe(1)
})

test("the bot machine passes MachineTest.check", async () => {
  const machine = botMachine({
    launch: async () => ({ address: "t1", resumed: true, channels: true }),
    running: () => true,
    read: async () => "",
    enter: async () => {},
    kill: async () => {},
    settle: 5,
  })
  const report = await Effect.runPromise(MachineTest.check(machine))
  if (!report.ok) console.log(MachineTest.formatCheckReport(report))
  console.log(
    "check:",
    report.exploration,
    report.findings.map((one) => `${one.severity ?? ""} ${one.law}`),
  )
  expect(report.ok).toBe(true)
})
