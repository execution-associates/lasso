import { afterEach, expect, test } from "bun:test"
import { blocksOf } from "@lasso/docs"
import * as Y from "yjs"
import type { Db } from "@lasso/chat-server/pg"
import { memoryStore } from "../src/store.ts"
import { DocStore, docLimit, snapshotEvery } from "../src/docs.ts"

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const run of cleanup.splice(0)) await run()
})
async function fixture(options: ConstructorParameters<typeof DocStore>[1] = {}) {
  const db = await memoryStore()
  const docs = new DocStore(db, { flushMs: 60000, ...options })
  cleanup.push(async () => {
    await docs.close()
    await db.close()
  })
  const initial = await docs.create({
    title: "  My   draft ",
    by: "owner",
    agent: "t7",
    text: "First\n\nSecond",
  })
  const { id } = initial
  const client = new Y.Doc()
  Y.applyUpdate(client, (await docs.connect(id)).state)
  const append = async (value: string) => {
    const fragment = client.getXmlFragment("rich")
    const text = (fragment.get(1) as Y.XmlElement).get(0) as Y.XmlText
    const state = Y.encodeStateVector(client)
    text.insert(text.length, value)
    await docs.apply(id, Y.encodeStateAsUpdate(client, state), "person")
  }
  return { db, docs, initial, id, append }
}
async function rows(db: Db, id: string) {
  return db.all<{ seq: number; lengths: number[] }>(
    "SELECT seq,lengths FROM doc_updates WHERE doc_id=? ORDER BY seq",
    id,
  )
}

test("last editor batches a burst, preserves mid-burst revisions and leaves viewers connected", async () => {
  const { docs, id, db, append, initial } = await fixture()
  expect(initial).toMatchObject({ title: "My draft", agent: "t7", kind: "doc" })
  await docs.connect(id, false)
  await append(" A")
  const base = await docs.read(id)
  await append(" B")
  expect(await rows(db, id)).toEqual([])
  expect((await docs.list())[0]?.text).toBe("First\n\nSecond A B")
  await docs.leave(id)
  const saved = await rows(db, id)
  expect(saved).toHaveLength(1)
  expect(saved[0]?.lengths).toHaveLength(2)
  expect((await docs.snapshots(id)).map((s) => s.reason)).toEqual(["created", "left"])
  await docs.leave(id, false)
  const result = await docs.update(id, {
    text: "Agent\n\nSecond A",
    by: "t7",
    revision: base.revision,
  })
  expect(result.text).toBe("Agent\n\nSecond A B")
  expect(await docs.read(id)).toEqual(result)
})

test("compaction preserves a recent fork after reload and refuses a pruned fork with current content", async () => {
  const { docs, id, db, append, initial } = await fixture({ compactAfter: 4 })
  for (const part of "1234") await append(part)
  const recent = await docs.read(id)
  await append("5")
  await docs.leave(id)
  expect(await db.get("SELECT checkpoint_revision FROM docs WHERE id=?", id)).toEqual({
    checkpoint_revision: 4,
  })
  const merged = await docs.update(id, {
    text: recent.text.replace("First", "Edited"),
    by: "t7",
    revision: recent.revision,
  })
  expect(merged.text).toBe("Edited\n\nSecond12345")
  await expect(
    docs.update(id, { title: "bad", text: "Old", by: "t7", revision: initial.revision }),
  ).rejects.toMatchObject({
    status: 409,
    current: { revision: merged.revision, text: merged.text },
  })
  expect(await docs.read(id)).toEqual(merged)
})

test("overlap rejects the whole write, including a title. Unchanged base Markdown does nothing", async () => {
  const { docs, id, append, initial } = await fixture()
  await append("!")
  const now = await docs.read(id)
  for (const text of ["First\n\nOther", "First\n\n# Second"]) {
    await expect(
      docs.update(id, { text, title: "Rejected", by: "t7", revision: initial.revision }),
    ).rejects.toMatchObject({ status: 409, current: { text: now.text, revision: now.revision } })
  }
  expect(
    await docs.update(id, { by: "t7", text: initial.text, revision: initial.revision }),
  ).toEqual(now)
  expect(await docs.read(id)).toEqual(now)
})

test("periodic snapshots, before and after writes, numbered reads, restore and shutdown", async () => {
  let time = Date.now()
  const { docs, id, db, append, initial } = await fixture({
    now: () => new Date(time),
    flushMs: 10,
  })
  time += snapshotEvery
  await append("!")
  for (let attempt = 0; attempt < 100 && (await docs.snapshots(id)).length < 2; attempt++)
    await Bun.sleep(10)
  expect((await docs.snapshots(id)).at(-1)?.reason).toBe("edited")
  await append("?")
  await docs.update(id, { by: "t7", text: "replacement" })
  expect((await docs.snapshots(id)).map((s) => s.reason)).toEqual([
    "created",
    "edited",
    "before write",
    "write",
  ])
  expect((await docs.read(id, 3)).text).toBe("First\n\nSecond!?")
  const restored = await docs.restore(id, 1, "owner")
  expect(restored.text).toBe(initial.text)
  expect((await docs.snapshots(id)).at(-1)?.reason).toBe("restored 1")
  await expect(docs.restore(id, 99, "owner")).rejects.toMatchObject({ status: 404 })
  await docs.close()
  expect(await new DocStore(db).read(id)).toEqual(restored)
})

test("shutdown flushes immediately, including after an invalid frame", async () => {
  const { docs, id, db, append } = await fixture()
  await append(" pending")
  await expect(docs.apply(id, new Uint8Array([255]), "owner")).rejects.toThrow()
  await docs.close()
  expect((await new DocStore(db).read(id)).text).toBe("First\n\nSecond pending")
})

test("invalid input and rolled back transactions leave live and saved revisions untouched", async () => {
  const { db, docs, id, initial } = await fixture()
  await expect(docs.create({ title: " ", by: "owner" })).rejects.toThrow(/title/)
  await expect(
    docs.update(id, { by: "owner", text: "x".repeat(docLimit + 1) }),
  ).rejects.toMatchObject({ status: 413 })
  await db.exec("ALTER TABLE doc_snapshots ADD CONSTRAINT fail_write CHECK (n=1)")
  await expect(docs.update(id, { by: "owner", text: "oops" })).rejects.toThrow()
  expect(await docs.read(id)).toEqual(initial)
  expect(await rows(db, id)).toEqual([])
})

test("archived Docs stay readable, deleted Docs retain their history only in Postgres", async () => {
  const { db, docs, id, initial } = await fixture()
  await docs.setArchived(id, true)
  expect(await docs.list()).toEqual([])
  expect((await docs.list({ archived: true }))[0]?.id).toBe(id)
  expect((await docs.read(id)).text).toBe(initial.text)
  await docs.setArchived(id, false)
  expect(await docs.read(id)).toEqual(initial)
  await docs.remove(id)
  expect(await docs.get(id)).toBeUndefined()
  await expect(docs.read(id)).rejects.toMatchObject({ status: 404 })
  expect(await db.get("SELECT n FROM doc_snapshots WHERE doc_id=?", id)).toEqual({ n: 1 })
})

test("the change feed identifies writers and exposes the rich state at each revision", async () => {
  const { docs, id, append } = await fixture()
  const seen: unknown[] = []
  const stop = docs.onChange((docId, { origin, by, revision, fragment }) => {
    if (docId === id) seen.push([origin, by, revision, blocksOf(fragment).map((b) => b.text)])
  })
  await append("!")
  await docs.update(id, { text: "Edited\n\nSecond!", by: "owner/agent:t7" })
  await docs.restore(id, 1, "owner")
  stop()
  await docs.remove(id)
  expect(seen).toEqual([
    ["socket", "person", 2, ["First", "Second!"]],
    ["api", "owner/agent:t7", 3, ["Edited", "Second!"]],
    ["restore", "owner", 4, ["First", "Second"]],
  ])
})
