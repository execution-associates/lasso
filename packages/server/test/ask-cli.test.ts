// `throne ask` and `throne ask wait`, run as throne runs them (also by the names
// of their links, `throne-ask` and `throne-ask-wait`) against a real listener:
// what they print and exit with, that a wait acknowledges, and that stopping
// and starting one (a Monitor's time ran out) neither loses an answer nor
// prints one twice.
import { afterAll, expect, test } from "bun:test"
import { join } from "node:path"
import { AgentAsks, type Asker } from "../src/agent-asks.ts"
import { serveAgentAsks } from "../src/agent-asks-http.ts"
import { linkCommand } from "../src/ask-cli.ts"
import { memoryStore } from "../src/store.ts"

const main = join(import.meta.dir, "../src/cli.ts")

/**
 * throne with these arguments, or by a link's name: `throne-ask` runs
 * `throne ask`, and `throne-ask-wait` runs `throne ask wait`.
 */
const command = (args: string[]) =>
  args[0] === "throne-ask" || args[0] === "throne-ask-wait"
    ? { cmd: [process.execPath, main, ...args.slice(1)], argv0: args[0] }
    : { cmd: [process.execPath, main, ...(args[0] === "throne" ? args.slice(1) : args)] }
const OMP_SESSION = "2026-11-29T20-00-00-000Z_0123456789abcdef"
// A short hold, so the test need not wait long for a line a dead client took with it.
const db = await memoryStore()
const asks = new AgentAsks(db, { undoMs: 60_000, ackMs: 600 })
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (request) =>
    (await serveAgentAsks(request, new URL(request.url), {
      asks,
      terminals: () => [],
      // t5 is an omp agent's terminal: it has no mod to send its session.
      session: async (address) => (address === "t5" ? OMP_SESSION : undefined),
      pushes: () => true,
    })) ?? new Response("not found", { status: 404 }),
})
afterAll(async () => {
  server.stop(true)
  await db.close()
})

const agent: Asker = { address: "t7", title: "Sweep", session: "aaaaaaaa-1111-2222" }
const ask = async (question: string) =>
  (await asks.create(agent, { question, options: [{ label: "Yes" }, { label: "No" }] })).ask.id

/** The wait, running: what it has printed so far, and a wait for a line count. */
const run = (...args: string[]) => {
  const child = Bun.spawn({
    ...command(args),
    env: { PATH: process.env.PATH ?? "", HC_TERMINAL_ID: "t7", THRONE_URL: server.url.origin },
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
    /** Ends it, as a Monitor does. */
    stop: async () => {
      child.kill()
      await child.exited
    },
    until: async (count: number, ms = 5000) => {
      const end = Date.now() + ms
      while (lines().length < count && Date.now() < end) await Bun.sleep(25)
      return lines()
    },
  }
}

/** Waits until throne has the acknowledgement the wait sends after it prints. */
const delivered = async (id: string) => {
  const end = Date.now() + 5000
  while ((await asks.deliveryOf(id)) === null && Date.now() < end) await Bun.sleep(25)
  return (await asks.deliveryOf(id))?.via
}

test("a link's name is the command it runs, whatever path it was run by", () => {
  expect(linkCommand("throne-ask")).toBe("throne-ask")
  expect(linkCommand("/home/me/.local/bin/throne-ask-wait")).toBe("throne-ask-wait")
  expect(linkCommand("./throne")).toBeUndefined()
  expect(linkCommand("bun")).toBeUndefined()
  expect(linkCommand("/opt/throne-ask/throne")).toBeUndefined()
})

test("throne-ask-wait <id> prints the ask's line once it is settled, acknowledges it and exits", async () => {
  const id = await ask("Merge?")
  const waiting = run("throne-ask-wait", id)
  await Bun.sleep(150)
  expect(waiting.lines()).toEqual([])
  await asks.answer(id, { choice: "yes" })
  expect(await waiting.child.exited).toBe(0)
  await waiting.done
  expect(waiting.lines()).toEqual([`${id} answered yes Yes`])
  expect(await delivered(id)).toBe("pull")
  // An ask nobody filed.
  const unknown = run("throne", "ask", "wait", "aask_nope")
  expect(await unknown.child.exited).toBe(1)
  await unknown.done
  expect(unknown.lines()).toEqual(["aask_nope unknown"])
}, 30_000)

test("throne-ask-wait --mine, stopped and started again: the answer that landed in between is printed, none twice, --new or not", async () => {
  const [a, b, c] = [await ask("A?"), await ask("B?"), await ask("C?")] as [string, string, string]
  const first = run("throne-ask-wait", "--mine")
  await Bun.sleep(150)
  await asks.answer(a, { choice: "yes" })
  expect(await first.until(1)).toEqual([`${a} answered yes Yes`])
  expect(await delivered(a)).toBe("pull")
  // The Monitor's time ran out. The person answers while nothing waits.
  // Unacknowledged, throne hands it out again.
  await first.stop()
  await asks.answer(b, { other: "not  yet" })
  // Started again with --new, which once skipped everything settled so far.
  const second = run("throne", "ask", "wait", "--mine", "--new")
  expect(await second.until(1, 15_000)).toEqual([`${b} answered - not yet`])
  await asks.answer(c, { choice: "no" })
  expect(await second.until(2)).toEqual([`${b} answered - not yet`, `${c} answered no No`])
  expect(await delivered(c)).toBe("pull")
  await second.stop()
  // A third start has nothing left to print.
  const third = run("throne-ask-wait", "--mine")
  await Bun.sleep(3000)
  expect(third.lines()).toEqual([])
  await third.stop()
}, 40_000)

/** throne-ask (or `throne ask`, with "throne", "ask" first) as a terminal: its exit code and what it printed. */
const throneAsk = async (terminal: string | undefined, ...given: string[]) => {
  const args = given[0] === "throne" ? given : ["throne-ask", ...given]
  const child = Bun.spawn({
    ...command(args),
    env: {
      PATH: process.env.PATH ?? "",
      THRONE_URL: server.url.origin,
      ...(terminal === undefined ? {} : { HC_TERMINAL_ID: terminal }),
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  let json: any = null
  try {
    json = JSON.parse(out)
  } catch {}
  return { code, out, err, json }
}

test("throne-ask files an ask as its terminal, whatever the question holds, and throne reads the session to push to", async () => {
  const question = `Ship "v9.1" & drop $HOME's old; rm -rf? 100% + ünïcode\nsecond line`
  const filed = await throneAsk(
    "t5",
    question,
    "--why",
    "It's ready: a=b&c=d",
    "--option",
    "Yes, ship it",
    "--option",
    "No",
    "--blocking",
    "--quiet",
    "--no-other",
    "--key",
    "ship",
    "--expires",
    "90",
  )
  expect(filed.code).toBe(0)
  expect(filed.json).toMatchObject({ state: "open", delivery: "push" })
  const id = filed.json.ask_id as string
  const view = await asks.get(id)
  expect(view).toMatchObject({
    question,
    why: "It's ready: a=b&c=d",
    options: [
      { id: "yes-ship-it", label: "Yes, ship it" },
      { id: "no", label: "No" },
    ],
    allow_other: false,
    blocking: true,
    agent: { address: "t5", source: "tool" },
  })
  expect(view.deadline).toBeDefined()
  expect(await asks.quiet(id)).toBe(true)
  expect(await asks.sessionOf(id)).toBe(OMP_SESSION)
  // The same key while it is open: the same ask.
  expect((await throneAsk("t5", "Again?", "--key", "ship")).json.ask_id).toBe(id)
  // get, list and withdraw are the agent's own.
  expect((await throneAsk("t5", "throne", "ask", "get", id)).json).toMatchObject({
    ask_id: id,
    state: "open",
  })
  const listed = await throneAsk("t5", "list", "--state", "open")
  expect(listed.json.asks.map((one: { ask_id: string }) => one.ask_id)).toEqual([id])
  expect((await throneAsk("t5", "list", "--state", "answered")).json.asks).toEqual([])
  const other = await throneAsk("t9", "get", id)
  expect(other.code).toBe(1)
  expect(other.json.error).toBe("you have no ask with that id")
  expect((await throneAsk("t5", "withdraw", id)).json.state).toBe("withdrawn")
  // A terminal throne reads no session of is filed all the same, and pulls.
  expect((await throneAsk("t9", "throne", "ask", "Bare?")).json.delivery).toBe("pull")
}, 60_000)

test("throne-ask says what is wrong: no terminal, an unknown flag, a refusal, no arguments", async () => {
  const outside = await throneAsk(undefined, "Anyone?")
  expect(outside.code).not.toBe(0)
  expect(outside.err).toContain("HC_TERMINAL_ID")
  const unknown = await throneAsk("t5", "Merge?", "--choice", "Yes")
  expect(unknown.code).toBe(2)
  expect(unknown.err).toContain("unknown argument --choice")
  const refused = await throneAsk("t5", "Pick", "--no-other")
  expect(refused.code).toBe(1)
  expect(refused.json.error).toBe("give options, or let the person answer in their own words")
  const bad = await throneAsk("t5", "Soon?", "--expires", "later")
  expect(bad.code).toBe(1)
  expect(bad.json.error).toBe("expires_in_minutes is a number")
  const help = await throneAsk("t5")
  expect(help.code).toBe(2)
  expect(help.out).toContain('throne-ask "<question>"')
  expect(help.out).toContain("Never put a secret in an ask.")
  const missing = await throneAsk("t5", "Why?", "--why")
  expect(missing.code).toBe(2)
  expect(missing.err).toContain("--why needs its text")
  const silent = await throneAsk(undefined, "throne", "ask", "wait")
  expect(silent.code).toBe(2)
  expect(silent.out).toContain("throne-ask-wait <ask_id>")
}, 60_000)
