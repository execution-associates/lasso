// scripts/lasso-ask-wait, the real script against a real listener: what it
// prints, that it acknowledges, and that stopping and starting it (a Monitor's
// time ran out) neither loses an answer nor prints one twice.
import { afterAll, expect, test } from "bun:test"
import { join } from "node:path"
import { AgentAsks, type Asker } from "../src/agent-asks.ts"
import { serveAgentAsks } from "../src/agent-asks-http.ts"
import { openStore } from "../src/store.ts"

const script = join(import.meta.dir, "../../../scripts/lasso-ask-wait")
// A short hold, so the test need not wait long for a line a dead client took with it.
const asks = new AgentAsks(openStore(":memory:"), { undoMs: 60_000, ackMs: 600 })
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (request) =>
    (await serveAgentAsks(request, new URL(request.url), { asks, terminals: () => [] })) ??
    new Response("not found", { status: 404 }),
})
afterAll(() => server.stop(true))

const agent: Asker = { address: "t7", title: "Sweep", session: "aaaaaaaa-1111-2222" }
const ask = (question: string) =>
  asks.create(agent, { question, options: [{ label: "Yes" }, { label: "No" }] }).ask.id

/** The script, running: what it has printed so far, and a wait for a line count. */
const run = (...args: string[]) => {
  // A session of its own, so the curl it leaves behind when killed can be ended too.
  const child = Bun.spawn(["setsid", "sh", script, ...args], {
    env: { PATH: process.env.PATH ?? "", HC_TERMINAL_ID: "t7", LASSO_URL: server.url.origin },
    stdout: "pipe",
    stderr: "inherit",
  })
  let text = ""
  const done = (async () => {
    const decoder = new TextDecoder()
    for await (const chunk of child.stdout) text += decoder.decode(chunk, { stream: true })
  })()
  const lines = () => text.split("\n").filter((line) => line !== "")
  return {
    child,
    lines,
    done,
    /** Ends the script alone, as a Monitor does: its curl may live on, still waiting. */
    stop: async () => {
      child.kill()
      await child.exited
    },
    /** Ends everything it started. */
    sweep: () => {
      try {
        process.kill(-child.pid, "SIGKILL")
      } catch {
        // Nothing left.
      }
    },
    until: async (count: number, ms = 5000) => {
      const end = Date.now() + ms
      while (lines().length < count && Date.now() < end) await Bun.sleep(25)
      return lines()
    },
  }
}

/** Waits until lasso has the acknowledgement the script sends after it prints. */
const delivered = async (id: string) => {
  const end = Date.now() + 5000
  while (asks.deliveryOf(id) === null && Date.now() < end) await Bun.sleep(25)
  return asks.deliveryOf(id)?.via
}

test("lasso-ask-wait <id> prints the ask's line once it is settled, acknowledges it and exits", async () => {
  const id = ask("Merge?")
  const waiting = run(id)
  await Bun.sleep(150)
  expect(waiting.lines()).toEqual([])
  asks.answer(id, { choice: "yes" })
  expect(await waiting.child.exited).toBe(0)
  await waiting.done
  expect(waiting.lines()).toEqual([`${id} answered yes Yes`])
  expect(await delivered(id)).toBe("pull")
  // An ask nobody filed.
  const unknown = run("aask_nope")
  expect(await unknown.child.exited).toBe(1)
  await unknown.done
  expect(unknown.lines()).toEqual(["aask_nope unknown"])
})

test("lasso-ask-wait --mine, stopped and started again: the answer that landed in between is printed, none twice, --new or not", async () => {
  const [a, b, c] = [ask("A?"), ask("B?"), ask("C?")] as [string, string, string]
  const first = run("--mine")
  await Bun.sleep(150)
  asks.answer(a, { choice: "yes" })
  expect(await first.until(1)).toEqual([`${a} answered yes Yes`])
  expect(await delivered(a)).toBe("pull")
  // The Monitor's time ran out. The person answers while nothing waits, or
  // worse: while the dead script's request is still open and takes the line
  // with it. Unacknowledged, lasso hands it out again.
  await first.stop()
  asks.answer(b, { other: "not  yet" })
  // Started again with --new, which once skipped everything settled so far.
  const second = run("--mine", "--new")
  expect(await second.until(1, 15_000)).toEqual([`${b} answered - not yet`])
  asks.answer(c, { choice: "no" })
  expect(await second.until(2)).toEqual([`${b} answered - not yet`, `${c} answered no No`])
  expect(await delivered(c)).toBe("pull")
  await second.stop()
  // A third start has nothing left to print.
  const third = run("--mine")
  await Bun.sleep(1500)
  expect(third.lines()).toEqual([])
  await third.stop()
  for (const one of [first, second, third]) one.sweep()
}, 30_000)
