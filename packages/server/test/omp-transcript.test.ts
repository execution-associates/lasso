import { expect, test } from "bun:test"
import { mkdir, mkdtemp, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ompSessionPath, ompSessionScript, ompToClaude } from "../src/omp-transcript.ts"
import { Transcripts } from "../src/transcript.ts"

// Records shaped as omp 17 writes them (the content is made up).
const header = {
  type: "session",
  version: 3,
  id: "01a2",
  timestamp: "2026-11-28T23:08:07Z",
  cwd: "/w",
}
const user = {
  type: "message",
  id: "u1",
  parentId: "p0",
  timestamp: "2026-11-28T23:08:08Z",
  message: {
    role: "user",
    content: [{ type: "text", text: "count the files" }],
    attribution: "user",
  },
}
const assistant = {
  type: "message",
  id: "a1",
  parentId: "u1",
  timestamp: "2026-11-28T23:08:09Z",
  message: {
    role: "assistant",
    model: "deepseek-v4.1-flash",
    content: [
      { type: "thinking", thinking: "list them", thinkingSignature: "x" },
      {
        type: "toolCall",
        id: "c1",
        name: "bash",
        arguments: { command: "ls | wc -l" },
        intent: "count",
      },
      { type: "toolCall", id: "c2", name: "read", arguments: { path: "/w/a.txt" } },
    ],
    stopReason: "toolUse",
  },
}
const result = {
  type: "message",
  id: "r1",
  parentId: "a1",
  timestamp: "2026-11-28T23:08:10Z",
  message: {
    role: "toolResult",
    toolCallId: "c1",
    toolName: "bash",
    content: [{ type: "text", text: "3" }],
    isError: false,
  },
}
const reply = {
  type: "message",
  id: "a2",
  parentId: "r1",
  timestamp: "2026-11-28T23:08:11Z",
  message: {
    role: "assistant",
    model: "m",
    content: [{ type: "text", text: "There are 3 files." }],
  },
}
const bookkeeping = [
  header,
  { type: "model_change", id: "m1", parentId: null, model: "x" },
  { type: "custom_message", id: "c9", parentId: "u1", customType: "reminder", content: "…" },
  {
    type: "message",
    id: "d1",
    parentId: "u1",
    message: { role: "developer", content: [{ type: "text", text: "system" }] },
  },
]

test("omp's records read as Claude Code's: user, thinking, tool calls by Claude's names, their results, the reply", () => {
  expect(ompToClaude(user)).toEqual([
    {
      uuid: "u1",
      timestamp: user.timestamp,
      type: "user",
      message: { role: "user", content: [{ type: "text", text: "count the files" }] },
    },
  ])
  const [said] = ompToClaude(assistant) as Array<{
    message: { content: Array<Record<string, unknown>> }
  }>
  expect(said!.message.content).toEqual([
    { type: "thinking", thinking: "list them" },
    { type: "tool_use", id: "c1", name: "Bash", input: { command: "ls | wc -l" } },
    {
      type: "tool_use",
      id: "c2",
      name: "Read",
      input: { path: "/w/a.txt", file_path: "/w/a.txt" },
    },
  ])
  expect(ompToClaude(result)[0]).toMatchObject({
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "c1",
          content: [{ type: "text", text: "3" }],
          is_error: false,
        },
      ],
    },
  })
  expect(ompToClaude(reply)[0]).toMatchObject({
    type: "assistant",
    message: { content: [{ type: "text", text: "There are 3 files." }] },
  })
  for (const one of bookkeeping) expect(ompToClaude(one)).toEqual([])
})

test("the shell names a process's session: its open file, else its folder's newest bucket file started after it", async () => {
  const home = await mkdtemp(join(tmpdir(), "lasso-omp-"))
  const work = join(home, "scratch", "proj")
  await mkdir(work, { recursive: true })
  const proc = Bun.spawn(["sleep", "30"], { cwd: work })
  try {
    const bucket = join(home, ".omp", "agent", "sessions", "-scratch-proj")
    await mkdir(bucket, { recursive: true })
    await Bun.sleep(20)
    const file = join(bucket, "2026-11-28T23-08-07-093Z_01a2246a-7835.jsonl")
    await writeFile(file, `${JSON.stringify(header)}\n`)
    const run = Bun.spawnSync(["sh", "-c", ompSessionScript, "sh", String(proc.pid)], {
      env: { ...process.env, HOME: home },
    })
    const named = run.stdout.toString().trim()
    expect(named).toBe(file)
    expect(ompSessionPath(named)).toBe(file)
    expect(ompSessionPath("/etc/passwd")).toBeUndefined()
    // A file from before the process (an earlier session in that folder) is not its session.
    const before = new Date(Date.now() - 60_000)
    await utimes(file, before, before)
    const stale = Bun.spawnSync(["sh", "-c", ompSessionScript, "sh", String(proc.pid)], {
      env: { ...process.env, HOME: home },
    })
    expect(stale.stdout.toString().trim()).toBe("")
  } finally {
    proc.kill()
  }
})

test("a subagent's file held open before the session's own is passed over for the session's", async () => {
  const home = await mkdtemp(join(tmpdir(), "lasso-omp-"))
  const bucket = join(home, ".omp", "agent", "sessions", "-proj")
  const id = "2026-12-12T04-26-55-890Z_01a26881-0612"
  await mkdir(join(bucket, id), { recursive: true })
  const main = join(bucket, `${id}.jsonl`)
  const sub = join(bucket, id, "ChatSurface.jsonl")
  await writeFile(main, `${JSON.stringify(header)}\n`)
  await writeFile(sub, `${JSON.stringify(header)}\n`)
  // fd 3 (the subagent's) is listed before fd 4 (the session's), as omp held them.
  const proc = Bun.spawn(["sh", "-c", 'exec 3<"$1" 4<"$2"; exec sleep 30', "sh", sub, main])
  try {
    await Bun.sleep(50)
    const run = Bun.spawnSync(["sh", "-c", ompSessionScript, "sh", String(proc.pid)], {
      env: { ...process.env, HOME: home },
    })
    expect(run.stdout.toString().trim()).toBe(main)
  } finally {
    proc.kill()
  }
})

test("a terminal running omp under its shell is read as an omp session, page by page as Claude Code records", async () => {
  const path = "/home/u/.omp/agent/sessions/-w/2026-11-28T23-08-07-093Z_01a2.jsonl"
  const text = [header, user, assistant, result, reply, ...bookkeeping]
    .map((one) => `${JSON.stringify(one)}\n`)
    .join("")
  const call = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
    if (method === "terminal.get")
      return { foreground: { pid: 7, name: "bash", cwd: "/w" }, cwd: "/w" } as T
    if (method === "machine.exec") {
      const argv = params.argv as Array<string>
      const out =
        argv[0] === "pgrep" ? (argv.at(-1) === "omp" ? "8\n" : "") : argv[0] === "sh" ? path : ""
      return { code: 0, stdout: Buffer.from(out).toString("base64") } as T
    }
    if (method === "file.read") {
      const lines = text.split(/(?<=\n)/)
      const offset = Number(params.offset ?? 1)
      const given = lines.slice(offset - 1, offset - 1 + Number(params.limit ?? lines.length))
      return {
        text: given.join(""),
        first: offset,
        last: offset + given.length - 1,
        lines: lines.length,
      } as T
    }
    throw new Error(`unexpected ${method}`)
  }
  const transcripts = new Transcripts(call, () => "/home/u")
  const session = await transcripts.session("t1")
  expect(session).toEqual({ id: "2026-11-28T23-08-07-093Z_01a2", path, machine: null, kind: "omp" })
  const page = await transcripts.page(session!, "")
  expect((page.records as Array<{ type: string }>).map((one) => one.type)).toEqual([
    "user",
    "assistant",
    "user",
    "assistant",
  ])
  expect(await transcripts.pendingQuestions(session!)).toBeUndefined()
})
