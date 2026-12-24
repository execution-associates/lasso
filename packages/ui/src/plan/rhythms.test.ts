import { describe, expect, it } from "vitest"
import type { RhythmView } from "@throne/protocol"
import { fixtureNeedsMe, fixturePlan, fixtureReview } from "./fixtures.ts"
import { countsOf } from "./fixtures.ts"
import { tasksGroups, tasksShown, noFilter } from "./lens.ts"
import {
  cadenceWord,
  chipWords,
  glanceLayoutOf,
  glanceRhythmsOf,
  glanceStripOf,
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
  it("never show in the Tasks lens or the counts", () => {
    const names = new Set(plan.rhythms!.map((one) => one.name))
    const shown = tasksShown(plan, noFilter).tasks
    expect(shown.some((task) => names.has(task.title))).toBe(false)
    const groups = tasksGroups(plan, "area", shown)
    expect(groups.flatMap((group) => group.tasks).some((task) => names.has(task.title))).toBe(false)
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

describe("Plan's head: every rhythm at a glance", () => {
  const ids = (list: ReadonlyArray<RhythmView>) => list.map((one) => one.id)
  const change = (over: Record<string, Partial<RhythmView>>) =>
    plan.rhythms!.map((one) => ({ ...one, ...over[one.id] }))

  it("puts those due and open first, then the rest, the paused last, each in the order made", () => {
    // Today is a Wednesday: the newsletter is owed on Fridays.
    expect(ids(glanceRhythmsOf(plan.rhythms))).toEqual([
      "r-duolingo",
      "r-workout",
      "r-linkedin",
      "r-newsletter",
    ])
    const kept = withHit(rhythm("r-duolingo"), plan.today, true)
    const rhythms = change({
      "r-duolingo": kept,
      "r-workout": { paused: true },
      "r-linkedin": { archived: true },
    })
    expect(ids(glanceRhythmsOf(rhythms))).toEqual(["r-duolingo", "r-newsletter", "r-workout"])
    expect(glanceRhythmsOf(rhythms)[0]!.doneToday).toBe(true)
    expect(ids(glanceRhythmsOf(change({ "r-workout": { paused: true } })))).toEqual([
      "r-duolingo",
      "r-linkedin",
      "r-newsletter",
      "r-workout",
    ])
  })

  it("keeps yours and the bots' alike, and none when there are none", () => {
    expect(glanceRhythmsOf(plan.rhythms).some((one) => one.carriedBy === "clem")).toBe(true)
    expect(glanceRhythmsOf(undefined)).toEqual([])
  })

  it("fills its columns evenly, at most three rows, before N more", () => {
    expect(glanceLayoutOf(0, 3)).toEqual({ columns: 1, shown: 0, more: 0 })
    expect(glanceLayoutOf(1, 3)).toEqual({ columns: 1, shown: 1, more: 0 })
    expect(glanceLayoutOf(3, 3)).toEqual({ columns: 3, shown: 3, more: 0 })
    // Four in two columns of two, not three and one.
    expect(glanceLayoutOf(4, 3)).toEqual({ columns: 2, shown: 4, more: 0 })
    expect(glanceLayoutOf(4, 2)).toEqual({ columns: 2, shown: 4, more: 0 })
    expect(glanceLayoutOf(7, 3)).toEqual({ columns: 3, shown: 7, more: 0 })
    expect(glanceLayoutOf(9, 3)).toEqual({ columns: 3, shown: 9, more: 0 })
    expect(glanceLayoutOf(12, 3)).toEqual({ columns: 3, shown: 9, more: 3 })
    expect(glanceLayoutOf(7, 2)).toEqual({ columns: 2, shown: 6, more: 1 })
  })

  it("opens in place to show every one", () => {
    expect(glanceLayoutOf(12, 3, true)).toEqual({ columns: 3, shown: 12, more: 0 })
    expect(glanceLayoutOf(7, 2, true)).toEqual({ columns: 2, shown: 7, more: 0 })
  })

  it("draws the last 7 days, or this week's cells", () => {
    const [days] = glanceStripOf(rhythm("r-duolingo"), plan.today)
    expect(days!.cells.map((cell) => cell.glyph).join("")).toBe("●●●●●●◌")
    expect(days!.cells.at(-1)!.today).toBe(true)
    const weeks = glanceStripOf(rhythm("r-workout"), plan.today)
    expect(weeks).toHaveLength(1)
    expect(weeks[0]!.key).toBe(stripOf(rhythm("r-workout"), plan.today).at(-1)!.key)
    expect(weeks[0]!.cells).toHaveLength(3)
  })
})
