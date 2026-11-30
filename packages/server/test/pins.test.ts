import { expect, test } from "bun:test"
import { Pins } from "../src/pins.ts"
import { openStore } from "../src/store.ts"

test("pins keep the order they were made in, survive a reopen, and a re-pin does not move one", () => {
  const db = openStore(":memory:")
  const pins = new Pins(db)
  expect(pins.all()).toEqual([])
  pins.set("t3", true)
  pins.set("macmini/t2", true)
  expect(pins.set("t3", true)).toEqual(["t3", "macmini/t2"])
  expect(new Pins(db).all()).toEqual(["t3", "macmini/t2"])
  expect(pins.set("t3", false)).toEqual(["macmini/t2"])
  expect(pins.set("t9", false)).toEqual(["macmini/t2"])
})

test("a pin of a terminal that is gone drops on the next write", () => {
  const pins = new Pins(openStore(":memory:"))
  pins.set("t3", true)
  pins.set("t4", true)
  pins.set("macmini/t2", true)
  // t4 closed; macmini is out of reach, so its pin stays.
  expect(pins.set("t5", true, (one) => one === "t4")).toEqual(["t3", "macmini/t2", "t5"])
})

test("a reorder puts the keys given first, the rest after, and passes over what is not pinned", () => {
  const pins = new Pins(openStore(":memory:"))
  pins.set("t3", true)
  pins.set("bot:ada", true)
  pins.set("macmini/t2", true)
  expect(pins.reorder(["macmini/t2", "t9", "t3"])).toEqual(["macmini/t2", "t3", "bot:ada"])
  expect(pins.all()).toEqual(["macmini/t2", "t3", "bot:ada"])
  // A gone pin drops as it reorders.
  expect(pins.reorder(["bot:ada"], (one) => one === "t3")).toEqual(["bot:ada", "macmini/t2"])
})
