import type { ProjectView } from "@lasso/protocol"
import { describe, expect, it } from "vitest"
import { repoFor } from "./CaptureBox.ts"
import { fixturePlan, fixtureReview } from "./fixtures.ts"
import { againstTarget, clientsLens, ifGrowsWords, paceLine, trendWord } from "./lens.ts"
import { burnupColumns } from "./PacePanel.ts"
import { reviewRows } from "./ReviewView.ts"

const plan = fixturePlan()
const project = (id: string) => plan.projects.find((one) => one.id === id)!
const withPace = (base: ProjectView, pace: Partial<ProjectView["pace"]>, target = base.target) => ({
  ...base,
  target,
  pace: { ...base.pace, ...pace },
})

describe("pace", () => {
  const base = project(plan.projects[0]!.id)
  it("reads as done of scope, rate, date and growth", () => {
    const one = withPace(base, {
      done: 24,
      scope: 38,
      perWeek: 3.5,
      projected: true,
      onPaceFor: "2027-01-13",
      growthPerWeek: 2,
    })
    expect(paceLine(one)).toBe("24 of 38 · 3.5/wk · on pace for Jan 13 · scope +2/wk")
  })
  it("says too early to project when it cannot", () => {
    const one = withPace(base, { done: 2, scope: 9, projected: false, onPaceFor: null })
    expect(paceLine(one)).toBe("2 of 9 · too early to project")
    expect(againstTarget(one)).toBeNull()
  })
  it("measures the projection against the target", () => {
    const late = withPace(base, { projected: true, onPaceFor: "2027-01-13" }, "2027-01-08")
    expect(againstTarget(late)).toBe("5d after target")
    const early = withPace(base, { projected: true, onPaceFor: "2027-01-06" }, "2027-01-08")
    expect(againstTarget(early)).toBe("2d early")
  })
  it("says when growing scope never converges", () => {
    expect(ifGrowsWords(withPace(base, { projected: true, ifGrows: "2027-02-01" }))).toBe("Feb 1")
    expect(ifGrowsWords(withPace(base, { projected: true, ifGrows: "never" }))).toBe(
      "not converging",
    )
  })
  it("calls a trend from the last four weeks against the four before", () => {
    expect(trendWord([1, 1, 1, 1, 4, 4, 4, 4], "rising", "falling")).toBe("rising")
    expect(trendWord([4, 4, 4, 4, 1, 1, 1, 1], "rising", "falling")).toBe("falling")
    expect(trendWord([2, 2, 2, 2, 2, 2, 2, 2], "rising", "falling")).toBe("steady")
    expect(trendWord([0, 0, 0, 0, 0, 0, 0, 0], "rising", "falling")).toBe("none")
  })
  it("draws the weeks ahead at this pace up to the scope", () => {
    const one = withPace(base, {
      done: 10,
      scope: 16,
      perWeek: 3,
      projected: true,
      burnup: [
        { week: "2026-11-30", scope: 14, done: 4 },
        { week: "2026-12-07", scope: 16, done: 10 },
      ],
    })
    const { columns, top } = burnupColumns(one, "2026-12-16")
    expect(columns.filter((col) => col.ahead).map((col) => col.done)).toEqual([13, 16])
    expect(top).toBe(16)
  })
})

describe("clients", () => {
  it("groups projects by client, and leaves work with no client to Areas", () => {
    const { clients: _given, ...ungrouped } = plan
    const { clients, without } = clientsLens(ungrouped)
    const named = plan.projects.filter((one) => one.client !== null && one.state !== "cancelled")
    expect(clients.flatMap((group) => group.projects).length).toBe(
      named.filter((one) => plan.areas.some((area) => area.id === one.areaId && !area.archived))
        .length,
    )
    expect(clients.map((group) => group.client)).toEqual(
      [...clients.map((group) => group.client)].toSorted((a, b) => a.localeCompare(b)),
    )
    expect(without.every((one) => one.client === null)).toBe(true)
  })
})

describe("review", () => {
  const review = fixtureReview(plan)
  it("moves through every list that can be acted on, in order", () => {
    const rows = reviewRows(review, [])
    const sections = [...new Set(rows.map((row) => row.section))]
    expect(sections).toEqual(
      ["slipped", "stalled", "toRoute", "prune", "updates", "nextWeek"].filter((one) =>
        rows.some((row) => row.section === one),
      ),
    )
  })
  it("drops a row once it is acted on", () => {
    const rows = reviewRows(review, [])
    const first = rows[0]!
    expect(reviewRows(review, [first.key]).some((row) => row.key === first.key)).toBe(false)
  })
})

describe("⌘↵", () => {
  it("starts the agent in the first repo of the place lasso knows", () => {
    const area = plan.areas.find((one) => one.repos.length > 0)!
    const projects = [{ name: area.repos[0]!, path: `/src/${area.repos[0]}` }]
    expect(repoFor(plan, "Fix it", { areaId: area.id, projectId: null }, projects)?.path).toBe(
      `/src/${area.repos[0]}`,
    )
    expect(repoFor(plan, "Fix it", { areaId: area.id, projectId: null }, [])).toBeNull()
  })
})
