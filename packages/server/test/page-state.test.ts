import { FORMER_NAME } from "@throne/protocol"
import { memoryStore } from "../src/store.ts"
import type { Db } from "@throne/chat-server/pg"
import { afterEach, expect, test } from "bun:test"
import { PageState, type StateAddress } from "../src/page-state.ts"

const stores: Db[] = []
async function database() {
  const db = await memoryStore()
  stores.push(db)
  return db
}
afterEach(async () => {
  await Promise.all(stores.splice(0).map((db) => db.close()))
})

const shared: StateAddress = { page: "agent", id: "app", scope: "shared", viewer: "owner" }
const mine: StateAddress = { ...shared, scope: "mine" }

test("state revisions, prefix matching and deletion stay scoped to one page", async () => {
  const store = await database()
  const state = new PageState(store)
  for (const key of ["", "x".repeat(201)])
    await expect(state.set(shared, key, null, "owner")).rejects.toThrow(/200/)
  const key = "%".repeat(200)
  expect(await state.set(shared, key, 1, "owner")).toBe(1)
  expect(await state.set({ ...shared, viewer: "another" }, key, { n: 2 }, "another")).toBe(2)
  expect(await new PageState(store).get(shared, key)).toEqual({ value: { n: 2 }, rev: 2 })
  expect(await state.keys(shared, "%")).toEqual([key])
  expect(await state.keys(shared, "_")).toEqual([])
  expect(await state.set(mine, "ls:one", null, "owner")).toBe(3)
  expect(await state.entries(mine, "ls:", 1000)).toEqual({
    entries: [["ls:one", null, 3]],
    omitted: [],
  })
  expect(await state.entries(mine, "ls:", 3)).toEqual({ entries: [], omitted: [["ls:one", 4, 3]] })
  const other = { ...shared, id: "other" }
  await state.set(other, "keep", true, "owner")
  await state.forget("agent", "app")
  expect(await state.keys(shared)).toEqual([])
  expect(await state.keys(mine)).toEqual([])
  expect(await state.keys(other)).toEqual(["keep"])
  await state.forget("agent")
  expect(await state.keys(other)).toEqual([])
})

test("a page's byte budget spans all viewers and excludes the replaced value", async () => {
  const state = new PageState(await database())
  const full = "é".repeat(128 * 1024 - 1)
  await expect(state.set(shared, "bad", full + "a", "owner")).rejects.toThrow(/256 KiB/)
  for (let i = 0; i < 40; i++) await state.set(shared, String(i), full, "owner")
  await expect(state.set(mine, "over", 1, "owner")).rejects.toThrow(/10 MiB/)
  expect(await state.set(shared, "1", true, "owner")).toBe(41)
  expect(await state.set(mine, "over", 1, "owner")).toBe(42)
})

test("5,000 keys allow updates and refuse a new key until another is deleted", async () => {
  const state = new PageState(await database())
  for (let i = 0; i < 5000; i++) await state.set(shared, String(i), 0, "owner")
  await expect(state.set(mine, "extra", 0, "owner")).rejects.toThrow(/5,000/)
  expect(await state.set(shared, "0", 1, "owner")).toBe(5001)
  expect(await state.delete(shared, "1")).toBe(5002)
  expect(await state.set(mine, "extra", 0, "owner")).toBe(5003)
}, 120_000)

test("localStorage counts stored JSON per viewer before escaping it", async () => {
  const store = await database()
  const state = new PageState(store)
  const chunk = "<".repeat(256 * 1024 - 2)
  for (let i = 0; i < 8; i++) await state.set(mine, `ls:${i}`, chunk, "owner")
  const snapshot = await state.entries(mine, "ls:", 2 * 1024 * 1024)
  expect(snapshot.entries.length).toBe(8)
  expect(snapshot.omitted.length).toBe(0)
  await expect(state.set(mine, "ls:extra", "x", "owner")).rejects.toThrow(/2 MiB/)
  await state.set({ ...mine, viewer: "different" }, "ls:extra", "x", "different")
  await state.set(shared, "ls:extra", "x", "agent")
  await state.set(mine, "other", "x", "owner")
  await state.set(mine, "ls:0", "x", "owner")
  const removed = await state.delete(mine, "ls:0")
  expect(await new PageState(store).set(mine, "ls:0", "new", "owner")).toBeGreaterThan(removed)
})

test("a pane has a shared 50 MiB ceiling across page ids", async () => {
  const state = new PageState(await database())
  const value = "x".repeat(256 * 1024 - 2)
  for (let i = 0; i < 200; i++)
    await state.set({ ...shared, id: String(i % 5) }, String(i), value, "agent")
  await expect(state.set(shared, "full", 0, "agent")).rejects.toThrow(/50 MiB/)
  await state.set({ ...shared, page: "other" }, "free", 0, "agent")
  await state.forget(shared.page, "0")
  await state.set(shared, "free", 0, "agent")
})

test("concurrent writes share the last key slot and only the winner advances the revision", async () => {
  const db = await database()
  await db.exec(`INSERT INTO page_state(page,page_id,scope,viewer,key,value,rev,at,"by")
    SELECT 'agent','app','shared','',i::text,'0',i,0,'owner' FROM generate_series(1,4999) i;
    INSERT INTO page_state_revisions VALUES ('agent','app',4999)`)
  const state = new PageState(db)
  const results = await Promise.allSettled([
    state.set(shared, "a", 1, "owner"),
    state.set(mine, "b", 2, "owner"),
  ])
  expect(results.filter((result) => result.status === "fulfilled")).toEqual([
    { status: "fulfilled", value: 5000 },
  ])
  const failure = results.find((result) => result.status === "rejected")
  expect(failure?.reason.message).toContain("5,000")
  expect(await state.set(shared, "1", 3, "owner")).toBe(5001)
})

test("shared changes compare per key, advance the page clock and retain deletion revisions", async () => {
  const db = await database(),
    state = new PageState(db)
  await state.set(shared, "local", 1, "owner")
  await state.delete(shared, "local")
  expect(await db.all("SELECT * FROM page_deletes")).toEqual([])
  await state.forget(shared.page)
  await db.run(
    "INSERT INTO shares(slug,page,page_id,account,host,config) VALUES ('s',?,?,'a','x','{}')",
    shared.page,
    shared.id,
  )
  expect(await state.set(shared, "a", 1, "owner")).toBe(1)
  expect(await state.merge(shared, "a", "tie", 1, "guest")).toBeFalse()
  expect(await state.merge(shared, "b", "remote", 12, "guest")).toBeTrue()
  expect(await state.merge(shared, "a", null, 5, "guest")).toBeTrue()
  expect(await state.get(shared, "a")).toEqual({ value: null, rev: 5 })
  expect(await state.delete(shared, "a")).toBe(13)
  expect(await state.merge(shared, "a", "stale", 12, "guest")).toBeFalse()
  expect(await state.merge(shared, "b", undefined, 15, "guest")).toBeTrue()
  expect(await state.merge(shared, "b", false, 14, "guest")).toBeFalse()
  expect(await state.keys(shared)).toEqual([])
  expect(await state.set(shared, "b", false, "owner")).toBe(16)
  await state.acknowledge(shared.page, shared.id, "a", 13)
  expect(await db.all("SELECT * FROM page_deletes")).toEqual([])
})

test("the owner's shared state is kept under the source the sharing Worker is replayed from", async () => {
  const store = await database()
  await new PageState(store).set(shared, "score", 1, "owner")
  // share-edge.ts replays what is not the edge's own by this word, which every release has written.
  expect(await store.get("SELECT source FROM page_state WHERE key = 'score'")).toEqual({
    source: FORMER_NAME,
  })
})
