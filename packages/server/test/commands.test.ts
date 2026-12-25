import { afterEach, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { memoryStore } from "../src/store.ts"
import { Commands } from "../src/commands.ts"
import { handleRpc } from "./mcp-client.ts"

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close()
})
/** Whether a process still runs. A zombie has ended: it waits for its parent to reap it, and an
 * orphan's new parent may never (PID 1 in some containers). */
function running(pid: number) {
  try {
    process.kill(pid, 0)
  } catch {
    return false
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    return stat[stat.lastIndexOf(")") + 2] !== "Z"
  } catch {
    // Gone between the two looks, or a system without /proc.
    return process.platform !== "linux"
  }
}
async function setup() {
  const db = await memoryStore()
  let now = Date.parse("2030-01-01T00:00Z")
  let created: number | undefined = 42
  const cues: string[] = []
  const make = () =>
    new Commands(
      db,
      {
        created: (address) => (address === "t2" ? created : undefined),
        notify: async (_, id) => {
          cues.push(id)
          return true
        },
      },
      () => now,
    )
  let runner = make()
  cleanup.push(async () => {
    await runner.stop()
    await db.close()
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
    db,
    make,
    setAgent: (value?: number) => {
      created = value
    },
    restart: async () => {
      await runner.stop()
      runner = make()
    },
    tick: async (ms = 0) => {
      now += ms
      await runner.tick()
    },
    async wait(
      id: string,
      predicate: (row: { status: string; output: string }) => boolean = (row) =>
        row.status !== "running",
    ) {
      for (let i = 0; i < 150; i++) {
        await runner.tick()
        const row = await get(id)
        if (predicate(row)) return row
        await Bun.sleep(10)
      }
      throw new Error(`Command did not settle: ${JSON.stringify(await get(id))}`)
    },
  }
}

test("MCP schedules a far future one-off, catches up on restart and never repeats it", async () => {
  const { call, tick, restart, wait, get } = await setup()
  const { id, next_run } = await call("schedule_command", {
    command: "printf hello",
    once_at: "2040-01-01T03:00:00+03:00",
  })
  expect(next_run).toBe("2040-01-01T00:00:00.000Z")
  await tick(Date.parse(next_run) - Date.parse("2030-01-01T00:00Z") - 1)
  expect(await get(id)).toMatchObject({ status: "waiting", runs: 0 })
  await restart()
  await tick(86400000)
  expect(await wait(id)).toMatchObject({
    status: "finished",
    runs: 1,
    output: "hello",
    next_run: null,
    exit_code: 0,
  })
  await restart()
  await tick(86400000)
  expect(await call("list_commands")).toMatchObject([{ id, runs: 1 }])
})

test("a loop waits after exit, retains failure output, and stops on cancellation", async () => {
  const { call, tick, wait, get, cues, setAgent } = await setup()
  const { id } = await call("schedule_command", {
    command: "printf error >&2; exit 7",
    every_seconds: 2,
    notify_agent: "t2",
  })
  expect(await wait(id)).toMatchObject({ status: "failed", exit_code: 7, output: "error" })
  await tick(1999)
  expect((await get(id)).runs).toBe(1)
  setAgent(43)
  await tick(1)
  expect(await wait(id)).toMatchObject({ runs: 2, output: "errorerror" })
  expect(cues).toEqual([id])
  await call("cancel_command", { id })
  await tick(99999)
  expect(await call("list_commands")).toEqual([])
})

test("a monitor publishes live output without overlapping, resumes on restart and kills its pipeline", async () => {
  const { call, tick, wait, get, cues, restart } = await setup()
  const { id } = await call("schedule_command", {
    command: `printf '%s\\n' "$$"; sleep 60 | cat`,
    monitor: true,
    notify_agent: "t2",
  })
  const first = await wait(id, (row) => !!row.output)
  expect(first.status).toBe("running")
  expect(cues).toEqual([id])
  await tick(10 * 86400000)
  expect((await get(id)).runs).toBe(1)
  await restart()
  const second = await wait(id, (row) => row.output !== first.output)
  expect(second.runs).toBe(2)
  await call("cancel_command", { id })
  await tick()
  for (const pid of second.output.trim().split("\n").map(Number)) {
    for (let i = 0; i < 100 && running(pid); i++) await Bun.sleep(10)
    expect(running(pid)).toBe(false)
  }
  expect(await call("list_commands")).toEqual([])
})

test("interrupted one-offs stay interrupted, monitors restart on exit with bounded output", async () => {
  const { call, wait, tick, restart, get } = await setup()
  const { id } = await call("schedule_command", {
    command: "sleep 60",
    once_at: "2030-01-01T00:00:01Z",
  })
  await tick(1000)
  await restart()
  await tick()
  expect(await get(id)).toMatchObject({ status: "interrupted", runs: 1, next_run: null })
  const monitor = await call("schedule_command", {
    command: "printf '%20000sEND' x",
    monitor: true,
  })
  const result = await wait(monitor.id)
  expect(result.truncated).toBe(true)
  expect(result.output.length).toBe(16384)
  expect(result.output.endsWith("END")).toBe(true)
  await tick(4999)
  expect((await get(monitor.id)).runs).toBe(1)
  await tick(1)
  expect((await wait(monitor.id)).runs).toBe(2)
})

test("invalid schedules never reach the runner", async () => {
  const { call } = await setup()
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

test("completion survives a fleet disconnect and a runner restart", async () => {
  const { call, tick, wait, restart, cues, setAgent } = await setup()
  const { id } = await call("schedule_command", {
    command: "true",
    once_at: "2030-01-01T00:00:01Z",
    notify_agent: "t2",
  })
  setAgent()
  await tick(1000)
  await wait(id)
  await restart()
  await tick()
  expect(cues).toEqual([])
  setAgent(42)
  await tick()
  await Bun.sleep(1)
  await tick()
  expect(cues).toEqual([id])
})

test("another runner waits for the old group to exit and can cancel it", async () => {
  const { call, wait, get, make, tick } = await setup()
  const { id } = await call("schedule_command", {
    command: "printf ready; sleep 60",
    monitor: true,
  })
  await wait(id, (row) => row.output === "ready")
  const next = make()
  try {
    await next.tick()
    expect(await get(id)).toMatchObject({ runs: 1, status: "running" })
    await next
      .tools()
      .find((tool) => tool.name === "cancel_command")!
      .run({ id })
    await tick()
    expect(await call("list_commands")).toEqual([])
  } finally {
    await next.stop()
  }
})

test("a transient completion write error retries without re-execution", async () => {
  const { call, tick, db, get, wait } = await setup()
  const { id } = await call("schedule_command", { command: "printf once", every_seconds: 60 })
  await db.exec(
    `CREATE FUNCTION busy() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'busy'; END $$;
     CREATE TRIGGER busy BEFORE UPDATE OF finished_ms ON scheduled_commands FOR EACH ROW EXECUTE FUNCTION busy()`,
  )
  await tick()
  await expect(wait(id)).rejects.toThrow("busy")
  await db.exec("DROP TRIGGER busy ON scheduled_commands")
  await tick()
  expect(await get(id)).toMatchObject({ runs: 1, output: "once", status: "finished" })
})

test("the last foreground exit cleans up background children with redirected pipes", async () => {
  const { call, wait } = await setup()
  const { id } = await call("schedule_command", {
    command: "sleep 60 >/dev/null 2>&1 & printf '%s' $!",
    every_seconds: 60,
  })
  const row = await wait(id)
  const pid = Number(row.output)
  expect(pid).toBeGreaterThan(1)
  for (let i = 0; i < 100 && running(pid); i++) await Bun.sleep(10)
  expect(running(pid)).toBe(false)
})
