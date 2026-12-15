import { expect, test } from "bun:test"
import { HumanInput } from "../src/human-input.ts"

test("keys and composer changes track activity separately per terminal until submission or clearing", () => {
  let now = 1
  const input = new HumanInput(() => now)
  expect(input.read("t1")).toEqual({ lastKeyAt: null, typing: false })
  for (const end of [13, 3, 21]) {
    input.keys("t1", Buffer.from("draft"))
    expect(input.read("t1")).toEqual({ lastKeyAt: now, typing: true })
    now++
    input.keys("t1", new Uint8Array([end]))
    expect(input.read("t1")).toEqual({ lastKeyAt: now, typing: false })
  }
  input.keys("t1", Buffer.from("first\rsecond"))
  expect(input.read("t1").typing).toBe(true)
  input.composer("t2", true)
  now++
  input.composer("t2", false)
  input.prune(new Set(["t2"]))
  expect(input.read("t1").lastKeyAt).toBeNull()
  expect(input.read("t2")).toEqual({ lastKeyAt: now, typing: false })
})
