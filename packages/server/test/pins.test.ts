import { afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import { Pins } from "../src/pins.ts"
import { memoryStore } from "../src/store.ts"

const opened: Array<Db> = []
const fresh = async (): Promise<Db> => {
  const db = await memoryStore()
  opened.push(db)
  return db
}
afterEach(async () => {
  await Promise.all(opened.splice(0).map((db) => db.close()))
})

test("pins keep the order they were made in, survive a reopen, and a re-pin does not move one", async () => {
  const db = await fresh()
  const pins = new Pins(db)
  expect(await pins.all()).toEqual([])
  await pins.set("t3", true)
  await pins.set("macmini/t2", true)
  expect(await pins.set("t3", true)).toEqual(["t3", "macmini/t2"])
  expect(await new Pins(db).all()).toEqual(["t3", "macmini/t2"])
  expect(await pins.set("t3", false)).toEqual(["macmini/t2"])
  expect(await pins.set("t9", false)).toEqual(["macmini/t2"])
})

test("a pin of a terminal that is gone drops on the next write", async () => {
  const pins = new Pins(await fresh())
  await pins.set("t3", true)
  await pins.set("t4", true)
  await pins.set("macmini/t2", true)
  // t4 closed; macmini is out of reach, so its pin stays.
  expect(await pins.set("t5", true, (one) => one === "t4")).toEqual(["t3", "macmini/t2", "t5"])
})

test("a reorder puts the keys given first, the rest after, and passes over what is not pinned", async () => {
  const pins = new Pins(await fresh())
  await pins.set("t3", true)
  await pins.set("bot:ada", true)
  await pins.set("macmini/t2", true)
  expect(await pins.reorder(["macmini/t2", "t9", "t3"])).toEqual(["macmini/t2", "t3", "bot:ada"])
  expect(await pins.all()).toEqual(["macmini/t2", "t3", "bot:ada"])
  // A gone pin drops as it reorders.
  expect(await pins.reorder(["bot:ada"], (one) => one === "t3")).toEqual(["bot:ada", "macmini/t2"])
})
