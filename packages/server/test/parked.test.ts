import { afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import type { Terminal } from "@throne/protocol"
import { archiveLabel, archiveNote, ParkedAgents, Seen, withArchiveNote } from "../src/parked.ts"
import { memoryStore } from "../src/store.ts"

const dbs: Db[] = []
const fresh = async (): Promise<Db> => {
  const db = await memoryStore()
  dbs.push(db)
  return db
}
afterEach(async () => {
  await Promise.all(dbs.splice(0).map((db) => db.close()))
})

const agent = (more: Partial<Terminal> = {}): Terminal => ({
  address: "t3",
  name: null,
  title: "Fix the inbox",
  cwd: "/work/checkout",
  program: "claude",
  live: true,
  status: { state: "done", kind: null, msg: "fixed two bugs" },
  statusMs: 1,
  turn: 4,
  labels: { "throne.kind": "agent", "throne.project": "throne" },
  cols: 80,
  rows: 24,
  createdMs: 1,
  ...more,
})

test("a parked agent comes back in its folder, on its machine, with its labels, the folder vouched for", async () => {
  const parked = new ParkedAgents(await fresh(), () => 1000)
  const here = await parked.park(agent())
  const there = await parked.park(agent({ address: "box/t9", cwd: "/home/dev/x" }))
  expect((await parked.list()).length).toBe(2)
  expect(here).toMatchObject({ title: "Fix the inbox", summary: "fixed two bugs", machine: null })

  expect((await parked.take(here?.id ?? 0))?.params).toEqual({
    argv: ["claude", "--continue"],
    cwd: "/work/checkout",
    // throne answers the trust dialog in the folder it ran in.
    labels: {
      "throne.kind": "agent",
      "throne.project": "throne",
      "throne.trusted": "/work/checkout",
    },
  })
  expect(await parked.take(here?.id ?? 0)).toBeUndefined()
  expect((await parked.take(there?.id ?? 0))?.params).toMatchObject({
    on: "box",
    cwd: "/home/dev/x",
  })
  expect(await parked.list()).toEqual([])
})

test("only throne's own agents park, and one that could not start is put back", async () => {
  const parked = new ParkedAgents(await fresh())
  expect(await parked.park(agent({ labels: {} }))).toBeUndefined()
  expect(await parked.park(agent({ labels: { "throne.kind": "bot" } }))).toBeUndefined()
  const one = await parked.park(agent())
  const taken = await parked.take(one?.id ?? 0)
  if (taken) await parked.restore(taken.row)
  expect((await parked.list()).map((entry) => entry.title)).toEqual(["Fix the inbox"])
  expect((await parked.list())[0]?.id).toBe(one?.id)
  expect(await parked.forget((await parked.list())[0]?.id ?? 0)).toBe(true)
})

test("a parked agent keeps its session: resumed by it, a message as its first turn, renamed, read", async () => {
  const parked = new ParkedAgents(await fresh())
  const session = {
    id: "2657f1c0-0454-4ce7-a400-4e758407793b",
    path: "/h/.claude/projects/-w/x.jsonl",
    machine: null,
  }
  const one = await parked.park(agent(), session)
  expect(one?.session).toBe(session.id)
  expect(await parked.sessionOf(one?.id ?? 0)).toEqual(session)
  expect((await parked.rename(one?.id ?? 0, "Inbox fix"))?.title).toBe("Inbox fix")
  expect((await parked.take(one?.id ?? 0, "carry on"))?.params.argv).toEqual([
    "claude",
    "--resume",
    session.id,
    "carry on",
  ])
})

test("one started to archive itself when finished is told so again when resumed", async () => {
  const parked = new ParkedAgents(await fresh())
  const labels = { "throne.kind": "agent", [archiveLabel]: "1" }
  const one = await parked.park(agent({ labels }))
  expect((await parked.take(one?.id ?? 0, "one more thing"))?.params.argv).toEqual([
    "claude",
    "--continue",
    "--append-system-prompt",
    archiveNote,
    "one more thing",
  ])
})

test("the archive note joins a system prompt note already there", () => {
  const argv = ["claude", "--append-system-prompt", "browsers"]
  withArchiveNote(argv)
  expect(argv).toEqual(["claude", "--append-system-prompt", `browsers\n\n${archiveNote}`])
})

test("seen marks are shared, and marks for terminals that are gone are dropped", async () => {
  const seen = new Seen(await fresh())
  expect(await seen.all()).toEqual({})
  await seen.mark("t1", 2, new Set(["t1", "t2"]))
  await seen.mark("t2", 5, new Set(["t1", "t2"]))
  expect(await seen.all()).toEqual({ t1: 2, t2: 5 })
  expect(await seen.mark("t2", 6, new Set(["t2"]))).toEqual({ t2: 6 })
})

test("a parked agent keeps the terminal it was and its name, for old links to its page", async () => {
  const parked = new ParkedAgents(await fresh(), () => 1000)
  expect(await parked.park(agent({ address: "box/t1h6" }))).toMatchObject({
    address: "box/t1h6",
    name: null,
  })
  const named = await parked.park(agent({ name: "inbox" }))
  expect(named).toMatchObject({ address: "t3", name: "inbox" })
  // Put back after a failed resume, it still answers to both.
  const taken = await parked.take(named?.id ?? 0)
  if (taken) await parked.restore(taken.row)
  expect((await parked.list()).find((one) => one.id === named?.id)).toMatchObject({ name: "inbox" })
})

test("a terminal started after an agent was parked takes its address and name from it", async () => {
  const parked = new ParkedAgents(await fresh(), () => 1000)
  const done = await parked.park(agent({ name: "inbox" }))
  // The terminal that parked, seen before it is gone, keeps them.
  await parked.taken([agent({ name: "inbox", createdMs: 1 })])
  expect((await parked.list())[0]).toMatchObject({ address: "t3", name: "inbox" })
  await parked.taken([agent({ address: "t3", name: null, createdMs: 2000 })])
  expect((await parked.list())[0]).toMatchObject({ id: done?.id, address: null, name: "inbox" })
  await parked.taken([agent({ address: "t8", name: "inbox", createdMs: 3000 })])
  expect((await parked.list())[0]).toMatchObject({ address: null, name: null })
})

test("a parked share keeps its terminal identity when the old address is reused", async () => {
  const db = await fresh(),
    parked = new ParkedAgents(db, () => 1000),
    ref = JSON.stringify(["t3", 1])
  await db.run(
    "INSERT INTO shares(slug,page,page_id,account,host,config,owner_ref) VALUES('s','t3','a','a','x','{}',?)",
    ref,
  )
  const owner = await parked.park(agent())
  await parked.taken([agent({ createdMs: 2000 })])
  expect((await parked.list())[0]?.address).toBeNull()
  expect((await parked.take(owner!.id))?.params.labels).toMatchObject({ "throne.shareOwner": ref })
})
