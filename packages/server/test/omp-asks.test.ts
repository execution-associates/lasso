import { afterEach, expect, test } from "bun:test"
import { AgentAsks } from "../src/agent-asks.ts"
import { serveAgentAsks } from "../src/agent-asks-http.ts"
import { registerOmpAsks } from "../src/omp-asks.js"
import type { Db } from "@throne/chat-server/pg"
import { memoryStore } from "../src/store.ts"

const servers: Array<{ stop: (force?: boolean) => void }> = []
const dbs: Db[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) server.stop(true)
  await Promise.all(dbs.splice(0).map((db) => db.close()))
})

const nativeResult = {
  content: [{ type: "text", text: "User answers:\n{}" }],
  details: { answers: [] },
}

/** Throne for real: the ask routes over HTTP, with no undo window to wait out. */
const serve = async (failFirstRead = false) => {
  const db = await memoryStore()
  dbs.push(db)
  const asks = new AgentAsks(db, { undoMs: 0 })
  const filed: string[] = []
  const paths: string[] = []
  const arrival = Promise.withResolvers<string[]>()
  const reading = Promise.withResolvers<void>()
  let want = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      paths.push(url.pathname)
      if (/^\/api\/agent-asks\/mine\/[^/]+$/.test(url.pathname)) {
        reading.resolve()
        if (failFirstRead) {
          failFirstRead = false
          return new Response(null, { status: 503 })
        }
      }
      return (
        (await serveAgentAsks(request, url, {
          asks,
          terminals: () => [],
          filed: (id) => {
            filed.push(id)
            if (filed.length === want) arrival.resolve([...filed])
          },
        })) ?? new Response("not found", { status: 404 })
      )
    },
  })
  servers.push(server)
  return {
    asks,
    filed,
    paths,
    arrival,
    reading,
    expect: (n: number) => {
      want = n
    },
    url: `http://127.0.0.1:${server.port}`,
    stop: () => server.stop(true),
  }
}

interface AskTool {
  execute: (
    id: string,
    params: { html: string },
    signal: AbortSignal | undefined,
    update: undefined,
    ctx: unknown,
  ) => Promise<unknown>
}

type Native = (params: unknown, options?: { signal?: AbortSignal }) => Promise<unknown>

/** omp's dialog: it fails only when the call is aborted. */
const openNative: Native = (_params, options) => {
  const gate = Promise.withResolvers<unknown>()
  options?.signal?.addEventListener(
    "abort",
    () => gate.reject(new Error("Ask input was cancelled")),
    {
      once: true,
    },
  )
  return gate.promise
}

const register = (url: string, native: Native) => {
  let tool: AskTool | undefined
  registerOmpAsks(
    {
      zod: { object: (shape: unknown) => shape, string: () => "string" },
      on() {},
      // The factory's registration shape.
      registerTool: (one: unknown) => {
        tool = one as AskTool
      },
    },
    url,
    "t7",
    () => "2026-12-12T04-00-00-000Z_01a2",
  )
  return (html: string, ctx: Record<string, unknown> = {}, signal?: AbortSignal) =>
    tool!.execute("call-1", { html }, signal, undefined, {
      mode: "tui",
      hasUI: true,
      agent: { kind: "main" },
      invokeTool: native,
      ...ctx,
    })
}

const review = {
  reviewId: "review-1",
  planContent: `# Release\n\n${"A detailed step.\n".repeat(500)}\nCheck the deployment.`,
  options: [
    { id: "execute", label: "Approve and start fresh", disabled: false },
    { id: "keep", label: "Keep context", disabled: true },
    { id: "refine", label: "Refine", disabled: false },
    { id: "save", label: "Save", disabled: false },
  ],
}

const reviewSession = (url: string, rejectApproval = false) => {
  const handlers = new Map<string, (event: typeof review, ctx: unknown) => unknown>()
  const resolved = Promise.withResolvers<unknown[]>()
  registerOmpAsks(
    {
      on: (name: string, handler: (event: typeof review, ctx: unknown) => unknown) =>
        handlers.set(name, handler),
      zod: { object: (shape: unknown) => shape, string: () => "string" },
      registerTool() {},
    },
    url,
    "t7",
    () => "session",
  )
  const ctx = {
    mode: "tui",
    hasUI: true,
    agent: { kind: "main" },
    resolvePlanReview: (...args: unknown[]) => {
      if (rejectApproval && args[1] === "execute") return false
      resolved.resolve(args)
      return true
    },
    getPendingPlanReview: () => ({ ...review, options: [] }),
  }
  return {
    open: () => handlers.get("plan_review_requested")!(review, ctx),
    close: () => handlers.get("plan_review_resolved")!(review, ctx),
    resolved: resolved.promise,
  }
}

for (const approval of [true, false]) {
  test(`omp plan review returns ${approval ? "approval" : "feedback"} to the native review`, async () => {
    const throne = await serve()
    const session = reviewSession(throne.url)
    throne.expect(1)
    await session.open()
    const [id] = await throne.arrival.promise
    const ask = await throne.asks.get(id!)
    expect(ask.why).toContain(review.planContent)
    expect(ask.options).toEqual([{ id: "execute", label: "Approve and start fresh" }])
    await throne.asks.answer(id!, approval ? { choice: "execute" } : { other: "Add rollback" })
    expect(await session.resolved).toEqual(
      approval ? ["review-1", "execute"] : ["review-1", "refine", { feedback: "Add rollback" }],
    )
    await session.close()
  })
}

test("a temporary Inbox outage and a rejected approval leave the review answerable", async () => {
  const throne = await serve(true)
  const session = reviewSession(throne.url, true)
  throne.expect(2)
  session.open()
  await throne.reading.promise
  await throne.asks.answer(throne.filed[0]!, { choice: "execute" })
  const [, replacement] = await throne.arrival.promise
  expect((await throne.asks.get(replacement!)).options).toEqual([])
  await throne.asks.answer(replacement!, { other: "Use a smaller model" })
  expect(await session.resolved).toEqual([
    "review-1",
    "refine",
    { feedback: "Use a smaller model" },
  ])
  await session.close()
})

test("a terminal decision withdraws even a plan ask still being filed", async () => {
  const throne = await serve()
  const session = reviewSession(throne.url)
  session.open()
  await session.close()
  expect(throne.filed).toHaveLength(1)
  expect(await throne.asks.listOpen()).toEqual([])
})

const postgres = `Postgres: ${"Keep the existing database and its backups. ".repeat(5)}Recommended.`
const form = `<p>Ignore me</p>
<form>
  <fieldset>
    <legend>Which database?</legend>
    <label><input type="radio" name="db" value="postgres" checked> ${postgres}</label>
    <label><input type="radio" name="db" value="sqlite"> SQLite</label>
  </fieldset>
  <label>Region <select name="region"><option value="eu">Europe</option><option value="us">United States &amp; Canada</option></select></label>
  <label>Notes <textarea name="notes"></textarea></label>
</form>`

test("a form's fields become hook asks, and throne's answers come back as omp's form data", async () => {
  const throne = await serve()
  const run = register(throne.url, openNative)
  throne.expect(3)
  const running = run(form)
  for (const id of await throne.arrival.promise) {
    const ask = await throne.asks.get(id)
    if (ask.question === "Which database?")
      await throne.asks.answer(id, { choice: ask.options[1]?.id })
    else if (ask.question === "Region") await throne.asks.answer(id, { choice: ask.options[0]?.id })
    else await throne.asks.answer(id, { other: "ship it" })
  }
  const result = (await running) as { content: Array<{ text: string }>; details: unknown }

  const filed = await Promise.all(throne.filed.map((id) => throne.asks.get(id)))
  expect(filed.map((ask) => ask.question)).toEqual(["Which database?", "Region", "Notes"])
  expect(filed.map((ask) => ask.agent.source)).toEqual(["hook", "hook", "hook"])
  expect(filed[0]?.options.map((one) => one.label)).toEqual([postgres, "SQLite"])
  expect(filed[1]?.options.map((one) => one.label)).toEqual(["Europe", "United States & Canada"])
  expect(filed.map((ask) => ask.allow_other)).toEqual([true, false, true])
  // One form is one dialog: the Inbox draws one card for it, with one Submit.
  expect(filed.map((ask) => ask.group?.index)).toEqual([0, 1, 2])
  expect(new Set(filed.map((ask) => `${ask.group?.key}/${ask.group?.size}`)).size).toBe(1)
  expect(filed[0]?.group?.size).toBe(3)
  expect(await throne.asks.listOpen()).toEqual([])
  expect(throne.paths.some((path) => path.endsWith("/wait"))).toBe(false)

  expect(result.content[0]?.text).toBe(
    `User answers:\n${JSON.stringify({ db: "sqlite", region: "eu", notes: "ship it" }, null, 2)}`,
  )
  expect(result.details).toEqual({
    answers: [
      { name: "db", question: "Which database?", answer: "SQLite" },
      { name: "region", question: "Region", answer: "Europe" },
      { name: "notes", question: "Notes", answer: "ship it" },
    ],
  })
})

test("a bare omp fieldset keeps the question, explanation and release choices in the Inbox", async () => {
  const throne = await serve()
  throne.expect(1)
  const running = register(
    throne.url,
    openNative,
  )(`<fieldset>
    <legend>Approve merging, publishing, and deploying Throne v9.37.3?</legend>
    <p>Fresh review found no blockers. All ten verification jobs passed.</p>
    <label><input type="radio" name="release" value="approve">Approve release</label>
    <label><input type="radio" name="release" value="stop">Stop before merge</label>
  </fieldset>`)
  const [id] = await throne.arrival.promise
  const ask = await throne.asks.get(id!)
  expect(ask.question).toBe("Approve merging, publishing, and deploying Throne v9.37.3?")
  expect(ask.why).toBe("Fresh review found no blockers. All ten verification jobs passed.")
  expect(ask.options.map((option) => option.label)).toEqual([
    "Approve release",
    "Stop before merge",
  ])
  expect(ask.allow_other).toBe(true)
  await throne.asks.answer(ask.id, { choice: ask.options[1]!.id })
  expect(await running).toMatchObject({
    content: [{ type: "text", text: 'User answers:\n{\n  "release": "stop"\n}' }],
  })
})

test("a native answer wins and withdraws every ask filed for the form", async () => {
  const throne = await serve()
  const answer = Promise.withResolvers<unknown>()
  const run = register(throne.url, () => answer.promise)
  const running = run(form)

  // Polling begins once every filed ask is in hand.
  await throne.reading.promise
  answer.resolve(nativeResult)
  expect(await running).toBe(nativeResult as never)
  expect(throne.filed).toHaveLength(3)
  expect(await throne.asks.listOpen()).toEqual([])
})

test("a dismissal answers as a cancelled dialog and withdraws the other fields", async () => {
  const throne = await serve()
  const run = register(throne.url, openNative)
  throne.expect(2)
  const running = run(`<form>
    <fieldset><legend>First?</legend>
      <label><input type="radio" name="one" value="a"> A</label>
      <label><input type="radio" name="one" value="b"> B</label>
    </fieldset>
    <fieldset><legend>Second?</legend>
      <label><input type="radio" name="two" value="a"> A</label>
      <label><input type="radio" name="two" value="b"> B</label>
    </fieldset>
  </form>`)
  const ids = await throne.arrival.promise
  await throne.asks.answer(ids[0] as string, {
    choice: (await throne.asks.get(ids[0] as string)).options[0]?.id,
  })
  await throne.asks.drop(ids[1] as string)

  const result = (await running) as { content: Array<{ text: string }>; isError?: boolean }
  expect(result.isError).toBe(true)
  expect(result.content[0]?.text).toBe("Prompt cancelled by user before any answer was given")
  expect(await throne.asks.listOpen()).toEqual([])
})

test("a form with controls this cannot ask about is left to omp", async () => {
  const throne = await serve()
  const run = register(throne.url, async () => nativeResult)
  const forms = [
    `<form><label><input type="checkbox" name="a" value="x"> X</label></form>`,
    `<form><label>Password <input type="password" name="secret"></label></form>`,
    `<form><label>Many <select name="many" multiple><option value="a">A</option></select></label></form>`,
    `<form><label>Count <input type="number" name="n"></label></form>`,
    `<form><input type="hidden" name="csrf" value="hush"><label>Name <input type="text" name="name"></label></form>`,
    `<form><booldeck><card name="go">Ship it?</card></booldeck></form>`,
    `<form><p>Just context.</p></form>`,
  ]
  for (const html of forms) expect(await run(html)).toBe(nativeResult as never)
  expect(throne.filed).toEqual([])
})

test("subagents and sessions without a terminal dialog never reach throne", async () => {
  const throne = await serve()
  const run = register(throne.url, async () => nativeResult)

  expect(await run(form, { agent: { kind: "sub" } })).toBe(nativeResult as never)
  expect(await run(form, { mode: "rpc" })).toBe(nativeResult as never)
  expect(await run(form, { hasUI: false })).toBe(nativeResult as never)
  expect(throne.paths).toEqual([])
})

test("throne going away leaves omp's own dialog in charge", async () => {
  const throne = await serve()
  const run = register(throne.url, async () => nativeResult)
  throne.stop()

  expect(await run(form)).toBe(nativeResult as never)
})

test("an aborted tool call withdraws what it filed and fails as omp would", async () => {
  const throne = await serve()
  const run = register(throne.url, openNative)
  const control = new AbortController()
  const running = run(form, {}, control.signal)
  // Once the extension is polling, every filed ask is in hand to withdraw.
  await throne.reading.promise
  control.abort()

  await expect(running).rejects.toThrow("Ask input was cancelled")
  expect(await throne.asks.listOpen()).toEqual([])
})
