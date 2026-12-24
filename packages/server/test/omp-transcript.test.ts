import { expect, test } from "bun:test"
import { mkdir, mkdtemp, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ompPlanningId,
  ompSessionPath,
  ompSessionScript,
  ompToClaude,
} from "../src/omp-transcript.ts"
import { Transcripts } from "../src/transcript.ts"

// Records shaped as omp 17 writes them (the content is made up).
const header = {
  type: "session",
  version: 3,
  id: "01a2",
  timestamp: "2026-11-28T23:08:07Z",
  cwd: "/w",
}
test("only a unique completed handoff connects planning history", () => {
  const path = "local://review.md"
  const candidate = (id: string, cwd = "/w") =>
    [
      id,
      ...[
        { ...header, timestamp: "2026-11-28T23:09:01Z" },
        { data: { approvedPlanFilePath: path } },
        { ...header, cwd },
        { mode: "plan", data: { planFilePath: path } },
        { mode: "none", timestamp: "2026-11-28T23:09:00Z" },
      ].map((record) => JSON.stringify(record)),
    ].join("\n")
  const valid = candidate("original")
  expect(
    ompPlanningId([candidate("other", "/elsewhere"), "broken\n{\n\n\n\n", valid].join("\n")),
  ).toBe("original")
  expect(ompPlanningId(`${valid}\n${candidate("also-valid")}`)).toBeUndefined()
})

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

test("Chat reads omp's qualified model and configured thinking level without provider payloads", () => {
  expect(
    ompToClaude({ type: "model_change", model: "example/fast", credentialId: "private" }),
  ).toEqual([{ type: "model_change", model: "example/fast" }])
  const level = { type: "thinking_level_change", thinkingLevel: "high", configured: "auto" }
  expect(ompToClaude(level)).toEqual([level])
  for (const model of ["fast", "example/fast"]) {
    const message = { ...reply.message, provider: "example", model }
    expect(ompToClaude({ ...reply, message })[0]).toMatchObject({
      message: { model: "example/fast" },
    })
  }
})

test("Chat reads how full omp's context is from the last turn's tokens, without its cost", () => {
  const message = {
    ...reply.message,
    provider: "example",
    model: "fast",
    usage: {
      input: 2,
      output: 180,
      cacheRead: 18_192,
      cacheWrite: 48_461,
      totalTokens: 66_835,
      cost: { input: 0.1, output: 0.2, cacheRead: 0.3, cacheWrite: 0.4, total: 1 },
    },
  }
  const [record] = ompToClaude({ ...reply, message }) as Array<{
    message: { usage?: Record<string, number> }
  }>
  expect(record!.message.usage).toEqual({
    input_tokens: 2,
    output_tokens: 180,
    cache_read_input_tokens: 18_192,
    cache_creation_input_tokens: 48_461,
  })
  const empty = {
    ...reply,
    message: {
      ...message,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
    },
  }
  const [aborted] = ompToClaude(empty) as Array<{ message: { usage?: unknown } }>
  expect(aborted!.message.usage).toBeUndefined()
})

// A background task launch, the agents it started, and their ends.
const taskCall = {
  type: "message",
  id: "a3",
  parentId: "r1",
  timestamp: "2026-12-12T18:42:00Z",
  message: {
    role: "assistant",
    model: "m",
    content: [
      {
        type: "toolCall",
        id: "c3",
        name: "task",
        arguments: {
          prompt: "split the work",
          tasks: [
            { description: "Fix the parser", prompt: "fix it" },
            { description: "Write tests", prompt: "test it" },
          ],
        },
      },
    ],
  },
}
const taskResult = {
  type: "message",
  id: "r3",
  parentId: "a3",
  timestamp: "2026-12-12T18:42:01Z",
  message: {
    role: "toolResult",
    toolCallId: "c3",
    toolName: "task",
    content: [{ type: "text", text: "Spawned 2 background agents." }],
    isError: false,
    details: {
      async: { type: "task", state: "running", jobId: "Alpha", jobIds: ["Alpha", "Beta"] },
      progress: [
        {
          index: 0,
          id: "Alpha",
          agent: "task",
          status: "pending",
          assignment: "Fix the parser",
          task: "Complete assignment: fix the parser",
          recentOutput: "a private update",
          tokens: 12,
        },
        {
          index: 1,
          id: "Beta",
          agent: "task",
          status: "running",
          assignment: "Write tests",
          task: "Complete assignment: write tests",
        },
      ],
      results: [{ output: "a private result" }],
    },
  },
}
const finishedTask = {
  ...taskResult,
  message: {
    ...taskResult.message,
    details: {
      ...taskResult.message.details,
      async: { type: "task", state: "completed", jobId: "Alpha", jobIds: ["Alpha", "Beta"] },
      progress: [
        { id: "Alpha", status: "completed" },
        { id: "Beta", status: "failed" },
      ],
    },
  },
}

test("a running task result lists its agents for the chat, with no private payload", () => {
  const [call] = ompToClaude(taskCall) as Array<{
    message: { content: Array<Record<string, unknown>> }
  }>
  expect(call!.message.content[0]).toMatchObject({
    type: "tool_use",
    id: "c3",
    name: "Task",
    input: {
      tasks: [
        { description: "Fix the parser", prompt: "fix it" },
        { description: "Write tests", prompt: "test it" },
      ],
    },
  })
  const records = ompToClaude(taskResult) as Array<{
    message: { content: Array<Record<string, unknown>> }
  }>
  expect(records).toHaveLength(1)
  const block = records[0]!.message.content[0]!
  expect(block).toMatchObject({
    type: "tool_result",
    tool_use_id: "c3",
    is_error: false,
    content: [{ type: "text", text: "Spawned 2 background agents." }],
    throne_agents: [
      { id: "Alpha", text: "Fix the parser" },
      { id: "Beta", text: "Write tests" },
    ],
  })
  expect(JSON.stringify(block)).not.toContain("private")
  expect(JSON.stringify(block)).not.toContain("recentOutput")
})

test("a running task with no progress list still names the job it started", () => {
  const [record] = ompToClaude({
    type: "message",
    message: {
      ...taskResult.message,
      details: { async: { type: "task", state: "running", jobId: "Solo" } },
    },
  }) as Array<{ message: { content: Array<Record<string, unknown>> } }>
  expect(record!.message.content[0]).toMatchObject({ throne_agents: [{ id: "Solo", text: "" }] })
})

test("a finished task result writes each agent's end, once, and lists no running agents", () => {
  const records = ompToClaude(finishedTask)
  expect(records.slice(1)).toEqual([
    { type: "throne-agent-end", id: "Alpha", status: "completed" },
    { type: "throne-agent-end", id: "Beta", status: "failed" },
  ])
  const [started] = records as Array<{ message: { content: Array<Record<string, unknown>> } }>
  expect(started!.message.content[0]).not.toHaveProperty("throne_agents")
})

test("a task job's result closes it; shells and running jobs are left alone", () => {
  const jobResult = {
    type: "custom",
    customType: "job_result",
    id: "j1",
    parentId: "a3",
    timestamp: "2026-12-12T18:43:00Z",
    data: {
      toolCallId: "c3",
      toolName: "task",
      result: {
        details: {
          async: { type: "task", state: "completed", jobId: "Alpha", jobIds: ["Alpha", "Beta"] },
          progress: [
            { id: "Alpha", status: "completed" },
            { id: "Beta", status: "failed" },
            { id: "Alpha", status: "completed" },
            { id: "Gamma", status: "running" },
          ],
        },
        content: [{ type: "text", text: "a private result" }],
      },
    },
  }
  expect(ompToClaude(jobResult)).toEqual([
    { type: "throne-agent-end", id: "Alpha", status: "completed" },
    { type: "throne-agent-end", id: "Beta", status: "failed" },
  ])
  expect(
    ompToClaude({
      type: "custom",
      customType: "job_result",
      data: {
        result: {
          details: {
            async: { type: "bash", state: "completed", jobId: "ls" },
            progress: [{ id: "ls", status: "completed" }],
          },
        },
      },
    }),
  ).toEqual([])
})

test("an async-result closes its task jobs, including ones written before status was", () => {
  expect(
    ompToClaude({
      type: "custom_message",
      customType: "async-result",
      id: "am1",
      details: {
        jobs: [
          { jobId: "Alpha", type: "task", status: "completed" },
          { jobId: "Beta", type: "task", status: "failed" },
          { jobId: "ls", type: "bash", status: "completed" },
          { jobId: "Gamma", type: "task", status: "running" },
          { jobId: "Alpha", type: "task", status: "completed" },
        ],
      },
    }),
  ).toEqual([
    { type: "throne-agent-end", id: "Alpha", status: "completed" },
    { type: "throne-agent-end", id: "Beta", status: "failed" },
  ])
  expect(
    ompToClaude({
      type: "custom_message",
      customType: "async-result",
      id: "am2",
      details: { jobs: [{ jobId: "Old", type: "task", label: "Old", durationMs: 9 }] },
    }),
  ).toEqual([{ type: "throne-agent-end", id: "Old", status: "completed" }])
})

test("a wait result keeps its output and closes the task jobs it saw finish", () => {
  const records = ompToClaude({
    type: "message",
    id: "w1",
    parentId: "a3",
    timestamp: "2026-12-12T18:44:00Z",
    message: {
      role: "toolResult",
      toolCallId: "c4",
      toolName: "wait",
      content: [{ type: "text", text: "Alpha finished" }],
      isError: false,
      details: {
        jobs: [
          { type: "task", id: "Alpha", status: "completed" },
          { type: "bash", id: "ls", status: "completed" },
          { type: "task", id: "Beta", status: "running" },
        ],
      },
    },
  })
  expect(records[0]).toMatchObject({
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "c4",
          content: [{ type: "text", text: "Alpha finished" }],
        },
      ],
    },
  })
  expect(records.slice(1)).toEqual([{ type: "throne-agent-end", id: "Alpha", status: "completed" }])
})

test("a session that exits ends whatever its agents were still running", () => {
  expect(
    ompToClaude({
      type: "custom",
      customType: "session_exit",
      data: { kind: "signal", reason: "sighup", recordedAt: "2026-12-12T18:45:00Z" },
    }),
  ).toEqual([{ type: "throne-agents-end" }])
})

test("the shell names a process's session: its open file, else its folder's newest bucket file started after it", async () => {
  const home = await mkdtemp(join(tmpdir(), "throne-omp-"))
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
    const bound = Bun.spawnSync(["sh", "-c", ompSessionScript, "sh", String(proc.pid), "bound"], {
      env: { ...process.env, HOME: home },
    })
    expect(bound.stdout.toString()).toBe("")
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
  const home = await mkdtemp(join(tmpdir(), "throne-omp-"))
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

test("ask routing reads the live omp import, not chat's cached session or mentions after import", async () => {
  const home = await mkdtemp(join(tmpdir(), "throne-import-"))
  const bucket = join(home, ".omp", "agent", "sessions", "-proj")
  await mkdir(bucket, { recursive: true })
  let path = join(bucket, "old.jsonl")
  const call = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
    if (method === "terminal.get") return { foreground: { pid: 42, name: "omp" } } as T
    const argv = params.argv as string[]
    const stdout = argv[0] === "awk" ? Bun.spawnSync(argv).stdout : Buffer.from(path)
    return { code: 0, stdout: stdout.toString("base64") } as T
  }
  const transcripts = new Transcripts(call, () => home)
  expect((await transcripts.session("t7"))?.id).toBe("old")
  path = join(bucket, "new.jsonl")
  const message = (role: string, text: string) => ({
    type: "message",
    id: "claude-example-tool-1",
    message: { role, content: [{ type: "text", text }] },
  })
  const marker = {
    type: "custom",
    customType: "foreign_session_import",
    data: { source: "claude", sourceId: "original" },
  }
  const records = [
    message("user", "aask_mention"),
    message("toolResult", '{"ask_id":"aask_real-1"}'),
    marker,
    message("toolResult", "aask_later"),
  ]
  const save = () => writeFile(path, records.map((one) => JSON.stringify(one)).join("\n") + "\n")
  await save()
  expect(await transcripts.askSession("t7")).toMatchObject({
    id: "new",
    imported: { session: "original", asks: new Set(["aask_real-1"]) },
  })
  marker.data.source = "other"
  await save()
  expect(await transcripts.askSession("t7")).toMatchObject({ id: "new", imported: undefined })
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

test("omp todo results carry the current phases, not just the operation that changed them", () => {
  const snapshot = (phases: unknown[], isError = false) =>
    ompToClaude({
      type: "message",
      message: { ...result.message, toolName: "todo", details: { op: "done", phases }, isError },
    })[0]
  const read = { content: "Read", status: "completed" }
  const fix = { content: "Fix", status: "in_progress" }
  expect(
    snapshot([
      { name: "Plan", tasks: [read] },
      { name: "Build", tasks: [fix] },
    ]),
  ).toMatchObject({
    message: {
      content: [
        {
          throne_todos: [
            { ...read, phase: "Plan" },
            { ...fix, phase: "Build" },
          ],
        },
      ],
    },
  })
  expect(snapshot([])).toMatchObject({ message: { content: [{ throne_todos: [] }] } })
  expect(snapshot([], true)).not.toHaveProperty("message.content.0.throne_todos")
})
