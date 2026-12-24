import { expect, test } from "bun:test"
import { FleetWatch, parentAddress, toTerminal } from "../src/fleet.ts"
import { serveTranscriptImage } from "../src/transcript-image.ts"
import { elide, projectSlug, questionsOf, Transcripts } from "../src/transcript.ts"

/** herdr-core's file.read over a map of files, as lines from offset, at most limit. */
function core(files: Map<string, string>, pid = 42) {
  const calls: Array<string> = []
  const call = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
    calls.push(`${method} ${params.on ?? ""} ${params.path ?? params.terminal ?? ""}`)
    if (method === "terminal.get") {
      return { foreground: { pid, name: "claude", cwd: "/w/x" }, cwd: "/w/x" } as T
    }
    if (method === "file.read") {
      const text = files.get(String(params.path))
      if (text === undefined) throw new Error("no such file")
      const lines = text.split(/(?<=\n)/)
      const offset = Number(params.offset ?? 1)
      const limit = Number(params.limit ?? lines.length)
      const given = lines.slice(offset - 1, offset - 1 + limit)
      return {
        text: given.join(""),
        first: offset,
        last: offset + given.length - 1,
        lines: lines.length,
      } as T
    }
    throw new Error(`unexpected ${method}`)
  }
  return { call, calls }
}

const home = () => "/home/u"
const log = (...records: Array<unknown>) =>
  records.map((one) => `${JSON.stringify(one)}\n`).join("")

test("a terminal's session is found from Claude Code's record of its process", async () => {
  const files = new Map([
    ["/home/u/.claude/sessions/42.json", JSON.stringify({ sessionId: "s-1", cwd: "/w/x.y" })],
  ])
  const { call } = core(files)
  const session = await new Transcripts(call, home).session("t1")
  expect(session).toEqual({
    id: "s-1",
    path: "/home/u/.claude/projects/-w-x-y/s-1.jsonl",
    machine: null,
  })
  expect(projectSlug("/home/u/.throne/x")).toBe("-home-u--throne-x")
})

test("remote control's claude.ai address comes from the record's bridge session, when it is one", async () => {
  const on = new Map([
    [
      "/home/u/.claude/sessions/42.json",
      JSON.stringify({ sessionId: "s-1", cwd: "/w", bridgeSessionId: "session_01AbC" }),
    ],
  ])
  expect((await new Transcripts(core(on).call, home).session("t1"))?.remote).toBe(
    "https://claude.ai/code/session_01AbC",
  )
  const odd = new Map([
    [
      "/home/u/.claude/sessions/42.json",
      JSON.stringify({ sessionId: "s-1", cwd: "/w", bridgeSessionId: "../evil" }),
    ],
  ])
  expect((await new Transcripts(core(odd).call, home).session("t1"))?.remote).toBeUndefined()
})

test("on another machine, paths start at its home and every read goes there", async () => {
  const files = new Map([
    [".claude/sessions/42.json", JSON.stringify({ sessionId: "s-2", cwd: "/r" })],
  ])
  const { call, calls } = core(files)
  const session = await new Transcripts(call, home).session("box/t3")
  expect(session).toEqual({ id: "s-2", path: ".claude/projects/-r/s-2.jsonl", machine: "box" })
  // Every read goes to that machine (the session's own file, missing here, is checked there too).
  expect(
    calls.filter((one) => one.startsWith("file.read")).every((one) => one.includes(" box ")),
  ).toBe(true)
  expect(calls).toContain("file.read box .claude/sessions/42.json")
})

test("a session id that could leave its folder is not one", async () => {
  const files = new Map([
    ["/home/u/.claude/sessions/42.json", JSON.stringify({ sessionId: "../../x", cwd: "/w" })],
  ])
  const { call } = core(files)
  const t = new Transcripts(
    async <T>(method: string, params: Record<string, unknown>) =>
      method === "machine.exec"
        ? ({ code: 0, stdout: Buffer.from("").toString("base64") } as T)
        : call<T>(method, params),
    home,
  )
  expect(await t.session("t1")).toBeUndefined()
})

test("pages follow a cursor, leave a line being written, and start again for a new session", async () => {
  const path = "/home/u/.claude/projects/-w/s-1.jsonl"
  const files = new Map([[path, `${log({ n: 1 }, { n: 2 })}{"n":3`]])
  const { call } = core(files)
  const t = new Transcripts(call, home)
  const session = { id: "s-1", path, machine: null }
  const first = await t.page(session, "")
  expect(first.records).toEqual([{ n: 1 }, { n: 2 }])
  expect(first.cursor).toBe("s-1:3")
  files.set(path, `${log({ n: 1 }, { n: 2 }, { n: 3 })}`)
  const next = await t.page(session, first.cursor)
  expect(next).toMatchObject({ records: [{ n: 3 }], cursor: "s-1:4", more: false })
  // A cursor of another session, or one that is not a cursor, starts at the top.
  expect((await t.page(session, "s-0:3")).records.length).toBe(3)
  expect((await t.page(session, "nonsense")).records.length).toBe(3)
  // No file yet: nothing, and the cursor stays.
  expect(await t.page({ ...session, path: "/missing" }, "")).toMatchObject({
    records: [],
    cursor: "s-1:1",
  })
})

test("long strings are cut and an image's base64 never comes along", () => {
  const big = "x".repeat(40_000)
  const out = elide({
    a: big,
    image: { data: "A".repeat(5000) },
    url: `data:image/png;base64,${"A".repeat(40_000)}`,
  }) as Record<string, any>
  expect(out.a.length).toBeLessThan(33_000)
  expect(out.image.data).toBe("…")
  expect(out.url).toBe("data:image/png;base64,…")
})

// A 1x1 PNG, and an SVG claiming to be one.
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
)
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script></svg>')
const image = (bytes: Buffer, media_type = "image/png") => ({
  type: "image",
  source: { type: "base64", media_type, data: bytes.toString("base64") },
})

test("a page keeps each image as a ref, and the ref hands its bytes back alone, as a raster image only", async () => {
  const path = "/home/u/.claude/projects/-w/s-1.jsonl"
  const pasted = {
    type: "user",
    message: { content: [image(png), { type: "text", text: "Same problem, different shape." }] },
  }
  const shot = {
    type: "user",
    message: {
      content: [
        { type: "tool_result", tool_use_id: "c1", content: [image(svg, "image/png"), image(png)] },
      ],
    },
  }
  const files = new Map([[path, log({ n: 1 }, pasted, shot)]])
  const t = new Transcripts(core(files).call, home)
  const session = { id: "s-1", path, machine: null }
  const page = await t.page(session, "")
  const text = JSON.stringify(page.records)
  expect(text).not.toContain(png.toString("base64"))
  const user = page.records[1] as any
  expect(user.message.content[0]).toMatchObject({
    type: "image",
    source: { media_type: "image/png", data: "…" },
    throne_image: "s-1:2:0",
  })
  const result = (page.records[2] as any).message.content[0].content
  expect(result.map((one: any) => one.throne_image)).toEqual(["s-1:3:0", "s-1:3:1"])
  // The tail marks the same refs.
  expect(JSON.stringify((await t.tail(session)).records)).toContain('"throne_image":"s-1:3:1"')

  const serve = (ref: string, found: typeof session | null = session) =>
    serveTranscriptImage(
      new URL(`http://x/api/terminals/t1/transcript/image?ref=${encodeURIComponent(ref)}`),
      async () => found ?? undefined,
      t,
    )
  const ok = await serve("s-1:2:0")
  expect(ok.status).toBe(200)
  expect(ok.headers.get("content-type")).toBe("image/png")
  expect(ok.headers.get("x-content-type-options")).toBe("nosniff")
  expect(Buffer.from(await ok.arrayBuffer()).equals(png)).toBe(true)
  expect((await serve("s-1:3:1")).status).toBe(200)
  // An SVG is refused whatever type its record claims.
  expect((await serve("s-1:3:0")).status).toBe(415)
  // No such line, no such image, another session's ref, nonsense, no session: 404.
  for (const ref of ["s-1:99:0", "s-1:2:5", "s-0:2:0", "../x", ""])
    expect((await serve(ref)).status).toBe(404)
  expect((await serve("s-1:2:0", null)).status).toBe(404)
})

test("an omp image kept as a blob is read from the blobs beside its sessions", async () => {
  const path = "/home/u/.omp/agent/sessions/-w/2026-12-12T19-21-01-365Z_01a2.jsonl"
  const hash = "9".repeat(64)
  const block = (data: string) => ({ type: "image", data, mimeType: "image/png" })
  const prompt = (...content: Array<unknown>) => ({
    type: "message",
    message: { role: "user", content },
  })
  const files = new Map([
    [
      path,
      log(
        prompt({ type: "text", text: "same row" }, block(`blob:sha256:${hash}`)),
        prompt(block(png.toString("base64"))),
        prompt(block(`blob:sha256:${"0".repeat(64)}`)),
      ),
    ],
  ])
  const { call } = core(files)
  const read: Array<unknown> = []
  const t = new Transcripts(async <T>(method: string, params: Record<string, unknown>) => {
    if (method !== "machine.exec") return call<T>(method, params)
    read.push(params.argv)
    const found = (params.argv as Array<string>).at(-1) === `/home/u/.omp/agent/blobs/${hash}`
    return { code: found ? 0 : 1, stdout: found ? png.toString("base64") : "" } as T
  }, home)
  const session = { id: "2026-12-12T19-21-01-365Z_01a2", path, machine: null, kind: "omp" as const }
  const serve = (ref: string) =>
    serveTranscriptImage(new URL(`http://x/i?ref=${session.id}:${ref}`), async () => session, t)
  const ok = await serve("1:0")
  expect(ok.status).toBe(200)
  expect(Buffer.from(await ok.arrayBuffer()).equals(png)).toBe(true)
  // Bytes the record carries itself are served as before, without a read.
  expect((await serve("2:0")).status).toBe(200)
  expect(read.length).toBe(1)
  // A blob that is gone is no image.
  expect((await serve("3:0")).status).toBe(404)
})

test("a background agent's bookkeeping cannot bury the main turn's end or its next start", async () => {
  const session = { id: "s", path: "/t.jsonl", machine: null }
  const files = new Map<string, string>()
  const t = new Transcripts(core(files).call, home)
  const background = log(
    { type: "assistant", isSidechain: true },
    { type: "queue-operation", operation: "enqueue" },
    { type: "queue-operation", operation: "remove" },
    { type: "data-flow-records" },
    { type: "ai-title" },
  ).repeat(100)
  const ended = log({ type: "assistant" }, { type: "system", subtype: "turn_duration" })
  files.set(session.path, ended + background)
  expect(await t.turnEnded(session)).toBe(true)
  for (const next of [
    { type: "user" },
    { type: "assistant" },
    { type: "api-request" },
    { type: "queue-operation", operation: "dequeue" },
  ]) {
    files.set(session.path, ended + log(next) + background)
    expect(await t.turnEnded(session)).toBe(false)
  }
  files.set(session.path, background)
  expect(await t.turnEnded(session)).toBe(false)
  files.set(session.path, ended + '{"type":"us\n' + background)
  expect(await t.turnEnded(session)).toBe(true)
  files.set(session.path, ended + '{"type":"us')
  expect(await t.turnEnded(session)).toBe(false)
})

test("the questions a session waits on come from its last unanswered AskUserQuestion", async () => {
  const path = "/t.jsonl"
  const ask = (id: string, question: string) => ({
    type: "assistant",
    message: {
      content: [
        {
          type: "tool_use",
          id,
          name: "AskUserQuestion",
          input: {
            questions: [
              {
                header: "Color",
                question,
                multiSelect: false,
                options: [{ label: "Red" }, { label: "Blue" }],
              },
              {
                header: "Fruit",
                question: "Which?",
                multiSelect: true,
                options: [{ label: "Fig" }],
              },
            ],
          },
        },
      ],
    },
  })
  const answered = {
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "a" }] },
  }
  const files = new Map([[path, log(ask("a", "Old?"), answered, ask("b", "Which color?"))]])
  const t = new Transcripts(core(files).call, home)
  expect(await t.pendingQuestions({ id: "s", path, machine: null })).toEqual([
    { header: "Color", text: "Which color?", options: ["Red", "Blue"], multi: false },
    { header: "Fruit", text: "Which?", options: ["Fig"], multi: true },
  ])
  files.set(path, log(ask("a", "Old?"), answered))
  expect(await t.pendingQuestions({ id: "s", path, machine: null })).toBeUndefined()
  expect(questionsOf({ questions: [{ question: "x", options: [] }] })).toBeUndefined()
})

test("the fleet reports a terminal's parent, throne's title, and a dialog's questions while it is up", () => {
  expect(parentAddress("t5", "t3")).toBe("t3")
  expect(parentAddress("box/t5", "t3")).toBe("box/t3")
  expect(parentAddress("box/t5", "other/t3")).toBe("other/t3")
  expect(parentAddress("t5", null)).toBeNull()
  const raw = {
    address: "t5",
    state: "live",
    parent: "t3",
    title: "✳ Claude Code",
    labels: { "throne.title": "Fix the build" },
    status: { state: "blocked", kind: "question", msg: "answer: Q? (A · B)" },
  }
  const questions = [{ header: "", text: "Q?", options: ["A", "B"], multi: false }]
  const terminal = toTerminal(raw, { msg: "answer: Q? (A · B)", questions })
  expect(terminal).toMatchObject({ parent: "t3", title: "Fix the build" })
  expect(terminal.status?.questions).toEqual(questions)
  // Another dialog is not this one.
  expect(
    toTerminal(raw, { msg: "answer: Other? (A · B)", questions }).status?.questions,
  ).toBeUndefined()

  const fleet = new FleetWatch()
  fleet.replace(1, [raw])
  fleet.annotate("t5", "answer: Q? (A · B)", questions)
  expect(fleet.snapshot().terminals[0]?.status?.questions).toEqual(questions)
})

test("a bot's claude under a wrapper (fnox) is found through its claude child", async () => {
  const files = new Map([
    ["/home/u/.claude/sessions/77.json", JSON.stringify({ sessionId: "s-bot", cwd: "/b/eba" })],
  ])
  const base = core(files).call
  const asked: Array<unknown> = []
  const call = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
    if (method === "terminal.get") {
      return { foreground: { pid: 42, name: "fnox", cwd: "/b/eba" }, cwd: "/b/eba" } as T
    }
    if (method === "machine.exec") {
      asked.push(params.argv)
      return { code: 0, stdout: Buffer.from("77\n").toString("base64") } as T
    }
    return base<T>(method, params)
  }
  const session = await new Transcripts(call, home).session("t1")
  expect(asked[0]).toEqual(["pgrep", "-P", "42", "-x", "claude"])
  expect(session?.id).toBe("s-bot")
})

test("a chat opens on the newest page at once and reads back page by page to the first record", async () => {
  const lines = Array.from({ length: 450 }, (_, at) =>
    JSON.stringify({ type: "user", n: at + 1, message: { content: `m${at + 1}` } }),
  )
  // The last line is still being written: no line end yet.
  const text = `${lines.join("\n")}\n{"type":"assist`
  const files = new Map([
    ["/home/u/.claude/sessions/42.json", JSON.stringify({ sessionId: "s-1", cwd: "/w/x" })],
    ["/home/u/.claude/projects/-w-x/s-1.jsonl", text],
  ])
  const t = new Transcripts(core(files).call, home)
  const session = (await t.session("t1"))!
  const numbers = (page: { records: ReadonlyArray<unknown> }) =>
    page.records.map((one) => (one as { n: number }).n)

  // The last 200 lines, less the one still being written (following picks it up).
  const tail = await t.tail(session)
  expect(numbers(tail)).toEqual(Array.from({ length: 199 }, (_, at) => 252 + at))
  expect(tail.cursor).toBe("s-1:451")
  expect(tail.older).toBe("s-1:252")
  // Records come through whole: a page's strings are cut only when long.
  expect(tail.records.at(-1)).toEqual({ type: "user", n: 450, message: { content: "m450" } })

  const back = await t.before(session, tail.older!)
  expect(numbers(back)).toEqual(Array.from({ length: 200 }, (_, at) => 52 + at))
  expect(back.older).toBe("s-1:52")
  const first = await t.before(session, back.older!)
  expect(numbers(first)).toEqual(Array.from({ length: 51 }, (_, at) => 1 + at))
  expect(first.older).toBeNull()

  // The forward page from the tail's cursor is the line once it is whole.
  files.set("/home/u/.claude/projects/-w-x/s-1.jsonl", `${text}"}\n`)
  const next = await t.page(session, tail.cursor)
  expect(next.records).toEqual([{ type: "assist" }])
  // Another session's cursor reads nothing back.
  expect((await t.before(session, "other:12")).records).toEqual([])
})

test("a forked resume shows the session it resumed until its own file is written", async () => {
  const files = new Map([
    ["/home/u/.claude/sessions/42.json", JSON.stringify({ sessionId: "s-new", cwd: "/w" })],
    ["/home/u/.claude/projects/-w/s-old.jsonl", log({ type: "user" })],
  ])
  const base = core(files)
  const call = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
    if (method === "machine.exec") {
      const argv = "claude\n--resume\ns-old\n--fork-session\n"
      return { code: 0, stdout: Buffer.from(argv).toString("base64") } as T
    }
    return base.call<T>(method, params)
  }
  const forked = await new Transcripts(call, home).session("t1")
  expect(forked).toEqual({
    id: "s-old",
    path: "/home/u/.claude/projects/-w/s-old.jsonl",
    machine: null,
  })
  // Once the new session has its file, it is the one read.
  files.set("/home/u/.claude/projects/-w/s-new.jsonl", log({ type: "user" }))
  const own = await new Transcripts(call, home).session("t1")
  expect(own?.id).toBe("s-new")
})

test("a session too large for file.read (a long-lived bot's) is still read, tail and pages alike", async () => {
  const { appendFileSync, mkdtempSync, statSync, writeFileSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const dir = mkdtempSync(join(tmpdir(), "throne-large-"))
  try {
    const big = join(dir, "s-big.jsonl")
    const lines = Array.from({ length: 300 }, (_, at) =>
      JSON.stringify({ type: "assistant", n: at + 1, message: { content: `é${at + 1}` } }),
    )
    writeFileSync(big, `${lines.join("\n")}\n`)
    // A bot: claude under fnox, resumed (not forked) into the session it names.
    const files = new Map([
      ["/home/u/.claude/sessions/77.json", JSON.stringify({ sessionId: "s-big", cwd: "/b/j" })],
    ])
    const base = core(files).call
    /** Each large read's first line, how many, and the known line and byte it counts from. */
    const reads: Array<ReadonlyArray<string>> = []
    const call = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
      if (method === "terminal.get") {
        return { foreground: { pid: 42, name: "fnox", cwd: "/b/j" }, cwd: "/b/j" } as T
      }
      if (method === "file.read" && params.path === "/home/u/.claude/projects/-b-j/s-big.jsonl") {
        // herdr-core's refusal, whatever lines are asked for.
        throw Object.assign(new Error(`${big} is over 64 MB`), { kind: "invalid_params" })
      }
      if (method === "machine.exec") {
        const argv = params.argv as Array<string>
        if (argv[0] === "pgrep")
          return { code: 0, stdout: Buffer.from("77\n").toString("base64") } as T
        if (argv[0] === "sh" && argv[2].includes("/proc/")) {
          const cmd = "claude\n--resume\ns-big\n"
          return { code: 0, stdout: Buffer.from(cmd).toString("base64") } as T
        }
        // The large read, run for real on the test file.
        reads.push(argv.slice(5))
        const ran = Bun.spawnSync([...argv.slice(0, 4), big, ...argv.slice(5)])
        return { code: ran.exitCode, stdout: Buffer.from(ran.stdout).toString("base64") } as T
      }
      return base<T>(method, params)
    }
    const t = new Transcripts(call, home)
    const session = (await t.session("t1"))!
    expect(session.id).toBe("s-big")
    const numbers = (page: { records: ReadonlyArray<unknown> }) =>
      page.records.map((one) => (one as { n: number }).n)
    const tail = await t.tail(session)
    expect(numbers(tail)).toEqual(Array.from({ length: 200 }, (_, at) => 101 + at))
    expect(tail.records.at(-1)).toEqual({ type: "assistant", n: 300, message: { content: "é300" } })
    expect(tail.cursor).toBe("s-big:301")
    expect(numbers(await t.before(session, tail.older!))).toEqual(
      Array.from({ length: 100 }, (_, at) => 1 + at),
    )
    expect(numbers(await t.page(session, "s-big:299"))).toEqual([299, 300])
    // The newest page is one run of the machine's tools, and following the
    // file reads what was added from where the last read ended.
    reads.length = 0
    expect(numbers(await t.tail(session))).toEqual(Array.from({ length: 200 }, (_, at) => 101 + at))
    expect(reads).toEqual([["0", "200", "301", String(statSync(big).size)]])
    const size = statSync(big).size
    appendFileSync(
      big,
      `${JSON.stringify({ type: "assistant", n: 301 })}\n${JSON.stringify({ type: "assistant", n: 302 }).slice(0, 9)}`,
    )
    reads.length = 0
    const next = await t.page(session, tail.cursor)
    // A line still being written is left for the next read.
    expect(numbers(next)).toEqual([301])
    expect(next.cursor).toBe("s-big:302")
    expect(reads).toEqual([["301", "200", "301", String(size)]])
    // A file that shrank (another took its place) is counted from its start again.
    writeFileSync(big, `${lines.slice(0, 3).join("\n")}\n`)
    expect(numbers(await t.tail(session))).toEqual([1, 2, 3])
    expect(numbers(await t.page(session, "s-big:3"))).toEqual([3])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
