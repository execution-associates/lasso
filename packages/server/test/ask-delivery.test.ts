// Delivering an Inbox answer to the agent that asked: throne's record of it,
// the pull that cannot drop one, and the push through herdr-core.
import { afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import type { Terminal } from "@throne/protocol"
import { AgentAsks, type Asker, PUSH_PREFIX, lineOf, pushLine } from "../src/agent-asks.ts"
import {
  agentAskTools,
  deliveryOf,
  serveAgentAsks,
  type AgentAskDeps,
} from "../src/agent-asks-http.ts"
import { AskDelivery, type AskSession, fleetMark } from "../src/ask-delivery.ts"
import { HcError } from "../src/hc.ts"
import { memoryStore } from "../src/store.ts"

const dbs: Db[] = []
afterEach(async () => {
  await Promise.all(dbs.splice(0).map((db) => db.close()))
})

const terminal = (address: string, more: Partial<Terminal> = {}): Terminal => ({
  address,
  name: null,
  title: "Sweep old agents",
  cwd: "/p",
  program: "claude",
  live: true,
  status: { state: "idle", kind: null, msg: null },
  statusMs: null,
  turn: 1,
  labels: { "throne.kind": "agent" },
  cols: 80,
  rows: 24,
  createdMs: 0,
  ...more,
})

const SESSION = "aaaaaaaa-1111-2222-3333-444444444444"
const OTHER = "bbbbbbbb-1111-2222-3333-444444444444"
const agent: Asker = { address: "t7", title: "Sweep old agents", session: SESSION }

/** A throne with a fleet it can change, the sessions its terminals run, and what was typed where. */
const setup = async () => {
  const db = await memoryStore()
  dbs.push(db)
  const now = { ms: 1_000_000 }
  const asks = new AgentAsks(db, { now: () => now.ms, undoMs: 60_000, ackMs: 20_000 })
  const world = {
    terminals: [terminal("t7")] as Terminal[],
    sessions: { t7: { id: SESSION } } as Record<string, AskSession | undefined>,
    sent: [] as Array<{ address: string; text: string }>,
    fail: undefined as Error | undefined,
    active: true,
  }
  const delivery = () =>
    new AskDelivery({
      asks,
      terminals: () => world.terminals,
      session: async (address) => world.sessions[address],
      send: async (address, text) => {
        if (world.fail) throw world.fail
        world.sent.push({ address, text })
      },
      active: () => world.active,
      now: () => now.ms,
      delayMs: 0,
      sendMs: 120_000,
    })
  const ask = async (asker: Asker = agent, more: Record<string, unknown> = {}) =>
    (
      await asks.create(asker, {
        question: "Merge?",
        why: "SECRET-WHY",
        options: [{ label: "Yes" }, { label: "No" }],
        ...more,
      })
    ).ask.id
  return { asks, world, delivery, ask, now, db }
}

const http =
  (deps: AgentAskDeps) =>
  async (method: string, path: string, headers = {}) => {
    const request = new Request(`http://throne.test${path}`, { method, headers })
    const response = (await serveAgentAsks(request, new URL(request.url), deps)) as Response
    return { status: response.status, text: await response.text() }
  }

/**
 * Waits out the passes a delivery starts itself. A pass asked for while one of
 * those is pushing leaves the session to it and returns, so it is no barrier.
 */
const settling = (pusher: AskDelivery) => {
  const passes: Array<Promise<void>> = []
  const pass = pusher.pass.bind(pusher)
  pusher.pass = () => {
    const running = pass()
    passes.push(running)
    return running
  }
  return async () => {
    // A kick is a timer of its own: it has fired by the end of this one.
    await Bun.sleep(10)
    await Promise.all(passes)
  }
}

// ---- 1. server-recorded delivery, and the pull that cannot drop an answer

test("an answer settled while no client waits is handed to the next one, and only until it is acknowledged", async () => {
  const { asks, ask, now } = await setup()
  const call = http({ asks, terminals: () => [terminal("t7")] })
  const id = await ask()
  await asks.answer(id, { choice: "yes" })
  // The restart gap: nothing was waiting. A wait that starts later, with no cursor, has it.
  const first = await call("GET", "/api/agent-asks/wait?terminal=t7&undelivered=1&timeout=0")
  expect(first.text).toBe(`${id} answered yes Yes\n# undelivered\n`)
  // Handed over and not yet acknowledged, it is this client's for a while.
  const held = await call("GET", "/api/agent-asks/wait?terminal=t7&undelivered=1&timeout=0")
  expect(held.text).toBe("# undelivered\n")
  // The client died before it acknowledged: the next one is handed it again.
  now.ms += 21_000
  const again = await call("GET", "/api/agent-asks/wait?terminal=t7&undelivered=1&timeout=0")
  expect(again.text).toBe(`${id} answered yes Yes\n# undelivered\n`)
  expect(await asks.deliveryOf(id)).toBeNull()
  const acked = await call("POST", `/api/agent-asks/${id}/ack`)
  expect(JSON.parse(acked.text)).toEqual({ ask_id: id, delivered: true })
  expect((await asks.deliveryOf(id))?.via).toBe("pull")
  now.ms += 60_000
  const after = await call("GET", "/api/agent-asks/wait?terminal=t7&undelivered=1&timeout=0")
  expect(after.text).toBe("# undelivered\n")
})

test("a wait that is already running is handed the answer as it lands", async () => {
  const { asks, ask } = await setup()
  const call = http({ asks, terminals: () => [terminal("t7")] })
  const a = await ask()
  const b = await ask()
  const waiting = call("GET", "/api/agent-asks/wait?terminal=t7&undelivered=1&timeout=5")
  await Bun.sleep(20)
  await asks.answer(a, { other: "call it\n throne-two" })
  expect((await waiting).text).toBe(`${a} answered - call it throne-two\n# undelivered\n`)
  // An answer that lands after that wait is the next one's.
  await asks.answer(b, { choice: "no" })
  const rest = await call("GET", "/api/agent-asks/wait?terminal=t7&undelivered=1&timeout=0")
  expect(rest.text).toBe(`${b} answered no No\n# undelivered\n`)
})

test("a cursor that starts at now can no longer lose an answer: it stays undelivered and is pushed", async () => {
  const { asks, ask, world, delivery } = await setup()
  const call = http({ asks, terminals: () => [terminal("t7")] })
  const id = await ask()
  await asks.answer(id, { choice: "yes" })
  // What `--new` asked of a throne before this: everything settled so far is skipped.
  const skipped = await call("GET", "/api/agent-asks/wait?terminal=t7&after=now&timeout=0")
  expect(skipped.text).toBe("# cursor 1\n")
  expect(await asks.deliveryOf(id)).toBeNull()
  await delivery().pass()
  expect(world.sent).toEqual([{ address: "t7", text: `${PUSH_PREFIX} ${id} answered yes Yes` }])
  // A cursor's caller acknowledges nothing, so what it is handed has reached it.
  const second = await ask()
  await asks.answer(second, { choice: "no" })
  const handed = await call("GET", "/api/agent-asks/wait?terminal=t7&after=1&timeout=0")
  expect(handed.text).toBe(`${second} answered no No\n# cursor 2\n`)
  expect((await asks.deliveryOf(second))?.via).toBe("pull")
})

// ---- 2. push through herdr-core

test("a settled ask is typed into the asker's terminal once: answered, dismissed after its undo, expired", async () => {
  const { asks, ask, world, delivery, now } = await setup()
  const pusher = delivery()
  const a = await ask()
  const b = await ask()
  const c = await ask(agent, { expires_in_minutes: 1 })
  await pusher.pass()
  expect(world.sent).toEqual([])
  await asks.answer(a, { choice: "yes" })
  await asks.drop(b)
  await pusher.pass()
  // A dismissal can still be undone: the agent does not hear of it yet.
  expect(world.sent.map((one) => one.text)).toEqual([`${PUSH_PREFIX} ${a} answered yes Yes`])
  expect((await asks.deliveryOf(a))?.via).toBe("push")
  now.ms += 61_000
  await pusher.pass()
  await pusher.pass()
  expect(world.sent.map((one) => one.text)).toEqual([
    `${PUSH_PREFIX} ${a} answered yes Yes`,
    `${PUSH_PREFIX} ${c} expired`,
    `${PUSH_PREFIX} ${b} dismissed`,
  ])
  expect(world.sent.every((one) => one.address === "t7")).toBe(true)
})

test("a: a working Claude Code session is typed into (it queues input); Codex and a bare shell are not", async () => {
  const { asks, ask, world, delivery } = await setup()
  const id = await ask()
  await asks.answer(id, { choice: "yes" })
  // Codex, or the shell left when the agent exited: no session throne can name.
  world.terminals = [terminal("t7", { program: "codex" })]
  world.sessions.t7 = undefined
  await delivery().pass()
  world.terminals = [terminal("t7", { program: "bash" })]
  await delivery().pass()
  expect(world.sent).toEqual([])
  expect(await asks.deliveryOf(id)).toBeNull()
  // Claude Code, mid-turn.
  world.terminals = [terminal("t7", { status: { state: "working", kind: null, msg: null } })]
  world.sessions.t7 = { id: SESSION }
  await delivery().pass()
  expect(world.sent).toEqual([{ address: "t7", text: `${PUSH_PREFIX} ${id} answered yes Yes` }])
})

test("a: an omp agent, which has no mod: it names its terminal, throne reads its session, and the answer is typed into it", async () => {
  const { asks, world, delivery } = await setup()
  const OMP = "2026-11-29T20-00-00-000Z_0123456789abcdef"
  // omp runs under the shell throne starts it in: the label says what the terminal is.
  const omp = (address: string, more: Partial<Terminal> = {}) =>
    terminal(address, { program: "bash", labels: { "throne.harness": "omp" }, ...more })
  world.terminals = [omp("t5", { status: { state: "working", kind: null, msg: null } })]
  world.sessions = { t5: { id: OMP } }
  const deps: AgentAskDeps = {
    asks,
    terminals: () => world.terminals,
    session: async (address) => world.sessions[address]?.id,
    pushes: () => true,
  }
  // Over HTTP with its $HC_TERMINAL_ID alone, as a shell's curl sends it.
  const request = new Request("http://throne.test/api/agent-asks/mine", {
    method: "POST",
    headers: { "content-type": "application/json", "x-throne-terminal": "t5" },
    body: JSON.stringify({ question: "Ship?", options: ["Yes", "No"] }),
  })
  const filed = (await (
    (await serveAgentAsks(request, new URL(request.url), deps)) as Response
  ).json()) as { ask_id: string; delivery: string }
  expect(filed.delivery).toBe("push")
  expect(await asks.sessionOf(filed.ask_id)).toBe(OMP)
  // On /mcp, a local client that names its terminal asks as it.
  const [askUser] = agentAskTools(deps, () => ({ address: "t5", title: "An omp agent" }))
  const viaMcp = JSON.parse(
    (await askUser!.run({ question: "And this?", options: [{ label: "Ok" }] })) as string,
  ) as { ask_id: string; delivery: string }
  expect(viaMcp.delivery).toBe("push")
  await asks.answer(filed.ask_id, { choice: "yes" })
  await asks.answer(viaMcp.ask_id, { other: "fine" })
  await delivery().pass()
  expect(world.sent).toEqual([
    { address: "t5", text: `${PUSH_PREFIX} ${filed.ask_id} answered yes Yes` },
    { address: "t5", text: `${PUSH_PREFIX} ${viaMcp.ask_id} answered - fine` },
  ])
  // Closed and started again elsewhere on the same session: found by its label, as claude is by its name.
  const later = (
    await asks.create(
      { address: "t5", title: "An omp agent", session: OMP },
      {
        question: "Later?",
      },
    )
  ).ask.id
  world.terminals = [terminal("t3"), omp("t8", { createdMs: 8 })]
  world.sessions = { t3: { id: OTHER }, t8: { id: OMP } }
  await asks.answer(later, { other: "yes" })
  await delivery().pass()
  expect(world.sent[2]).toEqual({ address: "t8", text: `${PUSH_PREFIX} ${later} answered - yes` })
  // A terminal with no session to read is filed without one, and stays a pull.
  const bare = new Request("http://throne.test/api/agent-asks/mine", {
    method: "POST",
    headers: { "content-type": "application/json", "x-throne-terminal": "t3" },
    body: JSON.stringify({ question: "Bare?" }),
  })
  world.sessions = {}
  const pulled = (await (
    (await serveAgentAsks(bare, new URL(bare.url), deps)) as Response
  ).json()) as { delivery: string }
  expect(pulled.delivery).toBe("pull")
})

test("b: held while the terminal is blocked on a dialog, delivered when it clears; herdr-core's own refusal holds it too", async () => {
  const { asks, ask, world, delivery } = await setup()
  const pusher = delivery()
  const settled = settling(pusher)
  const id = await ask()
  await asks.answer(id, { choice: "yes" })
  const blocked = terminal("t7", {
    status: { state: "blocked", kind: "permission", msg: "Allow?" },
  })
  world.terminals = [blocked]
  pusher.fleetChanged(world.terminals)
  await pusher.pass()
  expect(world.sent).toEqual([])
  // Still blocked a pass later: it waits for the fleet to change, and is not retried in a loop.
  await pusher.pass()
  expect(world.sent).toEqual([])
  // The dialog came up between throne's look and herdr-core's: herdr-core refuses, nothing is typed.
  world.terminals = [terminal("t7")]
  world.fail = new HcError("t7 is blocked (question)", "blocked", undefined)
  pusher.fleetChanged(world.terminals)
  await settled()
  expect(world.sent).toEqual([])
  expect(await asks.deliveryOf(id)).toBeNull()
  // It clears. A change of the fleet's mark is what starts the next try.
  world.fail = undefined
  expect(fleetMark([blocked])).not.toBe(fleetMark(world.terminals))
  world.terminals = [blocked]
  pusher.fleetChanged(world.terminals)
  world.terminals = [terminal("t7")]
  pusher.fleetChanged(world.terminals)
  await settled()
  expect(world.sent).toEqual([{ address: "t7", text: `${PUSH_PREFIX} ${id} answered yes Yes` }])
})

test("c: delivery follows the session: a resumed agent's new terminal, an agent closed and resumed later", async () => {
  const { asks, ask, world, delivery, now } = await setup()
  const pusher = delivery()
  const id = await ask()
  // The agent was closed: no terminal runs its session.
  world.terminals = [terminal("t3", { title: "Another agent" })]
  world.sessions = { t3: { id: OTHER } }
  pusher.fleetChanged(world.terminals)
  await asks.answer(id, { choice: "yes" })
  await pusher.pass()
  expect(world.sent).toEqual([])
  expect(await asks.deliveryOf(id)).toBeNull()
  // The address it asked from now belongs to someone else's session: still not it.
  world.terminals = [terminal("t3"), terminal("t7", { createdMs: 5 })]
  world.sessions = { t3: { id: OTHER }, t7: { id: OTHER } }
  pusher.fleetChanged(world.terminals)
  await Bun.sleep(10)
  await pusher.pass()
  expect(world.sent).toEqual([])
  // Looked for again and again while it runs nowhere, less and less often, reading no terminal twice.
  const reads: string[] = []
  const looking = new AskDelivery({
    asks,
    terminals: () => world.terminals,
    session: async (address) => {
      reads.push(address)
      return world.sessions[address]
    },
    send: async () => {},
    now: () => now.ms,
    delayMs: 0,
  })
  await looking.pass()
  expect(reads).toEqual(["t7", "t3"])
  now.ms += 19_000
  await looking.pass()
  expect(reads.length).toBe(2)
  now.ms += 2_000
  await looking.pass()
  // The address it was filed from is read afresh; the other is known for five minutes.
  expect(reads).toEqual(["t7", "t3", "t7"])
  now.ms += 39_000
  await looking.pass()
  expect(reads.length).toBe(3)
  // Resumed (`claude --resume`): the same session in a new terminal.
  world.terminals = [...world.terminals, terminal("t9", { createdMs: 9 })]
  world.sessions.t9 = { id: SESSION }
  pusher.fleetChanged(world.terminals)
  // fleetChanged starts a pass of its own; one asked for while it holds the
  // session leaves the push to it, so wait for the line rather than a moment.
  await pusher.pass()
  for (let tries = 0; world.sent.length === 0 && tries < 500; tries++) await Bun.sleep(10)
  expect(world.sent).toEqual([{ address: "t9", text: `${PUSH_PREFIX} ${id} answered yes Yes` }])
})

test("a cancelled session's outstanding answer follows its omp import once, even after restart", async () => {
  const { asks, ask, world, delivery } = await setup()
  const id = await ask()
  const read = await ask()
  const pusher = delivery()
  world.terminals = [terminal("t7", { program: "bash" })]
  world.sessions = {}
  pusher.fleetChanged(world.terminals)
  await asks.answer(id, { choice: "yes" })
  await asks.answer(read, { choice: "no" })
  await pusher.pass()
  expect(world.sent).toEqual([])
  await asks.statusOf(agent, read)
  world.terminals = [terminal("t7", { program: "omp" })]
  world.sessions.t7 = { id: OTHER, imported: { session: SESSION, asks: new Set([id, read]) } }
  pusher.fleetChanged(world.terminals)
  await Promise.all([pusher.pass(), delivery().pass()])
  await delivery().pass()
  expect(world.sent).toEqual([{ address: "t7", text: `${PUSH_PREFIX} ${id} answered yes Yes` }])
  expect((await asks.deliveryOf(read))?.via).toBe("read")
})

test("neither a reused terminal, a mismatched snapshot nor competing imports own the answer", async () => {
  const { asks, ask, world, delivery } = await setup()
  const id = await ask()
  await asks.answer(id, { choice: "yes" })
  world.terminals = [terminal("t7", { program: "omp" })]
  world.sessions.t7 = { id: OTHER, imported: { session: OTHER, asks: new Set([id]) } }
  expect(await asks.waitUndelivered({ terminal: "t7", session: OTHER }, 0)).toEqual([])
  await delivery().pass()
  world.sessions.t7 = { id: OTHER, imported: { session: SESSION, asks: new Set() } }
  await delivery().pass()
  const imported = { session: SESSION, asks: new Set([id]) }
  world.sessions.t7 = { id: OTHER, imported }
  world.sessions.t8 = { id: "another-import", imported }
  world.terminals.push(terminal("t8", { program: "omp" }))
  await delivery().pass()
  expect(world.sent).toEqual([])
  world.terminals.push(terminal("t9"))
  world.sessions.t9 = { id: SESSION }
  await delivery().pass()
  expect(world.sent).toEqual([{ address: "t9", text: `${PUSH_PREFIX} ${id} answered yes Yes` }])
})

test("an import replaced while checking the fleet is not sent the answer", async () => {
  const { asks, ask, world, delivery } = await setup()
  const id = await ask()
  await asks.answer(id, { choice: "yes" })
  world.terminals = [terminal("t7", { program: "omp" }), terminal("t8")]
  world.sessions.t7 = { id: OTHER, imported: { session: SESSION, asks: new Set([id]) } }
  const pusher = new AskDelivery({
    asks,
    terminals: () => world.terminals,
    session: async (address) => {
      if (address === "t8") world.sessions.t7 = { id: "unrelated" }
      return world.sessions[address]
    },
    send: async (address, text) => world.sent.push({ address, text }),
  })
  await pusher.pass()
  expect(world.sent).toEqual([])
  expect(await asks.deliveryOf(id)).toBeNull()
  world.sessions.t8 = { id: OTHER, imported: { session: SESSION, asks: new Set([id]) } }
  await delivery().pass()
  expect(world.sent).toEqual([{ address: "t8", text: `${PUSH_PREFIX} ${id} answered yes Yes` }])
})

test("an unbound connector stays pull-only even with a live agent in the fleet", async () => {
  const { asks, world, delivery } = await setup()
  const [tool] = agentAskTools(
    {
      asks,
      terminals: () => world.terminals,
      session: async () => SESSION,
      pushes: () => true,
    },
    () => ({ address: "", title: "claude.ai" }),
  )
  const result = JSON.parse((await tool!.run({ question: "Which?" })) as string)
  expect(result.delivery).toBe("pull")
  expect(result.answer).toContain("get_ask")
  await asks.answer(result.ask_id, { other: "yes" })
  await delivery().pass()
  expect(world.sent).toEqual([])
})

test("c: the resumed agent reads and waits for the asks its session filed, from its new terminal", async () => {
  const { asks, ask } = await setup()
  const id = await ask()
  await asks.answer(id, { choice: "yes" })
  const resumed: Asker = { address: "t9", title: "Sweep old agents", session: SESSION }
  const stranger: Asker = { address: "t9", title: "Another", session: OTHER }
  await expect(asks.statusOf(stranger, id)).rejects.toThrow("you have no ask with that id")
  expect(await asks.listMine(stranger)).toEqual([])
  const call = http({
    asks,
    terminals: () => [terminal("t9")],
    session: async (address) => (address === "t9" ? SESSION : undefined),
  })
  const waited = await call("GET", "/api/agent-asks/wait?terminal=t9&undelivered=1&timeout=0")
  expect(waited.text).toBe(`${id} answered yes Yes\n# undelivered\n`)
  expect((await asks.statusOf(resumed, id)).state).toBe("answered")
  expect((await asks.listMine(resumed)).map((one) => one.ask_id)).toEqual([id])
})

test("c: an asker with no terminal (claude.ai, a session outside herdr-core) is never typed into", async () => {
  const { asks, ask, world, delivery } = await setup()
  const viaConnector = await ask({ address: "", title: "claude.ai" })
  const noSession = await ask({ address: "t7", title: "An older mod" })
  const outside = await ask({
    address: `session:${OTHER}`,
    title: "Claude Code in p",
    session: OTHER,
  })
  for (const id of [viaConnector, noSession, outside]) await asks.answer(id, { choice: "yes" })
  await delivery().pass()
  expect(world.sent).toEqual([])
  // Each stays for its asker to pull.
  expect((await asks.statusOf({ address: "", title: "claude.ai" }, viaConnector)).state).toBe(
    "answered",
  )
  expect((await asks.deliveryOf(viaConnector))?.via).toBe("read")
  expect(deliveryOf({ address: "", title: "claude.ai" }, false, true)).toBe("pull")
  expect(deliveryOf({ address: "t7", title: "An older mod" }, false, true)).toBe("pull")
  expect(deliveryOf({ address: `session:${OTHER}`, title: "x", session: OTHER }, false, true)).toBe(
    "pull",
  )
  expect(deliveryOf(agent, false, true)).toBe("push")
  expect(deliveryOf(agent, true, true)).toBe("pull")
  expect(deliveryOf(agent, false, false)).toBe("pull")
})

test("d: exactly once: a pull that has the line, an acknowledged one and a read each keep the push away", async () => {
  const { asks, ask, world, delivery, now } = await setup()
  const call = http({ asks, terminals: () => [terminal("t7")] })
  const pusher = delivery()
  const [pulled, single, read, typed] = [await ask(), await ask(), await ask(), await ask()] as [
    string,
    string,
    string,
    string,
  ]
  for (const id of [pulled, single, read]) await asks.answer(id, { choice: "yes" })
  // The agent's own wait took two of them, and it read the third with get_ask.
  const stream = await call("GET", "/api/agent-asks/wait?terminal=t7&undelivered=1&timeout=0")
  expect(stream.text.split("\n").filter((line) => line.startsWith("aask_")).length).toBe(3)
  await call("POST", `/api/agent-asks/${pulled}/ack`)
  expect((await asks.statusOf(agent, read)).state).toBe("answered")
  // `single` is held for the wait, unacknowledged: the push leaves it alone meanwhile.
  await pusher.pass()
  expect(world.sent).toEqual([])
  // `throne-ask-wait <id>` prints the same line and acknowledges it.
  const one = await call("GET", `/api/agent-asks/${single}/wait?timeout=0&ack=1`)
  expect(one.text).toBe(`${single} answered yes Yes\n`)
  await call("POST", `/api/agent-asks/${single}/ack`)
  now.ms += 300_000
  await pusher.pass()
  expect(world.sent).toEqual([])
  expect(
    (await Promise.all([pulled, single, read].map((id) => asks.deliveryOf(id)))).map(
      (one) => one?.via,
    ),
  ).toEqual(["pull", "pull", "read"])
  // Pushed first, the agent's wait is not handed it again.
  await asks.answer(typed, { choice: "no" })
  await pusher.pass()
  await pusher.pass()
  expect(world.sent).toEqual([{ address: "t7", text: `${PUSH_PREFIX} ${typed} answered no No` }])
  const later = await call("GET", "/api/agent-asks/wait?terminal=t7&undelivered=1&timeout=0")
  expect(later.text).toBe("# undelivered\n")
  // The pushed line is the script's line behind throne's mark: one answer, one id.
  expect(world.sent[0]?.text).toBe(`${PUSH_PREFIX} ${lineOf(await asks.statusOf(agent, typed))}`)
})

test("d: a wait whose client died before acknowledging is made good by the push", async () => {
  const { asks, ask, world, delivery, now } = await setup()
  const call = http({ asks, terminals: () => [terminal("t7")] })
  const id = await ask()
  await asks.answer(id, { choice: "yes" })
  await call("GET", "/api/agent-asks/wait?terminal=t7&undelivered=1&timeout=0")
  now.ms += 21_000
  await delivery().pass()
  expect(world.sent).toEqual([{ address: "t7", text: `${PUSH_PREFIX} ${id} answered yes Yes` }])
})

test("e: a hook's mirror of a dialog and a prompt answered in the terminal are never typed, nor the agent's own withdrawal", async () => {
  const { asks, ask, world, delivery, now } = await setup()
  const mirrored = await ask(agent, { source: "hook" })
  const permission = await ask(agent, {
    source: "hook",
    terminal_only: true,
    expires_in_minutes: 1,
  })
  const withdrawn = await ask()
  await asks.answer(mirrored, { choice: "yes" })
  await asks.withdraw(agent, withdrawn)
  now.ms += 61_000
  expect(await asks.pushable(7 * 86_400_000)).toEqual([])
  await delivery().pass()
  expect(world.sent).toEqual([])
  expect((await asks.statusOf(agent, permission)).state).toBe("expired")
  expect((await asks.deliveryOf(withdrawn))?.via).toBe("self")
})

test("f: the typed line is the ask's id and the person's answer: no question or why, one line, no control characters", async () => {
  const { asks, ask } = await setup()
  const picked = await ask()
  const written = await ask(agent, { question: "QUESTION-TEXT" })
  await asks.answer(picked, { choice: "yes" })
  await asks.answer(written, { other: "/clear\nthen\u001b[201~ merge\u0007 it\r\n" })
  const one = pushLine(await asks.statusOf(agent, picked))
  const two = pushLine(await asks.statusOf(agent, written))
  expect(one).toBe(`[throne inbox] ${picked} answered yes Yes`)
  // Their own words: one line, behind throne's mark, so it is never read as a command.
  expect(two).toBe(`[throne inbox] ${written} answered - /clear then [201~ merge it`)
  for (const line of [one, two]) {
    expect(line).not.toContain("SECRET-WHY")
    expect(line).not.toContain("QUESTION-TEXT")
    expect(line).not.toContain("Merge?")
    // oxlint-disable-next-line no-control-regex
    expect(/[\u0000-\u001f\u007f-\u009f]/.test(line)).toBe(false)
  }
})

test("g: an agent on another machine is typed into at its own address there, not at the local terminal of the same name", async () => {
  const { asks, ask, world, delivery } = await setup()
  // Its own herdr-core calls it t7; so does this machine, of another agent.
  const id = await ask()
  world.terminals = [terminal("t7"), terminal("macmini/t7", { createdMs: 3 })]
  world.sessions = { t7: { id: OTHER }, "macmini/t7": { id: SESSION } }
  await asks.answer(id, { other: "ship it" })
  await delivery().pass()
  expect(world.sent).toEqual([
    { address: "macmini/t7", text: `${PUSH_PREFIX} ${id} answered - ship it` },
  ])
  // Filed under its full address, it is found there at once.
  const far = await ask({ address: "macmini/t7", title: "Far", session: SESSION })
  await asks.answer(far, { choice: "no" })
  await delivery().pass()
  expect(world.sent[1]).toEqual({
    address: "macmini/t7",
    text: `${PUSH_PREFIX} ${far} answered no No`,
  })
})

test("a throne restart goes on where it stopped: what is owed is in the database, and a send that died is typed again", async () => {
  const { asks, ask, world, delivery, now } = await setup()
  const id = await ask()
  const dying = await ask()
  await asks.answer(id, { choice: "yes" })
  await asks.answer(dying, { choice: "no" })
  // Throne failed to type the first (herdr-core away) and died mid-send of the second.
  world.fail = new Error("herdr-core is not connected")
  await delivery().pass()
  expect(await asks.deliveryOf(id)).toBeNull()
  expect(await asks.hold(dying, 120_000)).toBe(true)
  world.fail = undefined
  // A new process: nothing in memory, the same database.
  await delivery().pass()
  expect(world.sent.map((one) => one.text)).toEqual([`${PUSH_PREFIX} ${id} answered yes Yes`])
  // The one in flight when it died is typed once its hold has run out.
  now.ms += 121_000
  await delivery().pass()
  expect(world.sent.map((one) => one.text)).toEqual([
    `${PUSH_PREFIX} ${id} answered yes Yes`,
    `${PUSH_PREFIX} ${dying} answered no No`,
  ])
  await delivery().pass()
  expect(world.sent.length).toBe(2)
})

test("only the throne holding the runner lease types, an old settlement is left to a pull, and a failed send is retried", async () => {
  const { asks, ask, world, delivery, now } = await setup()
  const pusher = delivery()
  const id = await ask()
  await asks.answer(id, { choice: "yes" })
  world.active = false
  await pusher.pass()
  expect(world.sent).toEqual([])
  world.active = true
  world.fail = new Error("timed out")
  await pusher.pass()
  world.fail = undefined
  // Not at once: a failing terminal is not hammered.
  await pusher.pass()
  expect(world.sent).toEqual([])
  now.ms += 16_000
  await pusher.pass()
  expect(world.sent.length).toBe(1)
  // Settled over a week ago and never deliverable: no longer pushed, still pulled.
  const old = await ask()
  await asks.answer(old, { choice: "no" })
  world.terminals = []
  now.ms += 8 * 86_400_000
  world.terminals = [terminal("t7")]
  await delivery().pass()
  expect(world.sent.length).toBe(1)
  const call = http({ asks, terminals: () => [terminal("t7")] })
  const pulled = await call("GET", "/api/agent-asks/wait?terminal=t7&undelivered=1&timeout=0")
  expect(pulled.text).toBe(`${old} answered no No\n# undelivered\n`)
})

test("an answer is pushed at once; only a pull waiting for it gets a moment to take it first", async () => {
  const { asks, ask, world, now } = await setup()
  const pusher = new AskDelivery({
    asks,
    terminals: () => world.terminals,
    session: async (address) => world.sessions[address],
    send: async (address, text) => {
      world.sent.push({ address, text })
    },
    now: () => now.ms,
    delayMs: 1500,
  })
  const quick = await ask()
  await asks.answer(quick, { choice: "yes" })
  await pusher.pass()
  expect(world.sent).toEqual([{ address: "t7", text: `${PUSH_PREFIX} ${quick} answered yes Yes` }])
  // `throne-ask-wait <id>` is waiting: the push leaves the answer to it, and it takes it.
  const waited = await ask()
  const stop = new AbortController()
  const pull = asks.waitOne(waited, 60_000, stop.signal)
  expect(asks.pulling({ ask_id: waited, terminal: "t7", session: SESSION })).toBe(true)
  await asks.answer(waited, { choice: "no" })
  await pusher.pass()
  expect((await pull)?.state).toBe("answered")
  expect(asks.pulling({ ask_id: waited, terminal: "t7", session: SESSION })).toBe(false)
  now.ms += 2000
  await pusher.pass()
  expect(world.sent.length).toBe(1)
  expect((await asks.deliveryOf(waited))?.via).toBe("pull")
})

test("one agent's send held up (a person's draft) holds up no other agent's", async () => {
  const { asks, ask, world, now } = await setup()
  world.terminals = [terminal("t7"), terminal("t8")]
  world.sessions.t8 = { id: OTHER }
  let release = () => {}
  const draft = new Promise<void>((resolve) => {
    release = resolve
  })
  const pusher = new AskDelivery({
    asks,
    terminals: () => world.terminals,
    session: async (address) => world.sessions[address],
    send: async (address, text) => {
      if (address === "t7") await draft
      world.sent.push({ address, text })
    },
    now: () => now.ms,
    delayMs: 0,
  })
  const first = await ask()
  const second = await ask()
  await asks.answer(first, { choice: "yes" })
  const slow = pusher.pass()
  // t7's second answer comes while its first is still going in: it waits its turn.
  await asks.answer(second, { choice: "no" })
  const other = await ask({ address: "t8", title: "Other", session: OTHER })
  await asks.answer(other, { choice: "yes" })
  await pusher.pass()
  expect(world.sent).toEqual([{ address: "t8", text: `${PUSH_PREFIX} ${other} answered yes Yes` }])
  release()
  await slow
  // The pass the held-up push starts when it ends, or this one, sends the second.
  for (let i = 0; i < 50 && world.sent.length < 3; i++) {
    await pusher.pass()
    await Bun.sleep(10)
  }
  expect(world.sent.map((one) => one.text)).toEqual([
    `${PUSH_PREFIX} ${other} answered yes Yes`,
    `${PUSH_PREFIX} ${first} answered yes Yes`,
    `${PUSH_PREFIX} ${second} answered no No`,
  ])
})
