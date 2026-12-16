import { expect, test } from "bun:test"
import * as Y from "yjs"
import { toMarkdown } from "@lasso/docs"
import { DocStore } from "../src/docs.ts"
import { type DocLevel, ownerAccess } from "../src/doc-access.ts"
import { DocSockets, frameAwareness, frameUpdate } from "../src/docs-socket.ts"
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
    const awareness = Uint8Array.of(frameAwareness, 1, 2, 3)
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
