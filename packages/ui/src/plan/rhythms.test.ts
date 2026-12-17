import { describe, expect, it } from "vitest"
import type { RhythmView } from "@lasso/protocol"
import { fixtureNeedsMe, fixturePlan, fixtureReview } from "./fixtures.ts"
import { countsOf } from "./fixtures.ts"
import { noFilter, rhythmsGroupKey, rhythmsShown, tasksGroups, tasksShown } from "./lens.ts"
import {
  cadenceWord,
  chipWords,
  parseEvery,
  rhythmsTodayOf,
  statusOf,
  stripOf,
  withHit,
} from "./rhythms.ts"

const plan = fixturePlan()
const rhythm = (id: string): RhythmView => plan.rhythms!.find((one) => one.id === id)!
const glyphs = (one: RhythmView) =>
  stripOf(one, plan.today)
    .map((group) => group.cells.map((cell) => cell.glyph).join(""))
    .join(" ")

describe("the strip", () => {
  it("draws a daily rhythm's last 14 days, today open", () => {
    expect(glyphs(rhythm("r-duolingo"))).toBe("○●●●●●●●●●●●●◌")
    const [group] = stripOf(rhythm("r-duolingo"), plan.today)
    expect(group!.cells).toHaveLength(14)
    expect(group!.cells[0]!.label).toBe("Dec 3: missed")
    expect(group!.cells[12]!.label).toBe("Dec 15: kept")
    expect(group!.cells[13]!.label).toBe("Dec 16, today: open")
    expect(group!.cells[13]!.today).toBe(true)
    expect(group!.cells.filter((cell) => cell.today)).toHaveLength(1)
  })

  it("leaves days that do not count blank for a rhythm on days", () => {
    const cells = stripOf(rhythm("r-newsletter"), plan.today)[0]!.cells
    expect(cells.filter((cell) => cell.state === "hit").map((cell) => cell.day)).toEqual([
      "2026-12-04",
    ])
    expect(cells.filter((cell) => cell.state === "miss").map((cell) => cell.label)).toEqual([
      "Dec 11: missed",
    ])
    expect(cells.filter((cell) => cell.glyph === " ")).toHaveLength(12)
    // Wednesday is not a Friday: no cell of today's to click.
    expect(cells.some((cell) => cell.today)).toBe(false)
  })

  it("draws a weekly rhythm as 4 weeks, one cell per hit it wants, this week still to come", () => {
    expect(glyphs(rhythm("r-linkedin"))).toBe("▮▮▮ ▮▮▮ ▮▮▯ ▮··")
    expect(glyphs(rhythm("r-workout"))).toBe("▮▮▮ ▮▮▯ ▮▮▮ ▮▮·")
    const groups = stripOf(rhythm("r-linkedin"), plan.today)
    expect(groups.map((group) => group.label)).toEqual([
      "Week of Nov 23: 3 of 3",
      "Week of Nov 30: 3 of 3",
      "Week of Dec 7: 2 of 3",
      "Week of Dec 14, this week: 1 of 3",
    ])
  })

  it("draws a week past its wants as more hits, and a week before it began blank", () => {
    const one: RhythmView = {
      ...rhythm("r-workout"),
      weeks: [
        { week: "2026-11-23", hits: 0, wants: 0 },
        { week: "2026-11-30", hits: 4, wants: 3 },
        { week: "2026-12-07", hits: 0, wants: 3 },
        { week: "2026-12-14", hits: 0, wants: 3 },
      ],
    }
    expect(glyphs(one)).toBe("    ▮▮▮▮ ▯▯▯ ···")
  })
})

describe("rhythms today", () => {
  it("are his, due today and not yet kept", () => {
    expect(rhythmsTodayOf(plan.rhythms).map((one) => one.name)).toEqual(["Duolingo", "Workout"])
    expect(fixtureNeedsMe(plan).rhythmsToday?.map((one) => one.id)).toEqual([
      "r-duolingo",
      "r-workout",
    ])
  })

  it("drop one once it is kept, and bring it back when the hit is taken back", () => {
    const kept = plan.rhythms!.map((one) =>
      one.id === "r-duolingo" ? withHit(one, plan.today, true) : one,
    )
    expect(rhythmsTodayOf(kept).map((one) => one.name)).toEqual(["Workout"])
    const back = kept.map((one) =>
      one.id === "r-duolingo" ? withHit(one, plan.today, false) : one,
    )
    expect(rhythmsTodayOf(back).map((one) => one.name)).toEqual(["Duolingo", "Workout"])
  })

  it("leave out a paused or archived one, a bot's, and one not due today", () => {
    const rhythms = plan.rhythms!.map((one) =>
      one.id === "r-workout" ? { ...one, paused: true } : one,
    )
    expect(rhythmsTodayOf(rhythms).map((one) => one.name)).toEqual(["Duolingo"])
    expect(
      rhythmsTodayOf([{ ...rhythm("r-duolingo"), archived: true }, rhythm("r-newsletter")]),
    ).toEqual([])
    expect(rhythmsTodayOf(undefined)).toEqual([])
  })

  it("say the streak, or the week for n/week", () => {
    expect(chipWords(rhythm("r-duolingo"))).toBe("12-day streak")
    expect(chipWords(rhythm("r-workout"))).toBe("2 of 3")
  })
})

describe("a hit", () => {
  it("keeps today's cell, and the streak and the week grow by one", () => {
    const after = withHit(rhythm("r-duolingo"), plan.today, true)
    expect(after.doneToday).toBe(true)
    expect(after.streak).toBe(13)
    expect(after.week.hits).toBe(rhythm("r-duolingo").week.hits + 1)
    expect(glyphs(after)).toBe("○●●●●●●●●●●●●●")
    expect(withHit(after, plan.today, false)).toMatchObject({
      doneToday: false,
      dueToday: true,
      streak: 12,
    })
  })

  it("fills this week's next cell for n/week", () => {
    expect(glyphs(withHit(rhythm("r-workout"), plan.today, true))).toBe("▮▮▮ ▮▮▯ ▮▮▮ ▮▮▮")
  })
})

describe("words", () => {
  it("say a row's status: the streak, the week, the reason with a mark, or paused", () => {
    expect(statusOf(rhythm("r-duolingo"))).toEqual({ text: "12-day streak", troubled: false })
    expect(statusOf(rhythm("r-workout"))).toEqual({ text: "this week 2 of 3", troubled: false })
    expect(statusOf(rhythm("r-linkedin"))).toEqual({
      text: "1 of 3 this week, 2 days left",
      troubled: true,
    })
    expect(statusOf({ ...rhythm("r-linkedin"), paused: true })).toEqual({
      text: "paused",
      troubled: false,
    })
  })

  it("read how often it was said", () => {
    expect(parseEvery("daily")).toEqual({ kind: "daily" })
    expect(parseEvery("3/week")).toEqual({ kind: "weekly", times: 3 })
    expect(parseEvery("3 times a week")).toEqual({ kind: "weekly", times: 3 })
    expect(parseEvery("every fri")).toEqual({ kind: "days", days: [4] })
    expect(parseEvery("Mon Wed Fri")).toEqual({ kind: "days", days: [0, 2, 4] })
    expect(parseEvery("tuesdays and thursdays")).toEqual({ kind: "days", days: [1, 3] })
    expect(parseEvery("now and then")).toBeNull()
    expect(cadenceWord({ kind: "days", days: [4] })).toBe("every Fri")
    expect(cadenceWord({ kind: "days", days: [4, 0, 2] })).toBe("Mon Wed Fri")
    expect(cadenceWord({ kind: "weekly", times: 3 })).toBe("3/week")
  })
})

describe("rhythms are not tasks", () => {
  it("never show among the Tasks lens's tasks or in the counts", () => {
    const names = new Set(plan.rhythms!.map((one) => one.name))
    const shown = tasksShown(plan, noFilter)
    expect(shown.tasks.some((task) => names.has(task.title))).toBe(false)
    const groups = tasksGroups(plan, "area", shown.tasks, rhythmsShown(plan, noFilter))
    expect(groups.flatMap((group) => group.tasks).some((task) => names.has(task.title))).toBe(false)
    expect(tasksShown(plan, { ...noFilter, rhythms: false }).open).toBe(shown.open)
    expect(plan.totals).toEqual(countsOf(plan.tasks))
  })

  it("show in the review, misses first", () => {
    expect(fixtureReview(plan).rhythms?.map((one) => one.name)).toEqual([
      "LinkedIn post",
      "Newsletter",
      "Duolingo",
      "Workout",
    ])
  })
})

describe("the forms the server takes", () => {
  it("reads weekly, 3x a week, a list of days with and, and plural weekdays", async () => {
    const { parseEvery } = await import("./rhythms.ts")
    expect(parseEvery("weekly")).toEqual({ kind: "weekly", times: 1 })
    expect(parseEvery("3x a week")).toEqual({ kind: "weekly", times: 3 })
    expect(parseEvery("Mon, Wed and Fri")).toEqual({ kind: "days", days: [0, 2, 4] })
    expect(parseEvery("fridays")).toEqual({ kind: "days", days: [4] })
  })
})

describe("rhythms in the Tasks lens", () => {
  const ids = (list: ReadonlyArray<RhythmView>) => list.map((one) => one.id)
  const shown = tasksShown(plan, noFilter).tasks

  it("sit at the top of their area's group, or their bot's", () => {
    const byArea = tasksGroups(plan, "area", shown, rhythmsShown(plan, noFilter))
    const area = (id: string) => byArea.find((group) => group.key === `area:${id}`)!
    expect(ids(area("personal").rhythms)).toEqual(["r-duolingo", "r-workout"])
    expect(ids(area("ocai").rhythms).toSorted()).toEqual(["r-linkedin", "r-newsletter"])
    expect(byArea.some((group) => group.key === rhythmsGroupKey)).toBe(false)
    const byBot = tasksGroups(plan, "bot", shown, rhythmsShown(plan, noFilter))
    expect(ids(byBot.find((group) => group.key === "bot:you")!.rhythms).toSorted()).toEqual([
      "r-duolingo",
      "r-workout",
    ])
    expect(ids(byBot.find((group) => group.key === "bot:clem")!.rhythms).toSorted()).toEqual([
      "r-linkedin",
      "r-newsletter",
    ])
  })

  it("gather in one Rhythms group, first, by project, status or due", () => {
    for (const by of ["project", "status", "due"] as const) {
      const groups = tasksGroups(plan, by, shown, rhythmsShown(plan, noFilter))
      expect(groups[0]!.key).toBe(rhythmsGroupKey)
      expect(groups[0]!.tasks).toEqual([])
      expect(groups[0]!.rhythms).toHaveLength(4)
      expect(groups.slice(1).every((group) => group.rhythms.length === 0)).toBe(true)
    }
  })

  it("keep a group that holds only rhythms", () => {
    const groups = tasksGroups(plan, "area", [], rhythmsShown(plan, noFilter))
    expect(groups.map((group) => group.key)).toEqual(
      expect.arrayContaining(["area:personal", "area:ocai"]),
    )
    expect(groups.every((group) => group.tasks.length === 0)).toBe(true)
  })

  it("follow the Area, Bot, Me, Blocked and Due this week filters, and the switch", () => {
    expect(ids(rhythmsShown(plan, { ...noFilter, area: "ocai" })).toSorted()).toEqual([
      "r-linkedin",
      "r-newsletter",
    ])
    expect(rhythmsShown(plan, { ...noFilter, area: "none" })).toEqual([])
    expect(ids(rhythmsShown(plan, { ...noFilter, bot: "clem" })).toSorted()).toEqual([
      "r-linkedin",
      "r-newsletter",
    ])
    expect(ids(rhythmsShown(plan, { ...noFilter, mine: true })).toSorted()).toEqual([
      "r-duolingo",
      "r-workout",
    ])
    expect(rhythmsShown(plan, { ...noFilter, blocked: true })).toEqual([])
    // The newsletter is due Fridays; today is a Wednesday.
    expect(ids(rhythmsShown(plan, { ...noFilter, dueWeek: true })).toSorted()).toEqual([
      "r-duolingo",
      "r-linkedin",
      "r-workout",
    ])
    const kept = withHit(rhythm("r-duolingo"), plan.today, true)
    const after = {
      ...plan,
      rhythms: plan.rhythms!.map((one) => (one.id === kept.id ? kept : one)),
    }
    expect(ids(rhythmsShown(after, { ...noFilter, dueWeek: true }))).toContain("r-duolingo")
    expect(rhythmsShown(plan, { ...noFilter, rhythms: false })).toEqual([])
  })

  it("leave out the archived, and keep the paused", () => {
    const changed = {
      ...plan,
      rhythms: plan.rhythms!.map((one) =>
        one.id === "r-workout"
          ? { ...one, archived: true }
          : one.id === "r-duolingo"
            ? { ...one, paused: true }
            : one,
      ),
    }
    const got = ids(rhythmsShown(changed, noFilter))
    expect(got).not.toContain("r-workout")
    expect(got).toContain("r-duolingo")
    expect(ids(rhythmsShown(changed, { ...noFilter, dueWeek: true }))).not.toContain("r-duolingo")
  })

  it("draw a short strip: the last 7 days, or the last 2 weeks", () => {
    const [days] = stripOf(rhythm("r-duolingo"), plan.today, true)
    expect(days!.cells.map((cell) => cell.glyph).join("")).toBe("●●●●●●◌")
    expect(stripOf(rhythm("r-workout"), plan.today, true).map((one) => one.key)).toEqual(
      stripOf(rhythm("r-workout"), plan.today)
        .slice(-2)
        .map((one) => one.key),
    )
  })
})
