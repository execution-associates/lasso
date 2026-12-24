import { expect, test } from "bun:test"
import { stampGuestAwareness } from "@throne/docs"
import type { Db } from "@throne/chat-server/pg"
import type { Edge } from "../src/share-edge.ts"
import type { DocStore } from "../src/docs.ts"
import { DocShareLink } from "../src/doc-share-link.ts"
import { DocSockets, type DocSocketLike } from "../src/docs-socket.ts"
import { ownerAccess } from "../src/doc-access.ts"

const email = "test@example.test"
function cursor(peer: number, clock: number, remove = false) {
  const state = remove ? "null" : "{}"
  const payload = stampGuestAwareness(
    Buffer.from([1, 0, 0, state.length, ...Buffer.from(state)]),
    email,
    peer,
    clock,
  )
  return Buffer.concat([Buffer.of(1), payload])
}
function fixture() {
  const ws = { close() {}, send() {} } as unknown as WebSocket
  const calls: Uint8Array[] = []
  let reads = 0
  const sockets = {
    open: async () => {},
    close: async () => {},
    async message(_peer: unknown, m: Uint8Array) {
      calls.push(m)
    },
  } as unknown as DocSockets
  const db = {
    async get() {
      reads++
      return {
        role: "view",
        config: JSON.stringify({ visibility: "people", people: { [email]: "view" } }),
      }
    },
  } as unknown as Db
  const link = new DocShareLink(
    { slug: "share", id: "doc" },
    { socket: () => ws } as Edge,
    db,
    { writer: true } as DocStore,
    sockets,
  )
  link.connect()
  ws.onopen!(new Event("open"))
  const send = (clock: number) =>
    ws.onmessage!(
      new MessageEvent("message", {
        data: JSON.stringify({
          type: "doc",
          id: "frame",
          peer: 42,
          level: "view",
          clock,
          email,
          data: cursor(42, clock).toString("base64"),
        }),
      }),
    )
  return { link, send, calls, reads: () => reads }
}

test("Doc link coalesces queued cursor frames and caches a grant for the link lifetime", async () => {
  const { link, send, calls, reads } = fixture()
  try {
    for (let i = 1; i <= 128; i++) send(i)
    await Bun.sleep(10)
    expect(calls.length).toBeLessThanOrEqual(2)
    expect(calls.at(-1)).toEqual(cursor(42, 128))
    send(129)
    await Bun.sleep(10)
    expect(calls.at(-1)).toEqual(cursor(42, 129))
    expect(reads()).toBe(1)
  } finally {
    link.close()
  }
})

test("Guest awareness cannot reset a flapping Doc link backoff", async () => {
  const { link, send } = fixture()
  try {
    link["failures"] = 4
    send(1)
    await Bun.sleep(10)
    expect(link["failures"]).toBe(4)
  } finally {
    link.close()
  }
})

test("Doc relay releases departed peer clocks even through repeated reconnects", async () => {
  const docs = {
    writer: true,
    onChange() {},
    async connect() {
      return { state: new Uint8Array(), revision: 1 }
    },
    async leave() {},
  } as unknown as DocStore
  const sockets = new DocSockets(docs, ownerAccess)
  let closed: number | undefined
  const peer: DocSocketLike = {
    data: { caller: "share", doc: "doc", relay: true },
    send() {},
    close(code) {
      closed = code
    },
  }
  await sockets.open(peer)
  try {
    for (let i = 1; i < 1100; i++) {
      await sockets.message(peer, cursor(i, 1))
      await sockets.message(peer, cursor(i, 2, true))
    }
    expect(closed).toBeUndefined()
    expect(peer.data.presence?.state.meta.size).toBeLessThanOrEqual(1)
  } finally {
    await sockets.close(peer)
  }
})
