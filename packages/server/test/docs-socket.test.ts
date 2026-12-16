import { expect, test } from "bun:test"
import * as Y from "yjs"
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, toMarkdown } from "@lasso/docs"
import { docStateLimit, DocStore } from "../src/docs.ts"
import { type DocLevel, ownerAccess } from "../src/doc-access.ts"
import {
  awarenessLimit,
  awarenessRate,
  DocSockets,
  frameAwareness,
  frameUpdate,
} from "../src/docs-socket.ts"
import { memoryStore } from "../src/store.ts"

function peer(doc: string, caller: string) {
  const received: Array<string | Uint8Array> = []
  return {
    data: { doc, caller },
    received,
    closed: 0,
    send(message: string | Uint8Array) {
      received.push(message)
    },
    close(code = 1000) {
      this.closed = code
    },
  }
}

function apply(doc: Y.Doc, message: string | Uint8Array | undefined) {
  if (!(message instanceof Uint8Array)) throw new Error("missing binary frame")
  expect(message[0]).toBe(frameUpdate)
  Y.applyUpdate(doc, message.subarray(1))
}

function append(doc: Y.Doc, text: string) {
  const paragraph = doc.getXmlFragment("rich").get(0) as Y.XmlElement
  const body = paragraph.get(0) as Y.XmlText
  const before = Y.encodeStateVector(doc)
  body.insert(body.length, text)
  return Uint8Array.of(frameUpdate, ...Y.encodeStateAsUpdate(doc, before))
}

test("Doc hello, editor updates, viewer refusal, ephemeral awareness and API fan-out", async () => {
  const db = await memoryStore()
  const docs = new DocStore(db)
  try {
    const { id, revision } = await docs.create({ title: "Draft", text: "Hi", by: "owner" })
    const levels = new Map<string, DocLevel>([
      ["owner", "manage"],
      ["reader", "view"],
    ])
    const hub = new DocSockets(docs, {
      ...ownerAccess,
      levelOf: (caller) => levels.get(caller) ?? "none",
    })
    const stranger = peer(id, "stranger")
    await hub.open(stranger)
    expect(stranger.closed).toBe(4404)
    expect(stranger.received).toHaveLength(0)

    const editor = peer(id, "owner")
    const reader = peer(id, "reader")
    await Promise.all([hub.open(editor), hub.open(reader)])
    const local = new Y.Doc()
    const remote = new Y.Doc()
    for (const [socket, replica, level] of [
      [editor, local, "manage"],
      [reader, remote, "view"],
    ] as const) {
      expect(JSON.parse(socket.received[0] as string)).toEqual({ type: "hello", level, revision })
      apply(replica, socket.received[1])
      expect(toMarkdown(replica.getXmlFragment("rich"))).toBe("Hi")
    }

    const changes: string[] = []
    docs.onChange((docId, { by }) => {
      if (id === docId) changes.push(by)
    })
    await hub.message(editor, append(local, " there"))
    expect(editor.received).toHaveLength(2)
    apply(remote, reader.received[2])
    expect(toMarkdown(remote.getXmlFragment("rich"))).toBe("Hi there")
    const saved = await docs.read(id)
    expect(saved.text).toBe("Hi there")
    await hub.message(reader, append(remote, " unwanted"))
    expect(JSON.parse(reader.received.at(-1) as string)).toMatchObject({ type: "refused" })
    expect(editor.received).toHaveLength(2)
    const presence = new Awareness(remote)
    presence.setLocalStateField("user", "reader")
    const awareness = presenceFrame(presence)
    remote.destroy()
    await hub.message(reader, awareness)
    expect(editor.received.at(-1)).toEqual(awareness)
    expect(await docs.read(id)).toMatchObject({ revision: saved.revision, text: saved.text })
    expect(changes).toEqual(["owner"])

    await docs.update(id, { by: "t5", text: "Hi there!", revision: saved.revision })
    expect(changes).toEqual(["owner", "t5"])
    expect(reader.received.at(-1)).toEqual(editor.received.at(-1))
    apply(local, editor.received.at(-1))
    expect(toMarkdown(local.getXmlFragment("rich"))).toBe("Hi there!")
    levels.delete("reader")
    await hub.message(reader, awareness)
    expect(reader.closed).toBe(4404)
    await hub.close(reader)
    await docs.remove(id)
    expect(editor.closed).toBe(4404)
    await hub.close(editor)
  } finally {
    await docs.close()
    await db.close()
  }
})

test("an API edit racing the initial read arrives after hello and the initial snapshot", async () => {
  const db = await memoryStore()
  const docs = new DocStore(db)
  try {
    const { id } = await docs.create({ title: "Race", text: "Before", by: "owner" })
    const connect = docs.connect.bind(docs)
    docs.connect = async (key, editor) => {
      const initial = await connect(key, editor)
      await docs.update(key, { text: "After", revision: initial.revision, by: "t5" })
      return initial
    }
    const hub = new DocSockets(docs, ownerAccess)
    const socket = peer(id, "owner")
    await hub.open(socket)
    const replica = new Y.Doc()
    expect(JSON.parse(socket.received[0] as string).type).toBe("hello")
    apply(replica, socket.received[1])
    expect(toMarkdown(replica.getXmlFragment("rich"))).toBe("Before")
    apply(replica, socket.received[2])
    expect(toMarkdown(replica.getXmlFragment("rich"))).toBe("After")
    await hub.close(socket)
  } finally {
    await docs.close()
    await db.close()
  }
})

function presenceFrame(presence: Awareness) {
  return Uint8Array.of(frameAwareness, ...encodeAwarenessUpdate(presence, [presence.clientID]))
}

test("presence replays on join and removes only the departing socket's clients", async () => {
  const db = await memoryStore()
  const docs = new DocStore(db)
  const alice = new Awareness(new Y.Doc()),
    bob = new Awareness(new Y.Doc()),
    view = new Awareness(new Y.Doc())
  try {
    const { id } = await docs.create({ title: "Room", by: "owner" })
    const hub = new DocSockets(docs, ownerAccess)
    const a = peer(id, "alice"),
      b = peer(id, "bob"),
      c = peer(id, "view")
    await hub.open(a)
    await hub.open(b)
    alice.setLocalStateField("name", "Alice")
    bob.setLocalStateField("name", "Bob")
    await hub.message(a, presenceFrame(alice))
    alice.setLocalStateField("name", "Alice II")
    await hub.message(a, presenceFrame(alice))
    await hub.message(b, presenceFrame(bob))
    await hub.open(c)
    const receive = (frame: unknown) => {
      if (!(frame instanceof Uint8Array)) throw new Error("expected awareness frame")
      expect(frame[0]).toBe(frameAwareness)
      applyAwarenessUpdate(view, frame.subarray(1), "remote")
    }
    expect(c.received).toHaveLength(4)
    c.received.slice(2).forEach(receive)
    expect(view.states.get(alice.clientID)).toEqual({ name: "Alice II" })
    expect(view.states.get(bob.clientID)).toEqual({ name: "Bob" })
    await hub.close(a)
    receive(c.received.at(-1))
    expect(view.states.has(alice.clientID)).toBe(false)
    expect(view.states.has(bob.clientID)).toBe(true)
    await hub.close(b)
    await hub.close(c)
    expect(await db.all("SELECT * FROM doc_updates")).toHaveLength(0)
  } finally {
    alice.doc.destroy()
    bob.doc.destroy()
    view.doc.destroy()
    await docs.close()
    await db.close()
  }
})

test("socket caps, presence throttling and backpressure isolate a slow or noisy peer", async () => {
  const db = await memoryStore()
  const docs = new DocStore(db)
  const local = new Awareness(new Y.Doc())
  try {
    const { id } = await docs.create({ title: "Room", by: "owner" })
    const hub = new DocSockets(docs, ownerAccess)
    const a = peer(id, "a"),
      b = peer(id, "b"),
      c = peer(id, "c"),
      slow = peer(id, "slow")
    await Promise.all([a, b, c, slow].map((s) => hub.open(s)))
    slow.send = () => -1
    for (let i = 0; i < awarenessRate + 3; i++) {
      local.setLocalStateField("n", i)
      await hub.message(a, presenceFrame(local))
    }
    expect(slow.closed).toBe(1013)
    expect(b.received).toHaveLength(awarenessRate + 2)
    await hub.message(a, new Uint8Array(awarenessLimit + 2).fill(frameAwareness))
    expect(a.closed).toBe(1009)
    await hub.message(b, new Uint8Array(docStateLimit + 2))
    expect(b.closed).toBe(1009)
    await hub.message(c, Uint8Array.of(frameAwareness, 1, 2, 3))
    expect(c.closed).toBe(1007)
    await Promise.all([a, b, c, slow].map((s) => hub.close(s)))
  } finally {
    local.doc.destroy()
    await docs.close()
    await db.close()
  }
})

test("a server without the writer role advertises view and refuses writes", async () => {
  const db = await memoryStore()
  const owner = new DocStore(db),
    reader = new DocStore(db, { writer: false })
  try {
    const { id } = await owner.create({ title: "Draft", by: "owner", text: "Initial" })
    const hub = new DocSockets(reader, ownerAccess)
    const socket = peer(id, "owner")
    await hub.open(socket)
    expect(JSON.parse(socket.received[0] as string).level).toBe("view")
    const local = new Y.Doc()
    apply(local, socket.received[1])
    await hub.message(socket, append(local, "!"))
    expect(JSON.parse(socket.received.at(-1) as string)).toMatchObject({
      type: "refused",
      reason: expect.stringContaining("read-only"),
    })
    await hub.close(socket)
    expect((await owner.read(id)).text).toBe("Initial")
  } finally {
    await reader.close()
    await owner.close()
    await db.close()
  }
})

test("a foreign write disconnects stale replicas so reconnect fetches the authoritative state", async () => {
  const db = await memoryStore()
  const docs = new DocStore(db),
    other = new DocStore(db)
  try {
    const initial = await docs.create({ title: "Draft", text: "Initial", by: "owner" })
    const hub = new DocSockets(docs, ownerAccess),
      stale = peer(initial.id, "owner")
    await hub.open(stale)
    await other.update(initial.id, {
      text: "Authoritative",
      revision: initial.revision,
      by: "other",
    })
    await expect(
      docs.update(initial.id, { text: "Stale", revision: initial.revision, by: "owner" }),
    ).rejects.toThrow()
    expect(stale.closed).toBe(1012)
    await hub.close(stale)
    const fresh = peer(initial.id, "owner")
    await hub.open(fresh)
    const doc = new Y.Doc()
    apply(doc, fresh.received[1])
    expect(toMarkdown(doc.getXmlFragment("rich"))).toBe("Authoritative")
    await hub.close(fresh)
  } finally {
    await docs.close()
    await other.close()
    await db.close()
  }
})
