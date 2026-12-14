import { afterEach, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { Commands } from "../src/commands.ts"
import { handleRpc } from "../src/mcp.ts"

const cleanup: Array<() => void> = []
afterEach(() => {
  for (const close of cleanup.splice(0)) close()
})
function setup() {
  const db = new Database(":memory:", { strict: true })
  let now = Date.parse("2030-01-01T00:00Z")
  let created = 42
  const cues: string[] = []
  const make = () =>
    new Commands(
      db,
      {
        created: (address) => (address === "t2" ? created : undefined),
        notify: (_, id) => cues.push(id),
      },
      () => now,
    )
  let runner = make()
  cleanup.push(() => {
    runner.stop()
    db.close()
  })
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = await handleRpc(
      { id: 1, method: "tools/call", params: { name, arguments: args } },
      runner.tools(),
    )
    const result = reply?.result as { isError?: boolean; content: [{ text: string }] }
    if (result.isError) throw new Error(result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  const get = (id: string) => call("get_command", { id })
  return {
    cues,
    call,
    get,
    replaceAgent: () => created++,
    restart: () => {
      runner.stop()
      runner = make()
    },
    tick: (ms = 0) => {
      now += ms
      runner.tick()
    },
    async wait(
      id: string,
      predicate: (row: { status: string; output: string }) => boolean = (row) =>
        row.status !== "running",
    ) {
      for (let i = 0; i < 150; i++) {
        runner.tick()
        const row = await get(id)
        if (predicate(row)) return row
        await Bun.sleep(10)
      }
      throw new Error(`Command did not settle: ${JSON.stringify(await get(id))}`)
    },
  }
}

test("MCP schedules a far future one-off, catches up on restart and never repeats it", async () => {
  const { call, tick, restart, wait, get } = setup()
  const { id, next_run } = await call("schedule_command", {
    command: "printf hello",
    once_at: "2040-01-01T03:00:00+03:00",
  })
  expect(next_run).toBe("2040-01-01T00:00:00.000Z")
  tick(Date.parse(next_run) - Date.parse("2030-01-01T00:00Z") - 1)
  expect(await get(id)).toMatchObject({ status: "waiting", runs: 0 })
  restart()
  tick(86400000)
  expect(await wait(id)).toMatchObject({
    status: "finished",
    runs: 1,
    output: "hello",
    next_run: null,
    exit_code: 0,
  })
  restart()
  tick(86400000)
  expect(await call("list_commands")).toMatchObject([{ id, runs: 1 }])
})

test("a loop waits after exit, retains failure output, and stops on cancellation", async () => {
  const { call, tick, wait, get, cues, replaceAgent } = setup()
  const { id } = await call("schedule_command", {
    command: "printf error >&2; exit 7",
    every_seconds: 2,
    notify_agent: "t2",
  })
  expect(await wait(id)).toMatchObject({ status: "failed", exit_code: 7, output: "error" })
  tick(1999)
  expect((await get(id)).runs).toBe(1)
  replaceAgent()
  tick(1)
  expect(await wait(id)).toMatchObject({ runs: 2, output: "errorerror" })
  expect(cues).toEqual([id])
  await call("cancel_command", { id })
  tick(99999)
  expect(await call("list_commands")).toEqual([])
})

test("a monitor publishes live output without overlapping, resumes on restart and kills its pipeline", async () => {
  const { call, tick, wait, get, cues, restart } = setup()
  const { id } = await call("schedule_command", {
    command: `printf '%s\\n' "$$"; sleep 60 | cat`,
    monitor: true,
    notify_agent: "t2",
  })
  const first = await wait(id, (row) => !!row.output)
  expect(first.status).toBe("running")
  expect(cues).toEqual([id])
  tick(10 * 86400000)
  expect((await get(id)).runs).toBe(1)
  restart()
  const second = await wait(id, (row) => row.output !== first.output)
  expect(second.runs).toBe(2)
  await call("cancel_command", { id })
  tick()
  for (const pid of second.output.trim().split("\n").map(Number)) {
    for (let i = 0; i < 100; i++) {
      try {
        process.kill(-pid, 0)
      } catch {
        break
      }
      await Bun.sleep(10)
    }
    expect(() => process.kill(-pid, 0)).toThrow()
  }
  expect(await call("list_commands")).toEqual([])
})

test("interrupted one-offs stay interrupted, monitors restart on exit with bounded output", async () => {
  const { call, wait, tick, restart, get } = setup()
  const { id } = await call("schedule_command", {
    command: "sleep 60",
    once_at: "2030-01-01T00:00:01Z",
  })
  tick(1000)
  restart()
  tick()
  expect(await get(id)).toMatchObject({ status: "interrupted", runs: 1, next_run: null })
  const monitor = await call("schedule_command", {
    command: "printf '%20000sEND' x",
    monitor: true,
  })
  const result = await wait(monitor.id)
  expect(result.truncated).toBe(true)
  expect(result.output.length).toBe(16384)
  expect(result.output.endsWith("END")).toBe(true)
  tick(4999)
  expect((await get(monitor.id)).runs).toBe(1)
  tick(1)
  expect((await wait(monitor.id)).runs).toBe(2)
})

test("invalid schedules never reach the runner", async () => {
  const { call } = setup()
  for (const args of [
    {},
    { every_seconds: 0 },
    { every_seconds: 1.5 },
    { monitor: true, every_seconds: 5 },
    { once_at: "2032-02-30T00:00Z" },
    { once_at: "2029-01-01T00:00Z" },
    { once_at: "2031-01-01T00:00" },
    { monitor: true, notify_agent: "t3" },
    { monitor: true, cwd: "." },
  ]) {
    await expect(call("schedule_command", { command: "true", ...args })).rejects.toThrow()
  }
  expect(await call("list_commands")).toEqual([])
})
