import { ompSchemas } from "./omp-schemas.ts"
import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { prepareOmpExtension, readOmp } from "../src/omp-live.ts"
import { ompToClaude } from "../src/omp-transcript.ts"
import { Transcripts } from "../src/transcript.ts"

test("a local omp Chat can join before JSONL exists, follow a reply once, and switch sessions", async () => {
  const home = await mkdtemp(join(tmpdir(), "omp-live-"))
  const before = {
    HOME: process.env.HOME,
    HC_TERMINAL_ID: process.env.HC_TERMINAL_ID,
    THRONE_URL: process.env.THRONE_URL,
  }
  const on = new Map<string, (event: object, ctx: object) => void>()
  let file = join(home, ".omp/agent/sessions/-scratch/first.jsonl")
  const ctx = {
    agent: { kind: "main" },
    sessionManager: { getSessionFile: () => file },
    model: { provider: "example", id: "first", contextWindow: 16384 },
  }
  let effort = "medium"
  const emit = (key: string, event: object = {}) => on.get(key)!(event, ctx)
  try {
    Object.assign(process.env, {
      HOME: home,
      HC_TERMINAL_ID: "t55",
      THRONE_URL: "http://127.0.0.1:1",
    })
    // Load the same standalone file omp receives, not a source module in this checkout.
    const install = (await import(await prepareOmpExtension(home))).default
    install({
      on: on.set.bind(on),
      getThinkingLevel: () => effort,
      registerTool() {},
      zod: ompSchemas,
    })
    emit("session_start")
    const sessions = new Transcripts(
      async <T>(method: string) => {
        if (method !== "terminal.get") throw Error("no transcript yet")
        return { foreground: { name: "omp", pid: process.pid } } as T
      },
      () => home,
    )
    expect(await sessions.session("t55")).toMatchObject({ path: file, id: "first", kind: "omp" })
    expect(await readOmp(home, "t56", process.pid, 0)).toBeUndefined()
    expect(await sessions.ompStream("t55", 0)).toMatchObject({
      meta: { model: "example/first", effort: "medium", window: 16384 },
    })
    emit("message_start", { message: { role: "user", content: [{ type: "text", text: "count" }] } })
    const message = {
      role: "assistant",
      timestamp: 123,
      model: "test",
      content: [{ type: "text", text: "one two" }],
    }
    const update = (delta: string) => ({
      message,
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta },
    })
    emit("message_start", { message })
    emit("message_update", update("one "))
    const live = await sessions.ompStream("t55", 0)
    expect(live).toMatchObject({ session: "first", prompt: "count" })
    const [record] = ompToClaude({ type: "message", message })
    expect(record).toMatchObject({ message: { id: "omp:123" } })
    expect(live.events[0]).toMatchObject({ event: { message: { id: "omp:123" } } })
    expect(live.events.at(-1)).toMatchObject({ event: { delta: { text: "one " } } })
    on.get("message_update")!(update("private"), { agent: { kind: "sub" } })
    emit("message_update", update("two"))
    emit("message_end", { message })
    const end = await sessions.ompStream("t55", live.next)
    expect(end.events).toMatchObject([{ event: { delta: { text: "two" } } }, { type: "assistant" }])
    ctx.model = { provider: "example", id: "second", contextWindow: 32768 }
    effort = "high"
    expect(await sessions.ompStream("t55", end.next)).toMatchObject({
      events: [],
      meta: { model: "example/second", effort: "high", window: 32768 },
    })
    emit("message_start", { message: { ...message, timestamp: 124 } })
    emit("message_end", { message: { ...message, timestamp: 124, stopReason: "aborted" } })
    expect((await sessions.ompStream("t55", 0)).events).toEqual([{ type: "result" }])
    file = join(home, ".omp/agent/sessions/-scratch/second.jsonl")
    emit("session_switch")
    expect((await sessions.ompStream("t55", end.next)).events).toEqual([])
    expect(await sessions.session("t55")).toMatchObject({ id: "second" })
  } finally {
    on.get("session_shutdown")?.({}, ctx)
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await rm(home, { recursive: true, force: true })
  }
})

test("a local omp agent takes the chat's queue between steps and says when its turn is over", async () => {
  const home = await mkdtemp(join(tmpdir(), "omp-queue-"))
  const before = {
    HOME: process.env.HOME,
    HC_TERMINAL_ID: process.env.HC_TERMINAL_ID,
    THRONE_URL: process.env.THRONE_URL,
  }
  const calls: Array<{ path: string; terminal: string | null; body: unknown }> = []
  let queued: string | null = "also fix the tests"
  const throne = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname
      calls.push({
        path,
        terminal: request.headers.get("x-throne-terminal"),
        body: await request.json(),
      })
      if (!path.endsWith("/take")) return Response.json({ ok: true })
      const text = queued
      queued = null
      return Response.json({ text, count: text ? 1 : 0 })
    },
  })
  const on = new Map<string, (event: object, ctx: object) => unknown>()
  const main = { agent: { kind: "main" } }
  const sent: string[] = []
  try {
    Object.assign(process.env, {
      HOME: home,
      HC_TERMINAL_ID: "t55",
      THRONE_URL: `http://127.0.0.1:${throne.port}/`,
    })
    const install = (await import(await prepareOmpExtension(home))).default
    install({
      on: on.set.bind(on),
      getThinkingLevel: () => "medium",
      registerTool() {},
      zod: ompSchemas,
      sendUserMessage: async (text: string) => {
        sent.push(text)
      },
    })
    await on.get("turn_end")!({}, { agent: { kind: "sub" } })
    expect(calls).toEqual([])
    await on.get("turn_end")!({}, main)
    expect(sent).toEqual(["also fix the tests"])
    // Nothing queued: nothing is sent.
    await on.get("turn_end")!({}, main)
    expect(sent).toHaveLength(1)
    expect(calls.map((one) => one.path)).toEqual([
      "/api/chat-queue/mine/take",
      "/api/chat-queue/mine/take",
    ])
    expect(calls[0]?.terminal).toBe("t55")
    // A run that goes on is not over; one that ends is.
    on.get("agent_end")!({ willContinue: true }, main)
    on.get("agent_end")!({}, main)
    on.get("agent_start")!({}, main)
    await Bun.sleep(50)
    expect(calls.slice(2)).toMatchObject([
      { path: "/api/chat-queue/mine/turn", body: { over: true } },
      { path: "/api/chat-queue/mine/turn", body: { over: false } },
    ])
  } finally {
    throne.stop(true)
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await rm(home, { recursive: true, force: true })
  }
})
