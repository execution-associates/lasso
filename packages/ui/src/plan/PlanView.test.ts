import { describe, expect, it } from "vitest"
import { fixtureNow, fixturePlan } from "./fixtures.ts"
import { areasWorstFirst, projectsOf, troubleOf } from "./lens.ts"
import { defaultRhythmArea, rowsOf, taskOrder, tasksLensOf } from "./PlanView.ts"

const plan = fixturePlan()
const props = (at: Parameters<typeof rowsOf>[0]["at"]) => ({
  plan,
  state: "present" as const,
  at,
  now: fixtureNow,
  agents: [],
  bots: [],
  picks: { ids: [], anchor: null },
  completing: [],
  covered: false,
})
const model = (over: Partial<Parameters<typeof rowsOf>[1]> = {}) => ({
  focus: -1,
  held: null,
  peeked: [],
  more: [],
  layout: "list" as const,
  blockedOnly: false,
  closedOpen: [],
  projectsDone: false,
  paceOpen: false,
  updates: null,
  updatesError: null,
  writing: null,
  botDay: null,
  groupBy: "area" as const,
  areaFilter: null,
  botFilter: null,
  mine: false,
  dueWeek: false,
  showStale: false,
  showClosed: false,
  showRhythms: true,
  folded: [],
  settingsOpen: false,
  addingSeer: false,
  menu: null,
  menus: 0,
  rhythmDraft: null,
  archivedOpen: false,
  ...over,
})

describe("Plan's keys walk the rows as drawn", () => {
  it("lists each area, worst first, with only the projects in trouble under it", () => {
    const rows = rowsOf(props({ kind: "plan", lens: "areas" }), model())
    const areas = rows.filter((row) => row.kind === "area").map((row) => row.id)
    expect(areas).toEqual(areasWorstFirst(plan).map((area) => area.id))
    const exa = troubleOf(plan, "exa").shown.map((project) => project.id)
    const under = rows.filter((row) => row.kind === "project" && row.parent === "area:exa")
    expect(under.map((row) => row.id)).toEqual(exa)
  })

  it("peeking an area shows all its open projects; peeking a project its next tasks", () => {
    const peeked = rowsOf(props({ kind: "plan", lens: "areas" }), model({ peeked: ["area:exa"] }))
    const under = peeked.filter((row) => row.kind === "project" && row.parent === "area:exa")
    expect(under.map((row) => row.id)).toEqual(projectsOf(plan, "exa").map((one) => one.id))
    const tasks = rowsOf(
      props({ kind: "plan", lens: "areas" }),
      model({ peeked: ["project:portal"] }),
    ).filter((row) => row.kind === "task" && row.parent === "project:portal")
    expect(tasks.length).toBeGreaterThan(0)
    expect(tasks.length).toBeLessThanOrEqual(5)
  })

  it("b leaves only blocked tasks, on the list and on the board", () => {
    const blocked = (layout: "list" | "board") =>
      rowsOf(props({ kind: "project", id: "portal" }), model({ blockedOnly: true, layout }))
        .map((row) => plan.tasks.find((task) => task.id === row.id))
        .every((task) => task !== undefined && task.blocks.length > 0)
    expect(blocked("list")).toBe(true)
    expect(blocked("board")).toBe(true)
  })

  it("the board keeps Done and Cancelled shut until opened", () => {
    const shut = rowsOf(props({ kind: "project", id: "portal" }), model({ layout: "board" }))
    const statusOf = (id: string) => plan.tasks.find((task) => task.id === id)?.status
    expect(shut.some((row) => statusOf(row.id) === "done")).toBe(false)
    const open = rowsOf(
      props({ kind: "project", id: "portal" }),
      model({ layout: "board", closedOpen: ["done"] }),
    )
    expect(open.some((row) => statusOf(row.id) === "done")).toBe(
      plan.tasks.some((task) => task.projectId === "portal" && task.status === "done"),
    )
  })
})

describe("the Tasks lens's keys", () => {
  const tasks = props({ kind: "plan", lens: "tasks" })

  it("walks each group's head, then its first five", () => {
    const rows = rowsOf(tasks, model())
    const heads = rows.filter((row) => row.kind === "group").map((row) => row.id)
    expect(heads[0]).toBe("area:exa")
    expect(heads.at(-1)).toBe("area:none")
    const exa = rows.filter((row) => row.kind === "task" && row.parent === "group:area:exa")
    expect(exa).toHaveLength(5)
  })

  it("a folded group keeps its head and hides its rows", () => {
    const rows = rowsOf(tasks, model({ folded: ["area:exa"] }))
    expect(rows.some((row) => row.kind === "task" && row.parent === "group:area:exa")).toBe(false)
    expect(rows.some((row) => row.key === "group:area:exa")).toBe(true)
  })

  it("on the board, three cards a column in an open lane", () => {
    const rows = rowsOf(tasks, model({ layout: "board" }))
    const exa = rows.filter((row) => row.kind === "task" && row.parent === "group:area:exa")
    expect(exa).toHaveLength(6)
  })
})

describe("Rhythms in the Tasks lens", () => {
  it("ride in the list's groups, never in its open count, and leave with the switch", () => {
    const on = tasksLensOf(plan, model())
    const off = tasksLensOf(plan, model({ showRhythms: false }))
    expect(on.groups.flatMap((group) => group.rhythms)).toHaveLength(4)
    expect(on.rhythms).toEqual([])
    expect(off.groups.flatMap((group) => group.rhythms)).toEqual([])
    expect(on.open).toBe(off.open)
  })

  it("stand in one row above the board's lanes, none in a lane", () => {
    const board = tasksLensOf(plan, model({ layout: "board" }))
    expect(board.rhythms).toHaveLength(4)
    expect(board.groups.every((group) => group.rhythms.length === 0)).toBe(true)
    const byStatus = tasksLensOf(plan, model({ layout: "board", groupBy: "status" }))
    expect(byStatus.groups.map((group) => group.key)).toEqual(["status:all"])
  })

  it("take no part in the keys' rows or picking", () => {
    const tasks = props({ kind: "plan", lens: "tasks" })
    const byStatus = rowsOf(tasks, model({ groupBy: "status" }))
    const rhythmIds = new Set(plan.rhythms!.map((one) => one.id))
    expect(byStatus.some((row) => row.kind === "task" && rhythmIds.has(row.id))).toBe(false)
    expect(taskOrder(tasks, model({ groupBy: "status" })).some((id) => rhythmIds.has(id))).toBe(
      false,
    )
  })
})

describe("Picking tasks walks the rows as drawn", () => {
  it("orders the page's tasks as its rows draw them", () => {
    const order = taskOrder(props({ kind: "plan", lens: "tasks" }), model())
    const rows = rowsOf(props({ kind: "plan", lens: "tasks" }), model())
    expect(order).toEqual(rows.filter((row) => row.kind === "task").map((row) => row.id))
    expect(order.length).toBeGreaterThan(3)
  })
})

describe("A new rhythm's area", () => {
  it("defaults to Personal when there is one", () => {
    const personal = plan.areas.find((one) => one.name === "Personal")
    expect(defaultRhythmArea(plan)).toBe(personal?.id)
  })
  it("else the first area, and nothing with none", () => {
    const areas = plan.areas.filter((one) => one.name !== "Personal")
    expect(defaultRhythmArea({ ...plan, areas })).toBe(areas[0]?.id)
    expect(defaultRhythmArea({ ...plan, areas: [] })).toBeNull()
  })
})
