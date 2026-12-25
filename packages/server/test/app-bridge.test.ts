import { afterEach, expect, test } from "bun:test"
import { scratchDb } from "@throne/chat-server/pg"
import {
  AppBridge,
  chunkBytes,
  goneMs,
  paced,
  pagePath,
  type Connection,
  type Peer,
} from "../src/app-bridge.ts"
import { AppTickets, ticketMs } from "../src/app-tickets.ts"
import { migrateAll } from "../src/store.ts"

const me = "owner@example.test"
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const one of cleanups.splice(0)) await one()
})

async function setup(serve: (request: Request, url: URL) => Response = () => Response.json({})) {
  const { db } = await scratchDb(migrateAll)
  cleanups.push(() => db.close())
  let clock = 1_800_000_000_000
  const now = () => clock
  const tickets = new AppTickets(db, now)
  const asked: string[] = []
  const peers: Peer[] = []
  const said: string[] = []
  let closed = 0
  const bridge = new AppBridge({
    tickets,
    now,
    origin: () => "https://throne.example.test",
    serve: async ({ request, url, caller }) => {
      asked.push(`${caller.email} ${request.method} ${url.pathname}${url.search}`)
      return serve(request, url)
    },
    connect: (url, _email, peer): Connection | undefined => {
      if (url.pathname !== "/ws/term") return undefined
      peers.push(peer)
      return { message: (data) => said.push(String(data)), closed: () => closed++ }
    },
  })
  const opened = await bridge.opened(me, "/now")
  const { ticket } = (opened._meta as Record<string, { ticket: string }>)["throne/view"]!
  const call = (args: Record<string, unknown>, email = me) =>
    bridge.call({ ticket, ...args }, email) as Promise<any>
  return {
    bridge,
    tickets,
    ticket,
    call,
    asked,
    peers,
    said,
    db,
    now,
    closed: () => closed,
    advance: (ms: number) => (clock += ms),
  }
}

test("a ticket is its person's alone, ends 30 minutes after the last use, and outlives a restart", async () => {
  const { call, ticket, advance, db, now, asked } = await setup()
  const get = { op: "request", path: "/api/fleet" }
  expect((await call(get)).status).toBe(200)
  expect(asked).toEqual([`${me} GET /api/fleet`])
  for (const bad of ["", "f".repeat(64), undefined, 7])
    expect(call({ ...get, ticket: bad })).rejects.toThrow("ticket:")
  expect(call(get, "other@example.test")).rejects.toThrow("ticket:")
  // Used now and then, it goes on past its first half hour, in another process too.
  advance(ticketMs - 60_000)
  await call(get)
  advance(ticketMs - 60_000)
  expect(await new AppTickets(db, now).use(ticket, me)).toBeString()
  advance(ticketMs + 1)
  expect(call(get)).rejects.toThrow("ticket:")
})

test("only the UI's own addresses are reached, however they are spelled", async () => {
  const { call, asked } = await setup()
  for (const path of [
    "/mcp",
    "/gw/x",
    "/llm/v1",
    "/hooks/jobs/trg_1",
    "/bot-mcp",
    "/",
    "/api",
    "/api/../mcp",
    "/api/%2e%2e/mcp",
    "/api/..\\mcp",
    "//evil.test/api/x",
    "https://evil.test/api/x",
  ])
    expect(call({ op: "request", path })).rejects.toThrow("not served here")
  expect(asked).toEqual([])
})

test("a long answer and a long upload cross in parts, whole", async () => {
  const big = crypto.getRandomValues(new Uint8Array(65_536))
  const whole = Buffer.concat(Array.from({ length: 20 }, () => big))
  let got: Uint8Array | undefined
  const { call } = await setup((request) => {
    if (request.method === "PUT") {
      void request.arrayBuffer().then((bytes) => (got = new Uint8Array(bytes)))
      return new Response(null, { status: 204 })
    }
    return new Response(whole)
  })
  const first = await call({ op: "request", path: "/api/file/raw" })
  const parts = [Buffer.from(first.bytes, "base64")]
  for (let at = chunkBytes; at < first.size; at += chunkBytes)
    parts.push(Buffer.from((await call({ op: "more", id: first.id, offset: at })).bytes, "base64"))
  expect(Buffer.concat(parts).equals(whole)).toBe(true)

  const { id } = await call({
    op: "part",
    bytes: whole.subarray(0, 1000).toString("base64"),
    offset: 0,
  })
  const rest = { op: "part", id, bytes: whole.subarray(1000).toString("base64"), offset: 1000 }
  await call(rest)
  // Its answer was lost, so the page sends it again.
  await call(rest)
  await call({ op: "request", method: "PUT", path: "/api/x", upload: id })
  await Bun.sleep(1)
  expect(Buffer.from(got!).equals(whole)).toBe(true)
})

test("a socket's words come in order until they are taken, and a batch sent twice counts once", async () => {
  const { call, peers, said, closed } = await setup()
  const page = "p1"
  const send = (batch: number, ...items: object[]) =>
    call({ op: "send", page, batch, items, fresh: true })
  await send(1, { id: "a", open: "/ws/term?t=t1" })
  await send(2, { id: "a", text: "l" }, { id: "a", bytes: btoa("s") })
  await send(2, { id: "a", text: "l" }, { id: "a", bytes: btoa("s") })
  expect(said).toEqual(["l", "s"])
  let delivered = 0
  peers[0]!.send(new Uint8Array([104, 105]), () => delivered++)
  const { events } = await call({ op: "poll", page, ack: 0 })
  expect(events).toMatchObject([
    { id: "a", type: "open" },
    { id: "a", type: "bytes", data: btoa("hi") },
  ])
  // The answer was lost: the same comes again, told as delivered once.
  expect((await call({ op: "poll", page, ack: 0 })).events).toEqual(events)
  expect(delivered).toBe(1)
  const waiting = call({ op: "poll", page, ack: events[1].seq })
  await Bun.sleep(5)
  peers[0]!.send("more")
  expect((await waiting).events).toMatchObject([{ type: "text", data: "more" }])
  await send(3, { id: "a", close: true }, { id: "b", open: "/ws/other" })
  await Bun.sleep(1)
  expect(closed()).toBe(1)
  expect(peers[0]!.open).toBe(false)
  expect((await call({ op: "poll", page, ack: events[1].seq })).events).toContainEqual(
    expect.objectContaining({ id: "b", type: "close", code: 1008 }),
  )
})

test("a page that leaves too much untaken loses that socket; one that stops asking loses them all", async () => {
  const { bridge, call, peers, closed, advance } = await setup()
  const send = (batch: number, id: string) =>
    call({ op: "send", page: "p", batch, items: [{ id, open: "/ws/term?t=t1" }], fresh: true })
  await send(1, "slow")
  await send(2, "fine")
  for (let sent = 0; sent < 9; sent++) peers[0]!.send(new Uint8Array(1024 * 1024))
  await Bun.sleep(1)
  expect([peers[0]!.open, peers[1]!.open, closed()]).toEqual([false, true, 1])
  advance(goneMs + 1)
  bridge.sweep()
  await Bun.sleep(1)
  expect([peers[1]!.open, closed()]).toEqual([false, 2])
  expect(await call({ op: "poll", page: "p", ack: 0 })).toEqual({ gone: true })
})

test("an event stream is carried as it comes, and stops when the page closes it", async () => {
  let stopped = false
  let more: (text: string) => void = () => undefined
  const { call } = await setup(
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            more = (text) => controller.enqueue(new TextEncoder().encode(text))
          },
          cancel() {
            stopped = true
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
  )
  const page = "p"
  await call({ op: "send", page, batch: 1, items: [{ id: "s", open: "/api/fleet" }], fresh: true })
  const first = (await call({ op: "poll", page, ack: 0 })).events
  expect(first).toMatchObject([{ type: "open" }])
  more("data: 1\n\n")
  expect((await call({ op: "poll", page, ack: first[0].seq })).events).toMatchObject([
    { type: "text", data: "data: 1\n\n" },
  ])
  await call({ op: "send", page, batch: 2, items: [{ id: "s", close: true }] })
  await Bun.sleep(5)
  expect(stopped).toBe(true)
  // Asked for as an ordinary request it would never end, so it is refused.
  expect(call({ op: "request", path: "/api/fleet" })).rejects.toThrow("stream")
})

test("open_throne opens throne's own pages and nothing else", () => {
  expect(pagePath(undefined)).toBe("/now")
  expect(pagePath("/agent/laptop~t7")).toBe("/agent/laptop~t7")
  for (const path of ["now", "//evil.test", "https://evil.test", "/a b", "/\\evil", 7])
    expect(pagePath(path)).toBeUndefined()
})

test("a terminal's frame far over the limit crosses whole and in order, and its close comes after", async () => {
  const { call, peers } = await setup()
  await call({
    op: "send",
    page: "p",
    batch: 1,
    items: [{ id: "t", open: "/ws/term?t=t1" }],
    fresh: true,
  })
  const pictures = crypto.getRandomValues(new Uint8Array(65_536))
  const frame = Buffer.concat(Array.from({ length: 160 }, () => pictures))
  const terminal = paced(peers[0]!)
  let delivered = 0
  terminal.send(frame, () => delivered++)
  terminal.send(new Uint8Array([7]))
  terminal.close(1000)
  const got: Buffer[] = []
  let ack = 0
  for (let closed = false; !closed;) {
    const { events } = await call({ op: "poll", page: "p", ack })
    let size = 0
    for (const event of events) {
      ack = event.seq
      if (event.type === "bytes") {
        got.push(Buffer.from(event.data, "base64"))
        size += got.at(-1)!.length
      }
      if (event.type === "close") {
        closed = true
        expect(event.code).toBe(1000)
      }
    }
    expect(size).toBeLessThanOrEqual(chunkBytes)
  }
  expect(Buffer.concat(got).equals(Buffer.concat([frame, new Uint8Array([7])]))).toBe(true)
  expect(delivered).toBe(1)
})

test("a poll never begins a page, so one asked again across a restart learns the page is gone", async () => {
  const { call } = await setup()
  expect(await call({ op: "poll", page: "new", ack: 0, fresh: true })).toEqual({ gone: true })
})
