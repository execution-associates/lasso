import { describe, expect, it } from "vitest"
import { afterOf, botOf, dayOf, parseCapture, placeOf } from "./capture.ts"
import { dayLabel, daysBetween } from "./days.ts"
import { fixtureNow, fixturePlan } from "./fixtures.ts"
import {
  areaOfRepo,
  areasWorstFirst,
  blockedLens,
  boardColumns,
  byMilestone,
  countsLine,
  isOpen,
  milestoneState,
  noAreaOf,
  noFilter,
  onlyYouOf,
  planCount,
  tasksGroups,
  tasksShown,
  sparkline,
  standing,
  standsOf,
  stepStatus,
  toRouteWhy,
  troubleOf,
  upcoming,
} from "./lens.ts"

const plan = fixturePlan()
const task = (id: string) => plan.tasks.find((one) => one.id === id)!

describe("days", () => {
  it("says a due day in the fewest words", () => {
    expect(dayLabel("2026-12-16", "2026-12-16")).toBe("today")
    expect(dayLabel("2026-12-17", "2026-12-16")).toBe("tomorrow")
    expect(dayLabel("2026-12-18", "2026-12-16")).toBe("Fri")
    expect(dayLabel("2026-12-04", "2026-12-16")).toBe("Dec 4")
    expect(dayLabel("2027-01-08", "2026-12-16")).toBe("Jan 8")
    expect(daysBetween("2026-12-16", "2027-01-08")).toBe(23)
  })
})

describe("Plan's lenses", () => {
  it("lists the areas worst first, and counts those at risk or off track", () => {
    expect(areasWorstFirst(plan).map((area) => area.name)).toEqual([
      "EXA",
      "Ticket 500",
      "Personal",
      "norm.game",
      "OCAI",
      "throne",
      "52 Labs",
    ])
    // Personal counts: an overdue errand puts it at risk like anything else.
    expect(planCount(plan)).toBe(3)
    expect(planCount(null)).toBe(0)
  })

  it("shows an area's projects only where there is trouble", () => {
    const exa = troubleOf(plan, "exa")
    expect(exa.shown.map((project) => project.name)).toEqual([
      "Q4 close",
      "Data migration",
      "Client portal",
    ])
    expect(exa.rest).toBe(1)
    expect(troubleOf(plan, "ocai").shown).toEqual([])
  })

  it("puts open tasks by date: overdue, today, this week, later", () => {
    const { groups, undated } = upcoming(plan)
    expect(groups.map((one) => one.group)).toEqual(["overdue", "today", "week", "later"])
    expect(groups[0]!.tasks.map((one) => one.title).toSorted()).toEqual([
      "Invoice Acme for November",
      "Renew the car registration",
      "Seed list QA",
    ])
    expect(groups[1]!.tasks.map((one) => one.title)).toContain("Sign the Acme SOW")
    expect(groups[2]!.tasks.every((one) => one.due! > plan.today && one.due! <= "2026-12-22")).toBe(
      true,
    )
    expect(undated).toBeGreaterThan(0)
  })

  it("cuts what is blocked three ways, oldest first, with what is to route", () => {
    const lens = blockedLens(plan)
    expect(lens.onYou.map((one) => one.task.title)).toEqual([
      "Report layouts",
      "Send the launch email",
      "Fix inbox swipe",
    ])
    expect(lens.outside[0]!.task.title).toBe("Renew E&O insurance")
    expect(lens.byTask.map((one) => one.block.title)).toContain("Reconcile November hours")
    // An area he leads is never to route, and a task with no area is to file, not to route.
    expect(lens.toRoute.map((one) => one.title)).toHaveLength(3)
    expect(toRouteWhy(plan, lens.toRoute)).toBe("3 in norm.game, which no bot covers")
    expect(noAreaOf(plan).map((one) => one.title)).toEqual([
      "Look into the Costco business card",
      "Ask the CPA about an S corp for 52 Labs",
      "Find a notary near the office",
    ])
  })

  it("says how a task stands: why it is blocked, else who is on it, else nothing", () => {
    expect(standsOf(task("t-layouts"), fixtureNow)).toEqual({
      kind: "you",
      by: "eba",
      text: "eba asks you",
    })
    expect(standsOf(task("t-sample"), fixtureNow)).toEqual({ kind: "outside", text: "→ Acme · 3d" })
    expect(standsOf(task("t-charts"), fixtureNow)).toMatchObject({
      kind: "task",
      text: "after Sample data for the charts",
    })
    expect(standsOf(task("t-csv"), fixtureNow)).toEqual({ kind: "agent", agent: "t12" })
    expect(standsOf(task("t-usage"), fixtureNow)).toMatchObject({ kind: "working", bot: "eba" })
    expect(standsOf(task("t-filters"), fixtureNow)).toEqual({ kind: "none" })
  })

  it("groups a project by milestone, counting what is done", () => {
    const sections = byMilestone(plan, "portal")
    expect(sections.map((one) => one.milestone?.name)).toEqual([
      "Auth and accounts",
      "Billing",
      "Reports",
      "Launch",
    ])
    const reports = sections[2]!
    expect(reports.tasks[0]!.status).toBe("in_progress")
    expect(milestoneState(sections[0]!, plan.today)).toBe("done")
    expect(milestoneState(reports, plan.today)).toBe("10 left, 7 days")
  })

  it("makes the board's columns, and steps a status along them", () => {
    const columns = boardColumns(plan.tasks.filter((one) => one.projectId === "portal"))
    expect(columns.in_progress.map((one) => one.title)).toContain("Report layouts")
    expect(columns.done[0]!.title).toBe("Report schema")
    expect(stepStatus("todo", 1)).toBe("in_progress")
    expect(stepStatus("todo", -1)).toBe("todo")
    expect(stepStatus("cancelled", 1)).toBe("cancelled")
  })

  it("adds up where a project stands", () => {
    const portal = standing(plan.tasks.filter((one) => one.projectId === "portal"))
    expect(portal.onYou).toBe(1)
    expect(portal.outside).toEqual([{ who: "Acme", n: 1, since: expect.any(Number) }])
    expect(portal.byTask).toBe(2)
  })

  it("maps repositories to their areas, a project's included", () => {
    const map = areaOfRepo(plan)
    expect(map.get("portal")?.name).toBe("EXA")
    expect(map.get("marketing-site")?.name).toBe("EXA")
    expect(map.get("throne")?.name).toBe("throne")
    expect(map.get("nothing")).toBeUndefined()
  })

  it("draws counts and weeks in a line", () => {
    expect(sparkline([0, 0, 0])).toBe("▁▁▁")
    expect(sparkline([1, 2, 4, 8])).toBe("▂▃▅█")
    expect(countsLine({ ...plan.totals, todo: 38, inProgress: 16, blocked: 12, toRoute: 4 })).toBe(
      "54 open · 16 in progress · 12 blocked · 4 to route",
    )
    expect(countsLine({ ...plan.totals, todo: 5, inProgress: 0, blocked: 0, toRoute: 3 }, 2)).toBe(
      "5 open · 3 to route · 2 to file",
    )
  })
})

describe("the capture line", () => {
  it("reads the markers as the server does", () => {
    expect(parseCapture("Reconcile November hours #exa q4 fri !", "2026-12-16")).toEqual({
      title: "Reconcile November hours",
      where: "exa q4",
      after: undefined,
      owner: null,
      me: false,
      starred: true,
      due: "2026-12-18",
    })
    expect(
      parseCapture("Invoice Acme for November #exa q4 dec 4 after reconcile", "2026-12-16"),
    ).toMatchObject({ title: "Invoice Acme for November", due: "2027-12-04", after: "reconcile" })
    expect(parseCapture("Sign the Acme SOW #exa today @me", "2026-12-16")).toMatchObject({
      where: "exa",
      me: true,
      due: "2026-12-16",
    })
    expect(parseCapture("Book a venue @clem", "2026-12-16").owner).toBe("clem")
    expect(dayOf("tomorrow", "2026-12-16")).toBe("2026-12-17")
    expect(dayOf("wed", "2026-12-16")).toBe("2026-12-23")
    expect(dayOf("smarch 40", "2026-12-16")).toBeNull()
  })

  it("finds the place, the bot and the task it comes after", () => {
    const q4 = placeOf(plan, "exa q4", { areaId: null, projectId: null })
    expect(q4.project?.name).toBe("Q4 close")
    expect(q4.area?.name).toBe("EXA")
    expect(placeOf(plan, "T500", { areaId: null, projectId: null }).area?.name).toBe("Ticket 500")
    expect(placeOf(plan, "zzz", { areaId: null, projectId: null }).unknown).toBe(true)
    // With no #where, the page it was typed on.
    const here = placeOf(plan, undefined, { areaId: null, projectId: "portal" })
    expect(here.project?.name).toBe("Client portal")
    expect(here.area?.name).toBe("EXA")
    expect(botOf(parseCapture("x", plan.today), here)).toEqual({ bot: "eba", how: "area" })
    expect(botOf(parseCapture("x @jessica", plan.today), here)).toEqual({
      bot: "jessica",
      how: "named",
    })
    const norm = placeOf(plan, "norm.game", { areaId: null, projectId: null })
    expect(botOf(parseCapture("x", plan.today), norm).bot).toBeNull()
    expect(afterOf(plan, "reconcile")?.title).toBe("Reconcile November hours")
    expect(afterOf(plan, "report")).toBeNull()
  })
})

describe("Plan v6: his own areas, private areas, the Tasks lens", () => {
  it("gives Only you what is his, life and work, due or overdue or starred this week, by day", () => {
    const mine = onlyYouOf(plan)
    expect(mine.every((one) => one.yours)).toBe(true)
    expect(mine.map((one) => one.title).slice(0, 4)).toEqual([
      "Renew the car registration",
      "Call Kaiser about the sponsor agreement",
      "Sign the Acme SOW",
      "Pick up dry cleaning",
    ])
    const areas = new Set(mine.map((one) => one.areaId))
    expect(areas.has("personal") && areas.has("exa")).toBe(true)
    // Not due and not starred: not on the plate yet.
    expect(mine.map((one) => one.id)).not.toContain("t-dentist")
  })

  it("says a hidden blocker only waits, and links nowhere", () => {
    const hidden = {
      ...task("t-send-sow"),
      blocks: [
        {
          kind: "task" as const,
          taskId: "",
          title: "a private task",
          status: "todo" as const,
          private: true,
        },
      ],
    }
    expect(standsOf(hidden, fixtureNow)).toEqual({ kind: "hidden", text: "after a private task" })
    expect(standsOf(task("t-send-sow"), fixtureNow)).toMatchObject({
      kind: "task",
      text: "after Get the Acme SOW notarized",
    })
  })

  it("groups every task by area in Plan's order, with No area last", () => {
    const shown = tasksShown(plan, noFilter)
    const groups = tasksGroups(plan, "area", shown.tasks)
    expect(groups.map((one) => one.label)).toEqual([
      ...areasWorstFirst(plan).map((one) => one.name),
      "No area",
    ])
    expect(groups.find((one) => one.label === "Personal")?.lead).toBe("you")
    expect(groups.find((one) => one.label === "norm.game")?.lead).toBe("to route")
    expect(groups.at(-1)?.note).toBe("to file")
    // Soonest due first inside a group.
    const exa = groups[0]!.tasks.filter((one) => one.due !== null).map((one) => one.due!)
    expect(exa).toEqual(exa.toSorted())
  })

  it("hides the stale and the closed until asked, and counts them", () => {
    const shut = tasksShown(plan, noFilter)
    expect(shut.tasks.some((one) => one.stale)).toBe(false)
    expect(shut.tasks.some((one) => one.status === "done")).toBe(false)
    expect(shut.stale).toBeGreaterThan(0)
    expect(shut.closed).toBeGreaterThan(0)
    const all = tasksShown(plan, { ...noFilter, stale: true, closed: true })
    expect(all.tasks.length).toBe(plan.tasks.length)
  })

  it("filters by area, bot, Me, blocked and due this week", () => {
    const only = (filter: Partial<typeof noFilter>) =>
      tasksShown(plan, { ...noFilter, ...filter }).tasks
    expect(only({ area: "none" }).every((one) => one.areaId === null)).toBe(true)
    expect(only({ bot: "eba" }).every((one) => one.carriedBy === "eba")).toBe(true)
    expect(only({ bot: "route" }).every((one) => one.areaId === "norm")).toBe(true)
    expect(only({ mine: true }).every((one) => one.yours)).toBe(true)
    expect(only({ blocked: true }).every((one) => one.blocks.length > 0)).toBe(true)
    expect(
      only({ dueWeek: true }).every((one) => one.due !== null && one.due <= "2026-12-22"),
    ).toBe(true)
  })

  it("draws tasks in an archived area under Archived areas, before No area", () => {
    const gone = plan.areas.find((one) => one.id === "norm")!
    const archived = {
      ...plan,
      areas: plan.areas.map((one) => (one === gone ? { ...one, archived: true } : one)),
    }
    const inGone = archived.tasks.filter((one) => one.areaId === "norm")
    expect(inGone.length).toBeGreaterThan(0)
    const shown = tasksShown(archived, noFilter)
    const groups = tasksGroups(archived, "area", shown.tasks)
    expect(groups.map((one) => one.label).slice(-2)).toEqual(["Archived areas", "No area"])
    expect(groups.some((one) => one.label === gone.name)).toBe(false)
    // Every open task the foot counts is in some group.
    expect(groups.flatMap((one) => one.tasks).filter(isOpen).length).toBe(shown.open)
    const shelf = groups.find((one) => one.key === "area:archived")!
    expect(shelf.tasks.every((one) => one.areaId === "norm")).toBe(true)
    expect(shelf.drop).toBeNull()
    // The Area menu's "archived" keeps exactly those.
    expect(tasksShown(archived, { ...noFilter, area: "archived" }).tasks).toEqual(
      shown.tasks.filter((one) => one.areaId === "norm"),
    )
    // By project, they sit under Archived areas, not No project.
    const byProject = tasksGroups(archived, "project", shown.tasks)
    expect(byProject.find((one) => one.key === "project:archived")?.tasks).toEqual(shelf.tasks)
    const noProject = byProject.find((one) => one.label === "No project")
    expect(noProject?.tasks.some((one) => one.areaId === "norm") ?? false).toBe(false)
    expect(byProject.flatMap((one) => one.tasks).length).toBe(shown.tasks.length)
  })

  it("groups by status, bot and due, each group with what a drop on it sets", () => {
    const shown = tasksShown(plan, noFilter).tasks
    expect(tasksGroups(plan, "status", shown).map((one) => one.drop)).toEqual([
      { status: "todo" },
      { status: "in_progress" },
    ])
    const bots = tasksGroups(plan, "bot", shown).map((one) => one.label)
    expect(bots.slice(-3)).toEqual(["You", "To route", "No area"])
    expect(tasksGroups(plan, "due", shown).map((one) => one.label)).toEqual([
      "Overdue",
      "Today",
      "This week",
      "Later",
      "No date",
    ])
  })
})
