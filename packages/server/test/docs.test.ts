import { afterEach, expect, test } from "bun:test"
import { blocksOf } from "@throne/docs"
import * as Y from "yjs"
import type { Db } from "@throne/chat-server/pg"
import { memoryStore } from "../src/store.ts"
import { checkedReplica, DocStore, docLimit, docStateLimit, snapshotEvery } from "../src/docs.ts"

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
  return { db, docs, initial, id, append, client }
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
  expect((await docs.list())[0]?.excerpt).toBe("First\n\nSecond A B")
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
  const { docs, id, db, append, initial } = await fixture({ maxUpdates: 2 })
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
  await docs.update(id, { by: "t7", revision: 3, text: "replacement" })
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
    docs.update(id, { by: "owner", revision: 1, text: "x".repeat(docLimit + 1) }),
  ).rejects.toMatchObject({ status: 413 })
  await db.exec("ALTER TABLE doc_snapshots ADD CONSTRAINT fail_write CHECK (n=1)")
  await expect(docs.update(id, { by: "owner", revision: 1, text: "oops" })).rejects.toThrow()
  expect(await docs.read(id)).toEqual(initial)
  expect(await rows(db, id)).toEqual([])
})

test("archived Docs stay readable, deleted Docs purge their history", async () => {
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
  expect(await db.get("SELECT n FROM doc_snapshots WHERE doc_id=?", id)).toBeUndefined()
})

test("the change feed identifies writers and exposes the rich state at each revision", async () => {
  const { docs, id, append } = await fixture()
  const seen: unknown[] = []
  const stop = docs.onChange((docId, { origin, by, revision, fragment }) => {
    if (docId === id) seen.push([origin, by, revision, blocksOf(fragment).map((b) => b.text)])
  })
  await append("!")
  await docs.update(id, { text: "Edited\n\nSecond!", by: "owner/agent:t7", revision: 2 })
  await docs.restore(id, 1, "owner")
  stop()
  await docs.remove(id)
  expect(seen).toEqual([
    ["socket", "person", 2, ["First", "Second!"]],
    ["api", "owner/agent:t7", 3, ["Edited", "Second!"]],
    ["restore", "owner", 4, ["First", "Second"]],
  ])
})

async function eventually(check: () => Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return
    await Bun.sleep(10)
  }
  throw new Error("flush did not complete")
}

test("a stale writer cannot compact another writer's tail and reloads after detecting it", async () => {
  const { docs, id, db, append } = await fixture({ maxUpdates: 1 })
  const other = new DocStore(db)
  const invalidated: string[] = []
  docs.onChange((_, event) => invalidated.push(event.origin))
  await append("x")
  await append("y")
  const winner = await other.update(id, { by: "owner", revision: 1, text: "Winner" })
  await expect(docs.leave(id)).rejects.toMatchObject({ status: 409 })
  expect(invalidated.at(-1)).toBe("invalidate")
  expect(await docs.read(id)).toEqual(winner)
  expect((await rows(db, id)).map((r) => r.seq)).toEqual([2])
  await other.close()
})

test("an update made from another process prevents stale API writes", async () => {
  const { docs, id, db } = await fixture()
  const other = new DocStore(db)
  await other.update(id, { by: "owner", revision: 1, text: "Elsewhere" })
  await expect(docs.update(id, { by: "owner", revision: 1, text: "Here" })).rejects.toMatchObject({
    status: 409,
  })
  expect((await docs.read(id)).text).toBe("Elsewhere")
  await other.close()
})

test("recent forks survive hundreds of edits, then age into the checkpoint", async () => {
  let now = Date.now()
  const { docs, id, db, append, initial } = await fixture({ now: () => new Date(now) })
  for (let i = 0; i < 300; i++) await append("a")
  await docs.leave(id)
  const result = await docs.update(id, {
    text: "Agent\n\nSecond",
    revision: initial.revision,
    by: "t7",
  })
  expect(result.text).toBe("Agent\n\nSecond" + "a".repeat(300))
  now += 31 * 60_000
  await docs.connect(id)
  await append("b")
  await docs.leave(id)
  expect(await db.get("SELECT checkpoint_revision FROM docs WHERE id=?", id)).toEqual({
    checkpoint_revision: result.revision,
  })
  await expect(docs.update(id, { revision: 1, text: "Old", by: "t7" })).rejects.toMatchObject({
    status: 409,
  })
  expect((await docs.read(id)).text).toBe(result.text + "b")
})

test("flush retries transient failures, leaves projection untouched until idle, and lists excerpts", async () => {
  const { docs, id, db, append } = await fixture({ flushMs: 20 })
  const run = db.run.bind(db)
  let failures = 0
  db.run = async (sql, ...args) => {
    if (sql.startsWith("INSERT INTO doc_updates") && !failures) {
      failures++
      throw new Error("transient test failure")
    }
    return run(sql, ...args)
  }
  await append(" retry")
  await eventually(async () => (await rows(db, id)).length === 1)
  expect(failures).toBe(1)
  expect(await db.get("SELECT projected,revision,text FROM docs WHERE id=?", id)).toEqual({
    projected: 1,
    revision: 2,
    text: "First\n\nSecond",
  })
  expect((await docs.list({ query: "retry" }))[0]?.excerpt).toBe("First\n\nSecond retry")
  const reader = new DocStore(db, { writer: false })
  expect((await reader.list({ query: "retry" }))[0]?.excerpt).toBe("First\n\nSecond retry")
  expect((await reader.read(id)).text).toBe("First\n\nSecond retry")
  await reader.close()
  await docs.leave(id)
  expect(await db.get("SELECT projected,excerpt FROM docs WHERE id=?", id)).toEqual({
    projected: 2,
    excerpt: "First\n\nSecond retry",
  })
  const all = db.all.bind(db)
  db.all = (sql, ...args) => {
    if (sql.includes("FROM docs")) expect(sql).not.toMatch(/,text\s+FROM/)
    return all(sql, ...args)
  }
  expect((await docs.list())[0]?.excerpt).toContain("retry")
})

test("shutdown attempts every flush and collects the failures", async () => {
  const { docs, id, db, append } = await fixture()
  await append("broken")
  const second = await docs.create({ title: "Second", by: "owner", text: "OK" })
  const client = new Y.Doc()
  Y.applyUpdate(client, (await docs.connect(second.id)).state)
  const paragraph = client.getXmlFragment("rich").get(0) as Y.XmlElement
  const sv = Y.encodeStateVector(client)
  ;(paragraph.get(0) as Y.XmlText).insert(2, "!")
  await docs.apply(second.id, Y.encodeStateAsUpdate(client, sv), "editor")
  const run = db.run.bind(db)
  db.run = (sql, ...args) => {
    if (sql.startsWith("INSERT INTO doc_updates") && args[0] === id)
      throw new Error("first Doc unavailable")
    return run(sql, ...args)
  }
  await expect(docs.close()).rejects.toBeInstanceOf(AggregateError)
  expect((await new DocStore(db).read(second.id)).text).toBe("OK!")
})

test("title-only writes and no-op restores attribute the previous body to its actual editor", async () => {
  const { docs, id, append } = await fixture()
  await append("!")
  await docs.update(id, { title: "New title", by: "manager" })
  expect((await docs.snapshots(id)).at(-1)).toMatchObject({ by: "person", reason: "before write" })
  await append("?")
  await docs.update(id, { text: "First\n\nSecond!", by: "agent", revision: 3 })
  await docs.restore(id, 2, "manager")
  expect((await docs.snapshots(id)).at(-1)).toMatchObject({ by: "manager", reason: "restored 2" })
})

test("history thins older snapshots and retains a hard ceiling with increasing numbers", async () => {
  let time = Date.now()
  const { docs, id } = await fixture({ historyLimit: 4, now: () => new Date(time) })
  for (let revision = 1; revision <= 6; revision++)
    await docs.update(id, { by: "agent", revision, text: String(revision) })
  expect((await docs.snapshots(id)).map((s) => s.n)).toEqual([4, 5, 6, 7])
  time += 2 * 86400000
  await docs.update(id, { by: "agent", revision: 7, text: "next" })
  expect((await docs.snapshots(id)).map((s) => s.n)).toEqual([7, 8])
})

test("socket rejects other roots, missing dependencies, hidden attributes and oversized state without poisoning the replica", async () => {
  const { docs, id, initial, append } = await fixture()
  const other = new Y.Doc()
  other.getText("extra").insert(0, "extra")
  await expect(docs.apply(id, Y.encodeStateAsUpdate(other), "x")).rejects.toThrow(/rich/)
  const sv = Y.encodeStateVector(other)
  other.getText("extra").insert(5, "!")
  await expect(docs.apply(id, Y.encodeStateAsUpdate(other, sv), "x")).rejects.toThrow(
    /dependencies/,
  )
  const client = new Y.Doc()
  Y.applyUpdate(client, (await docs.connect(id)).state)
  const paragraph = client.getXmlFragment("rich").get(0) as Y.XmlElement
  const before = Y.encodeStateVector(client)
  paragraph.setAttribute("secret", "hidden")
  await expect(docs.apply(id, Y.encodeStateAsUpdate(client, before), "x")).rejects.toThrow(
    /invalid rich/,
  )
  await expect(docs.apply(id, new Uint8Array(docStateLimit + 1), "x")).rejects.toMatchObject({
    status: 413,
  })
  await expect(append("x".repeat(docLimit))).rejects.toMatchObject({ status: 413 })
  expect(await docs.read(id)).toEqual(initial)
  const clean = new Y.Doc()
  Y.applyUpdate(clean, (await docs.connect(id)).state)
  const block = clean.getXmlFragment("rich").get(0) as Y.XmlElement
  const state = Y.encodeStateVector(clean)
  ;(block.get(0) as Y.XmlText).insert(0, "ok ")
  await docs.apply(id, Y.encodeStateAsUpdate(clean, state), "person")
  expect((await docs.read(id)).text).toBe("ok " + initial.text)
})

test("an agent's large parse leaves the Doc queue open to intervening socket edits", async () => {
  const { docs, id, append } = await fixture()
  const writing = docs.update(id, { text: "a".repeat(40000) + "\n\nSecond", by: "t7", revision: 1 })
  await append("!")
  expect((await writing).text.endsWith("Second!")).toBe(true)
})

test("a small Markdown projection cannot hide oversized encoded state across legal frames", async () => {
  const { docs } = await fixture()
  const { id } = await docs.create({
    title: "Images",
    text: "![x](page:x)\n\n![y](page:y)",
    by: "owner",
  })
  const client = new Y.Doc()
  Y.applyUpdate(client, (await docs.connect(id)).state)
  const resize = (index: number) => {
    const state = Y.encodeStateVector(client)
    const image = client.getXmlFragment("rich").get(index) as Y.XmlElement
    image.setAttribute("width", "1".repeat(docStateLimit / 2))
    const delta = Y.encodeStateAsUpdate(client, state)
    expect(delta.length).toBeLessThan(docStateLimit)
    return docs.apply(id, delta, "person")
  }
  await resize(0)
  await expect(resize(1)).rejects.toMatchObject({ status: 413 })
  expect((await docs.read(id)).revision).toBe(2)
})

test("socket edits on this Doc and another finish during worker reconciliation", async () => {
  const { docs, id, append } = await fixture()
  const second = await docs.create({ by: "owner", title: "Other", text: "Other" })
  const client = new Y.Doc()
  Y.applyUpdate(client, (await docs.connect(second.id)).state)
  const sv = Y.encodeStateVector(client)
  const para = client.getXmlFragment("rich").get(0) as Y.XmlElement
  ;(para.get(0) as Y.XmlText).insert(5, "!")
  // Intercept dispatch only to synchronize this test with the actual worker.
  const send = Worker.prototype.postMessage
  const started = Promise.withResolvers<void>()
  let preparations = 0
  Worker.prototype.postMessage = function (task, ...args) {
    if (task.op === "revision") {
      preparations++
      started.resolve()
    }
    return send.call(this, task, ...args)
  }
  try {
    let finished = false
    const body = "Paragraph with **strong** and `code`.\n\n".repeat(1200) + "Second"
    const writing = docs.update(id, { text: body, by: "agent", revision: 1 }).finally(() => {
      finished = true
    })
    await Promise.race([started.promise, writing])
    await Promise.all([
      ...Array.from({ length: 8 }, () => append("!")),
      docs.apply(second.id, Y.encodeStateAsUpdate(client, sv), "other"),
    ])
    expect(finished).toBe(false)
    expect((await docs.read(second.id)).text).toBe("Other!")
    expect((await writing).text).toBe(body + "!".repeat(8))
    expect(preparations).toBe(1)
  } finally {
    Worker.prototype.postMessage = send
    client.destroy()
  }
})

test("plain typing near the Markdown limit does not serialize the full document", async () => {
  const { docs } = await fixture()
  const { id } = await docs.create({
    title: "Near cap",
    by: "owner",
    text: "One\n\n" + "x".repeat(docLimit - 12),
  })
  const client = new Y.Doc()
  Y.applyUpdate(client, (await docs.connect(id)).state)
  const state = Y.encodeStateVector(client)
  const block = client.getXmlFragment("rich").get(0) as Y.XmlElement
  ;(block.get(0) as Y.XmlText).insert(3, "!")
  const send = Worker.prototype.postMessage
  let projects = 0
  Worker.prototype.postMessage = function (task, ...args) {
    if (task.op === "project") projects++
    return send.call(this, task, ...args)
  }
  try {
    await docs.apply(id, Y.encodeStateAsUpdate(client, state), "person")
    expect(projects).toBe(0)
    expect((await docs.read(id)).text.startsWith("One!")).toBe(true)
    expect(projects).toBe(1)
  } finally {
    Worker.prototype.postMessage = send
    client.destroy()
  }
})

test("projection timeouts leave a durable tail, readable stale text and backoff", async () => {
  let calls = 0,
    now = Date.now()
  const { docs, db, id, append, initial } = await fixture({
    now: () => new Date(now),
    project: async () => {
      calls++
      throw new Error("worker timed out")
    },
  })
  await append("!")
  await docs.leave(id)
  expect((await rows(db, id)).map((r) => r.seq)).toEqual([2])
  expect(await docs.read(id)).toMatchObject({
    projectionStale: true,
    currentRevision: 2,
    revision: 1,
    text: initial.text,
  })
  expect((await docs.list())[0]).toMatchObject({ projectionStale: true, excerpt: initial.text })
  expect(calls).toBe(1)
  now += 5001
  await docs.read(id)
  expect(calls).toBe(2)
  now += 5001
  await docs.read(id)
  expect(calls).toBe(2)
  await docs.close()
  const reader = new DocStore(db, { writer: false })
  expect((await reader.read(id)).text).toBe(initial.text + "!")
  await reader.close()
})

test("a failed projection cannot delay persistence of the accepted Yjs bytes", async () => {
  const gate = Promise.withResolvers<string>()
  const started = Promise.withResolvers<void>()
  const { docs, db, id, append } = await fixture({
    project: async () => {
      started.resolve()
      return gate.promise
    },
  })
  await append("!")
  const closing = docs.leave(id)
  await started.promise
  try {
    expect((await rows(db, id)).map((r) => r.seq)).toEqual([2])
  } finally {
    gate.resolve("\0")
    await closing
  }
  expect(await docs.read(id)).toMatchObject({
    projectionStale: true,
    revision: 1,
    currentRevision: 2,
  })
})

test("one broken stale replica cannot hide other Docs in search", async () => {
  const { docs, db, id } = await fixture()
  const good = await docs.create({ title: "Another draft", by: "owner", text: "Healthy" })
  await docs.leave(id)
  await db.run("UPDATE docs SET projected=0,checkpoint=? WHERE id=?", new Uint8Array([255]), id)
  const listed = await docs.list({ query: "draft" })
  expect(listed).toHaveLength(2)
  expect(listed.find((r) => r.id === id)).toMatchObject({
    projectionStale: true,
    excerpt: "First\n\nSecond",
  })
  expect(listed.find((r) => r.id === good.id)).toMatchObject({ excerpt: "Healthy" })
})

test("NUL and escaping growth are refused before fan-out and preserve the accepted replica", async () => {
  const { docs, id, append, initial } = await fixture()
  let events = 0
  docs.onChange(() => {
    events++
  })
  await expect(append("abc\0def")).rejects.toThrow(/null/)
  expect(await docs.read(id)).toEqual(initial)
  const client = new Y.Doc()
  Y.applyUpdate(client, (await docs.connect(id)).state)
  const state = Y.encodeStateVector(client)
  const block = client.getXmlFragment("rich").get(0) as Y.XmlElement
  ;(block.get(0) as Y.XmlText).insert(0, "<".repeat(docLimit / 2))
  await expect(
    docs.apply(id, Y.encodeStateAsUpdate(client, state), "writer"),
  ).rejects.toMatchObject({ status: 413 })
  expect(events).toBe(0)
  expect(await docs.read(id)).toEqual(initial)
  client.destroy()
})

test("title-only writes ignore expired body revisions and preserve concurrent edits", async () => {
  const { docs, id, append } = await fixture({ maxUpdates: 1 })
  await append("A")
  await append("B")
  await docs.leave(id)
  await docs.connect(id)
  await Promise.all([
    append("C"),
    docs.update(id, { by: "owner", revision: 1, title: "Renamed" }),
    append("D"),
  ])
  expect(await docs.read(id)).toMatchObject({ title: "Renamed", text: "First\n\nSecondABCD" })
})

test("a plan prepared across a replaced replica with the same revision is refused", async () => {
  const { docs, id, db } = await fixture()
  const send = Worker.prototype.postMessage
  const started = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>()
  Worker.prototype.postMessage = function (task, ...args) {
    if (task.op !== "revision") return send.call(this, task, ...args)
    started.resolve()
    void resume.promise.then(() => send.call(this, task, ...args))
  }
  try {
    const writing = docs.update(id, { by: "owner", revision: 1, text: "a".repeat(40000) })
    await Promise.race([started.promise, writing])
    await db.run("UPDATE docs SET generation=generation+1 WHERE id=?", id)
    await expect(docs.leave(id)).rejects.toMatchObject({ status: 409 })
    await docs.connect(id)
    resume.resolve()
    await expect(writing).rejects.toThrow(/replica changed/)
    expect((await docs.read(id)).revision).toBe(1)
  } finally {
    resume.resolve()
    Worker.prototype.postMessage = send
  }
})

test("agent updates with missing insert or delete dependencies cannot be committed", () => {
  const upstream = new Y.Doc(),
    target = new Y.Doc()
  const text = upstream.getText("body")
  text.insert(0, "A")
  const base = Y.encodeStateVector(upstream)
  text.insert(1, "B")
  expect(() => checkedReplica(target, Y.encodeStateAsUpdate(upstream, base))).toThrow(
    /dependencies/,
  )
  const latest = Y.encodeStateVector(upstream)
  text.delete(0, 1)
  expect(() => checkedReplica(target, Y.encodeStateAsUpdate(upstream, latest))).toThrow(
    /dependencies/,
  )
  expect(target.share.size).toBe(0)
  upstream.destroy()
  target.destroy()
})

test("the Docs migration requires authorship and initializes projection and generation", async () => {
  const { db, id } = await fixture()
  expect(
    await db.get("SELECT revision,projected,generation,last_by FROM docs WHERE id=?", id),
  ).toEqual({ revision: 1, projected: 1, generation: 0, last_by: "owner" })
  await expect(db.run("UPDATE docs SET last_by=NULL WHERE id=?", id)).rejects.toThrow()
})

test("a changed target block still conflicts while an agent plan is in flight", async () => {
  const { docs, id, append } = await fixture()
  const send = Worker.prototype.postMessage
  const started = Promise.withResolvers<void>()
  Worker.prototype.postMessage = function (task, ...args) {
    if (task.op === "revision") started.resolve()
    return send.call(this, task, ...args)
  }
  try {
    const writing = docs.update(id, {
      text: "First\n\n" + "changed ".repeat(5000),
      by: "agent",
      revision: 1,
    })
    await Promise.race([started.promise, writing])
    await append("!")
    await expect(writing).rejects.toMatchObject({
      status: 409,
      current: { revision: 2, text: "First\n\nSecond!" },
    })
  } finally {
    Worker.prototype.postMessage = send
  }
})
