import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BotEvent } from "@lasso/chat-protocol"
import { migrateChat, type Running, type ServeOptions, scratchDb, serve } from "../src/index.ts"

export interface Harness extends Running {
  dir: string
  /** Where the database is (a socket's folder, or a Postgres URL): another Db connects there (`connectDb`). */
  address: string
  /** The test's clock: add milliseconds to move time forward. */
  clock: { offset: number }
  call(
    token: string | undefined,
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<{ status: number; text: string; json: any }>
  /** What the fake push service received, newest last. */
  pushes: { url: string; headers: Record<string, string>; body: Uint8Array }[]
  /** What the fake push service answers with (201 unless a test says otherwise). */
  pushStatus: { code: number }
  /** One claim with no wait. */
  claim(botToken: string, session?: string): Promise<BotEvent | null>
  ack(botToken: string, ids: number[]): Promise<void>
  /** Stops the server, as a crash or a deploy would; `up` brings it back on the same port and database. */
  down(): Promise<void>
  up(): Promise<void>
  close(): Promise<void>
}

export async function harness(options: Partial<ServeOptions> = {}): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "chat-test-"))
  // A copy of one database with chat's tables (scratchDb). It outlives the
  // server: `down` and `up` restart the server on it.
  const { db, address } = await scratchDb(migrateChat)
  const clock = { offset: 0 }
  const pushes: Harness["pushes"] = []
  const pushStatus = { code: 201 }
  const start = (port: number) =>
    serve({
      db,
      dataDir: join(dir, "chat-data"),
      port,
      streamTickMs: 50,
      // No timer: a test runs the runner's pass itself, with `h.runner.tick()`.
      runnerTickMs: 0,
      // A stand-in for Claude Code is ready at once; one test sets a real settle time.
      settleMs: 0,
      now: () => Date.now() + clock.offset,
      pushFetch: (async (input: string | URL | Request, init?: RequestInit) => {
        pushes.push({
          url: String(input),
          headers: Object.fromEntries(new Headers(init?.headers).entries()),
          body: new Uint8Array(init?.body as ArrayBuffer),
        })
        return new Response(null, { status: pushStatus.code })
      }) as unknown as typeof fetch,
      ...options,
    })
  let running = await start(0)
  const call: Harness["call"] = async (token, method, path, body, headers) => {
    const res = await fetch(running.url + path, {
      method,
      headers: {
        ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await res.text()
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {}
    return { status: res.status, text, json }
  }
  const h: Harness = {
    ...running,
    dir,
    address,
    clock,
    pushes,
    pushStatus,
    call,
    async claim(botToken, session = "session-one") {
      const r = await call(botToken, "GET", `/bot/v1/events/next?wait=0&session=${session}`)
      if (r.status !== 200) throw new Error(`claim answered ${r.status}`)
      return r.json.event as BotEvent | null
    },
    async ack(botToken, ids) {
      const r = await call(botToken, "POST", "/bot/v1/events/ack", { ids })
      if (r.status !== 200) throw new Error(`ack answered ${r.status}`)
    },
    async down() {
      await running.stop()
    },
    async up() {
      // The same database and the same address: to everyone outside, the same server.
      running = await start(running.port)
      Object.assign(h, running)
    },
    async close() {
      await running.stop().catch(() => {})
      await db.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
  return h
}

/** Ann owns `jess`; Bob is granted it without owning it; Cy has no grant. `other` is a second bot only Bob holds. */
export async function world(h: Harness) {
  const s = h.store
  const jess = await s.addBot("jess")
  const other = await s.addBot("other")
  const ann = await s.addPerson("Ann")
  const bob = await s.addPerson("Bob")
  const cy = await s.addPerson("Cy")
  await s.grant(ann.id, "jess", true)
  await s.grant(bob.id, "jess", false)
  await s.grant(bob.id, "other", true)
  const annDevice = await s.addDevice(ann.id, "ann-phone")
  const bobDevice = await s.addDevice(bob.id, "bob-phone")
  const cyDevice = await s.addDevice(cy.id, "cy-phone")
  const send = async (token: string, bot: string, text: string) => {
    const r = await h.call(token, "POST", `/v1/bots/${bot}/messages`, { text })
    if (r.status !== 202) throw new Error(`send answered ${r.status}`)
    return r.json.message as { id: string; state: string }
  }
  return {
    jess,
    other,
    ann,
    bob,
    cy,
    annToken: annDevice.token,
    bobToken: bobDevice.token,
    cyToken: cyDevice.token,
    annDevice,
    bobDevice,
    send,
  }
}

export interface SseEvent {
  id?: string
  event: string
  data: any
}

/** A reader over `GET /v1/stream`. */
export async function openStream(
  url: string,
  token: string,
  lastEventId?: string,
): Promise<{
  next(timeoutMs?: number): Promise<SseEvent>
  /** Reads until an event satisfies `match`. */
  until(match: (e: SseEvent) => boolean, timeoutMs?: number): Promise<SseEvent>
  close(): void
}> {
  const abort = new AbortController()
  const res = await fetch(`${url}/v1/stream`, {
    headers: {
      Authorization: `Bearer ${token}`,
      ...(lastEventId === undefined ? {} : { "Last-Event-ID": lastEventId }),
    },
    signal: abort.signal,
  })
  if (res.status !== 200 || !res.body) {
    throw new Error(`stream answered ${res.status}`)
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  const queue: SseEvent[] = []
  let buffer = ""
  let ended = false
  const pull = async () => {
    const { value, done } = await reader.read()
    if (done) {
      ended = true
      return
    }
    buffer += decoder.decode(value, { stream: true })
    for (;;) {
      const end = buffer.indexOf("\n\n")
      if (end < 0) break
      const block = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      const e: SseEvent = { event: "message", data: undefined }
      for (const line of block.split("\n")) {
        if (line.startsWith("id: ")) e.id = line.slice(4)
        else if (line.startsWith("event: ")) e.event = line.slice(7)
        else if (line.startsWith("data: ")) e.data = JSON.parse(line.slice(6))
      }
      if (e.data !== undefined) queue.push(e)
    }
  }
  let inflight: Promise<void> | undefined
  const pullOnce = (): Promise<void> => {
    inflight ??= pull()
      .catch(() => {
        ended = true
      })
      .finally(() => {
        inflight = undefined
      })
    return inflight
  }
  const next = async (timeoutMs = 5000): Promise<SseEvent> => {
    const deadline = Date.now() + timeoutMs
    while (queue.length === 0) {
      if (ended) throw new Error("the stream ended")
      if (Date.now() > deadline) throw new Error("no stream event in time")
      await Promise.race([pullOnce(), Bun.sleep(timeoutMs)])
    }
    return queue.shift() as SseEvent
  }
  return {
    next,
    async until(match, timeoutMs = 5000) {
      const deadline = Date.now() + timeoutMs
      for (;;) {
        const e = await next(Math.max(1, deadline - Date.now()))
        if (match(e)) return e
      }
    },
    close: () => abort.abort(),
  }
}
