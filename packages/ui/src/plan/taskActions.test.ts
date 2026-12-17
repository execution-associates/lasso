import { describe, expect, it } from "vitest"
import { fixturePlan } from "./fixtures.ts"
import {
  boxSelection,
  carrierOf,
  changeFor,
  clickSelection,
  nextMonday,
  noSelection,
  restoreOf,
  selectRange,
  selectionIn,
  taskMenuChoice,
  taskMenuItems,
  toggleSelected,
} from "./taskActions.ts"

const order = ["a", "b", "c", "d", "e"]
const none = { shift: false, meta: false, ctrl: false }

describe("picking tasks", () => {
  it("x toggles one task in and out, and it becomes the anchor", () => {
    const once = toggleSelected(noSelection, "b")
    expect(once).toEqual({ ids: ["b"], anchor: "b" })
    expect(toggleSelected(once, "b")).toEqual({ ids: [], anchor: "b" })
  })

  it("shift-click picks every row from the anchor, either way, adding to what is picked", () => {
    const from = toggleSelected(noSelection, "b")
    expect(selectRange(from, order, "d").ids).toEqual(["b", "c", "d"])
    expect(selectRange(toggleSelected(noSelection, "d"), order, "b").ids).toEqual(["d", "b", "c"])
    const more = selectRange({ ids: ["e"], anchor: "a" }, order, "b")
    expect(more.ids).toEqual(["e", "a", "b"])
    expect(more.anchor).toBe("a")
  })

  it("shift-click with no anchor on the page picks just that row", () => {
    expect(selectRange({ ids: [], anchor: "gone" }, order, "c")).toEqual({
      ids: ["c"],
      anchor: "c",
    })
  })

  it("a plain click opens; ⌘ or Ctrl toggles; shift ranges", () => {
    expect(clickSelection(noSelection, order, "c", none)).toBeNull()
    expect(clickSelection(noSelection, order, "c", { ...none, meta: true })?.ids).toEqual(["c"])
    expect(clickSelection(noSelection, order, "c", { ...none, ctrl: true })?.ids).toEqual(["c"])
    expect(
      clickSelection({ ids: ["a"], anchor: "a" }, order, "c", { ...none, shift: true })?.ids,
    ).toEqual(["a", "b", "c"])
  })

  it("the row's own box always picks, ranging with shift", () => {
    expect(boxSelection(noSelection, order, "c", none).ids).toEqual(["c"])
    expect(
      boxSelection({ ids: ["a"], anchor: "a" }, order, "b", { ...none, shift: true }).ids,
    ).toEqual(["a", "b"])
  })

  it("Esc's empty selection, and picks that left the page dropped", () => {
    expect(noSelection.ids).toEqual([])
    expect(selectionIn({ ids: ["z", "c", "a"], anchor: "c" }, order).ids).toEqual(["a", "c"])
  })
})

const plan = fixturePlan()
const task = plan.tasks.find((one) => one.status === "todo")!
const base = {
  tasks: [task],
  selection: false,
  page: "root" as const,
  carrier: null,
  today: "2026-12-17",
  areas: plan.areas.map((one) => ({ id: one.id, name: one.name })),
  bots: ["eba", "stub"],
}
const ids = (items: ReadonlyArray<{ readonly id: string }>) => items.map((one) => one.id)

describe("a task's menu", () => {
  it("offers Message <carrier> only when the carrier is live", () => {
    expect(ids(taskMenuItems(base))).not.toContain("message:carrier")
    const live = taskMenuItems({
      ...base,
      carrier: { kind: "bot", address: "t3", label: "eba" },
    })
    expect(live[0]).toMatchObject({ id: "message:carrier", label: "Message eba…" })
    expect(ids(live)).toContain("message:duet")
  })

  it("names the carrier: the live agent first, else the running bot, else none", () => {
    const agents = [{ address: "t7", id: "abc", title: "Fix the swipe" }]
    const bots = [
      { name: "eba", terminal: "t3" },
      { name: "stub", terminal: null },
    ]
    expect(carrierOf({ agent: "t7", carriedBy: "eba" }, agents, bots)).toEqual({
      kind: "agent",
      address: "t7",
      label: "Fix the swipe",
    })
    expect(carrierOf({ agent: "t9", carriedBy: "eba" }, agents, bots)?.label).toBe("eba")
    expect(carrierOf({ agent: null, carriedBy: "stub" }, agents, bots)).toBeNull()
    expect(carrierOf({ agent: null, carriedBy: "you" }, agents, bots)).toBeNull()
    expect(carrierOf({ agent: null, carriedBy: null }, agents, bots)).toBeNull()
  })

  it("on a selection hides the message items, Open, Copy link and Select, and offers Clear", () => {
    const other = plan.tasks.find((one) => one.id !== task.id && one.status === "todo")!
    const items = ids(
      taskMenuItems({
        ...base,
        tasks: [task, other],
        selection: true,
        carrier: { kind: "bot", address: "t3", label: "eba" },
      }),
    )
    expect(items).not.toContain("message:carrier")
    expect(items).not.toContain("message:duet")
    expect(items).not.toContain("open")
    expect(items).not.toContain("select")
    expect(items).toContain("clear")
    expect(items).toContain("cancel")
  })

  it("a selection of one is still a selection: no message items", () => {
    expect(ids(taskMenuItems({ ...base, selection: true }))).not.toContain("message:duet")
  })

  it("its status page checks the status it has", () => {
    const items = taskMenuItems({ ...base, page: "status" })
    expect(items.find((one) => one.checked === true)?.id).toBe(`status:${task.status}`)
  })

  it("Due offers today, tomorrow and next Monday", () => {
    expect(ids(taskMenuItems({ ...base, page: "due" })).slice(0, 3)).toEqual([
      "due:2026-12-17",
      "due:2026-12-18",
      "due:2026-12-21",
    ])
    expect(nextMonday("2026-12-21")).toBe("2026-12-28")
  })

  it("reads each choice back into what it does", () => {
    expect(taskMenuChoice("status:done")).toEqual({ kind: "change", change: { status: "done" } })
    expect(taskMenuChoice("due:")).toEqual({ kind: "change", change: { due: null } })
    expect(taskMenuChoice("area:exa")).toEqual({
      kind: "change",
      change: { areaId: "exa", projectId: null, milestoneId: null },
    })
    expect(taskMenuChoice("bot:")).toEqual({ kind: "change", change: { owner: null } })
    expect(taskMenuChoice("page:due")).toEqual({ kind: "page", page: "due" })
    expect(taskMenuChoice("message:duet")).toEqual({ kind: "message", to: "duet" })
    expect(taskMenuChoice("cancel")).toEqual({ kind: "change", change: { status: "cancelled" } })
    expect(taskMenuChoice("nonsense")).toBeNull()
  })
})

describe("a change's way back", () => {
  it("restores the fields it changed, and skips what is so already", () => {
    expect(restoreOf(task, { status: "done", starred: !task.starred })).toEqual({
      status: task.status,
      starred: task.starred,
    })
    expect(changeFor(task, { status: task.status })).toEqual({})
  })
})
