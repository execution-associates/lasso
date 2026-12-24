import { describe, expect, it } from "vitest"
import type { Parked } from "@throne/protocol"
import { ask, at, epoch } from "./chat.fixtures.ts"
import { doneItems, doneKey, recentMs, shownDone } from "./done.ts"

const parked = (id: number, ms: number): Parked => ({
  id,
  title: `Agent ${id}`,
  cwd: "/p",
  machine: null,
  labels: {},
  summary: null,
  parkedMs: ms,
})

describe("Done", () => {
  it("holds the agents marked done and the asks settled, newest first, the live copy of one still undoable winning", () => {
    const undoable = ask("a3", 1, { state: "dropped", reopen_until: at(100), closed_at: at(50) })
    // Chat's closed list may hold an older copy of it.
    const { reopen_until: _, ...stale } = undoable
    const items = doneItems({
      parked: [parked(1, epoch + 10_000), parked(2, epoch + 40_000)],
      closedAsks: [
        ask("a1", 1, { state: "withdrawn", closed_at: at(30) }),
        stale,
        ask("p1", 1, { state: "answered", category: "permission", closed_at: at(45) }),
      ],
      asks: [undoable, ask("a4", 1)],
    })
    expect(items.map(doneKey)).toEqual(["ask:a3", "parked:2", "ask:a1", "parked:1"])
    const held = items[0]
    expect(held?.kind === "ask" && held.ask.reopen_until).toBe(at(100))
  })

  it("shows the last week's few, the rest on demand", () => {
    const now = epoch + 30 * 86_400_000
    const items = doneItems({
      parked: [
        ...Array.from({ length: 10 }, (_, i) => parked(i, now - i * 60_000)),
        parked(99, now - recentMs - 1),
      ],
      closedAsks: [],
      asks: [],
    })
    const few = shownDone(items, now, false)
    expect(few.shown.length).toBe(8)
    expect(few.more).toBe(3)
    const all = shownDone(items, now, true)
    expect(all.shown.length).toBe(11)
    expect(all.more).toBe(0)
  })
})
