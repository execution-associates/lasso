import { describe, expect, it } from "vitest"
import type { RhythmView } from "@throne/protocol"
import { fixturePlan } from "./fixtures.ts"
import { addDays } from "./days.ts"
import {
  loggableToday,
  messageAboutRhythm,
  pastCellLabel,
  pastCellOf,
  pastDaysOf,
  pastGridOf,
  pastHitWords,
  rhythmMenuChoice,
  rhythmMenuItems,
} from "./rhythmActions.ts"
import { withHitOn } from "./rhythms.ts"

const plan = fixturePlan()
const today = plan.today
const longAgo = addDays(today, -365)
const rhythm = (id: string): RhythmView => plan.rhythms!.find((one) => one.id === id)!
const ids = (input: Parameters<typeof rhythmMenuItems>[0]) =>
  rhythmMenuItems(input).map((one) => one.id)
const clem = { kind: "bot" as const, address: "t9", label: "clem" }

describe("a rhythm's menu", () => {
  it("offers the messages, today's hit, a past day, edit, pause, its link and archive", () => {
    expect(
      ids({
        rhythm: rhythm("r-newsletter"),
        page: "root",
        carrier: clem,
        today,
        began: longAgo,
      }),
    ).toEqual(["message:carrier", "message:duet", "page:days", "edit", "pause", "copy", "archive"])
    const duolingo = rhythmMenuItems({
      rhythm: rhythm("r-duolingo"),
      page: "root",
      carrier: null,
      today,
      began: longAgo,
    })
    expect(duolingo.map((one) => one.label)).toEqual([
      "Message Duet…",
      "Log today",
      "Log a past day…",
      "Edit…",
      "Pause",
      "Copy link",
      "Archive",
    ])
    expect(duolingo.find((one) => one.id === "archive")?.danger).toBe(true)
  })

  it("takes back today once it is kept, and resumes a paused one", () => {
    const kept = withHitOn(rhythm("r-duolingo"), today, today, true)
    expect(ids({ rhythm: kept, page: "root", carrier: null, today, began: longAgo })).toContain(
      "unlog",
    )
    const paused = { ...rhythm("r-duolingo"), paused: true, dueToday: false }
    const items = ids({ rhythm: paused, page: "root", carrier: null, today, began: longAgo })
    expect(items).toContain("resume")
    expect(items).not.toContain("log")
    expect(loggableToday(paused)).toBe(false)
  })

  it("has no items on its past-day page: that page is its calendar", () => {
    expect(
      rhythmMenuItems({
        rhythm: rhythm("r-newsletter"),
        page: "days",
        carrier: null,
        today,
        began: longAgo,
      }),
    ).toEqual([])
  })

  it("reads each choice", () => {
    expect(rhythmMenuChoice("log")).toEqual({ kind: "hit", day: null, on: true })
    expect(rhythmMenuChoice("unlog")).toEqual({ kind: "hit", day: null, on: false })
    expect(rhythmMenuChoice("day:2026-12-11")).toEqual({ kind: "hit", day: "2026-12-11", on: null })
    expect(rhythmMenuChoice("day:soon")).toBeNull()
    expect(rhythmMenuChoice("page:days")).toEqual({ kind: "page", page: "days" })
    expect(rhythmMenuChoice("pause")).toEqual({ kind: "change", change: { paused: true } })
    expect(rhythmMenuChoice("resume")).toEqual({ kind: "change", change: { paused: false } })
    expect(rhythmMenuChoice("archive")).toEqual({ kind: "change", change: { archived: true } })
    expect(rhythmMenuChoice("message:duet")).toEqual({ kind: "message", to: "duet" })
    expect(rhythmMenuChoice("edit")).toEqual({ kind: "edit" })
    expect(rhythmMenuChoice("copy")).toEqual({ kind: "copy" })
    expect(rhythmMenuChoice("nope")).toBeNull()
  })

  it("starts a message with what the rhythm is and its link", () => {
    expect(messageAboutRhythm(rhythm("r-duolingo"), "https://l/plan/area/personal")).toBe(
      'About the rhythm "Duolingo" (daily), id r-duolingo: https://l/plan/area/personal\n\n',
    )
  })
})

describe("a past day on the strip", () => {
  it("toggles a day it counts, kept or missed, with words that say so", () => {
    const duolingo = rhythm("r-duolingo")
    const missed = pastCellOf(duolingo, "2026-12-03", today, longAgo)
    expect(missed).toEqual({ day: "2026-12-03", kept: false })
    expect(pastCellLabel(missed!)).toBe("Dec 3: not kept. Mark kept")
    const kept = pastCellOf(duolingo, "2026-12-12", today, longAgo)
    expect(pastCellLabel(kept!)).toBe("Dec 12: kept. Mark not kept")
  })

  it("never toggles today, a future day, a day it does not count, or one before it began", () => {
    const newsletter = rhythm("r-newsletter")
    expect(pastCellOf(newsletter, today, today, longAgo)).toBeNull()
    expect(pastCellOf(newsletter, addDays(today, 1), today, longAgo)).toBeNull()
    expect(pastCellOf(newsletter, "2026-12-10", today, longAgo)).toBeNull()
    expect(pastCellOf(newsletter, null, today, longAgo)).toBeNull()
    // Before it began the server draws the days off.
    const young = {
      ...newsletter,
      days: newsletter.days.map((one) =>
        one.day < "2026-12-10" ? { ...one, state: "off" as const } : one,
      ),
    }
    expect(pastCellOf(young, "2026-12-04", today, "2026-12-10")).toBeNull()
    expect(pastCellOf(young, "2026-12-11", today, "2026-12-10")).toEqual({
      day: "2026-12-11",
      kept: false,
    })
  })

  it("offers a weekly rhythm's days since it began, unless it is paused", () => {
    const workout = rhythm("r-workout")
    const began = addDays(today, -3)
    expect(pastDaysOf(workout, today, began).map((one) => one.day)).toEqual([
      addDays(today, -1),
      addDays(today, -2),
      addDays(today, -3),
    ])
    expect(pastDaysOf({ ...workout, paused: true }, today, began)).toEqual([])
  })

  it("draws the mark at once: the cell, and the week's count", () => {
    const duolingo = rhythm("r-duolingo")
    const marked = withHitOn(duolingo, "2026-12-03", today, true)
    expect(marked.days.find((one) => one.day === "2026-12-03")?.state).toBe("hit")
    const back = withHitOn(duolingo, "2026-12-15", today, false)
    expect(back.days.find((one) => one.day === "2026-12-15")?.state).toBe("miss")
    // Dec 15 is this week's Tuesday: the week counts one less.
    expect(back.week.hits).toBe(duolingo.week.hits - 1)
    // Marking a day as it already stands changes nothing.
    expect(withHitOn(duolingo, "2026-12-15", today, true)).toBe(duolingo)
    expect(pastHitWords(duolingo, "2026-12-03", true)).toBe("Duolingo: Dec 3 kept.")
  })
})

describe("the past-day calendar", () => {
  const cells = (grid: ReturnType<typeof pastGridOf>) => grid.rows.flat()
  const at = (grid: ReturnType<typeof pastGridOf>, day: string) =>
    cells(grid).find((one) => one.key === day)!

  it("is last week and this one, Monday to Sunday, numbered by day", () => {
    const grid = pastGridOf(rhythm("r-duolingo"), today, longAgo)
    expect(grid.title).toBe("Duolingo · past 2 weeks")
    expect(grid.back).toBe("page:root")
    expect(grid.columns).toEqual(["M", "T", "W", "T", "F", "S", "S"])
    expect(grid.rows.map((row) => row.length)).toEqual([7, 7])
    // Today is Wed Dec 16: the weeks of Mon Dec 7 and Mon Dec 14.
    expect(grid.rows[0]![0]!.key).toBe("2026-12-07")
    expect(grid.rows[1]![6]!.key).toBe("2026-12-20")
    expect(grid.rows[0]!.map((one) => one.text)).toEqual(["7", "8", "9", "10", "11", "12", "13"])
  })

  it("marks kept days filled and lets a click take them back", () => {
    const cell = at(pastGridOf(rhythm("r-duolingo"), today, longAgo), "2026-12-12")
    expect(cell).toMatchObject({ mark: "kept", today: false, choice: "day:2026-12-12" })
    expect(cell.label).toBe("Dec 12: kept. Take back")
  })

  it("rings today, open until it is logged, then kept", () => {
    const open = at(pastGridOf(rhythm("r-duolingo"), today, longAgo), today)
    expect(open).toMatchObject({ mark: "open", today: true, choice: "log" })
    expect(open.label).toBe("Dec 16, today: not yet kept. Log it")
    const kept = withHitOn(rhythm("r-duolingo"), today, today, true)
    expect(at(pastGridOf(kept, today, longAgo), today)).toMatchObject({
      mark: "kept",
      choice: "unlog",
    })
  })

  it("leaves days to come empty, and a day it does not count dimmed, neither one marked", () => {
    const grid = pastGridOf(rhythm("r-newsletter"), today, longAgo)
    expect(at(grid, "2026-12-11")).toMatchObject({
      mark: "missed",
      choice: "day:2026-12-11",
      label: "Dec 11: not kept. Mark kept",
    })
    expect(at(grid, "2026-12-10")).toMatchObject({
      mark: "off",
      choice: null,
      label: "Dec 10: not a day it counts",
    })
    expect(at(grid, "2026-12-18")).toMatchObject({
      mark: "future",
      choice: null,
      label: "Dec 18: still to come",
    })
    // Wednesday is not a Friday: today is not one it counts either.
    expect(at(grid, today)).toMatchObject({ mark: "off", today: true, choice: null })
  })

  it("never marks a day before it began, or one while it is paused", () => {
    const duolingo = rhythm("r-duolingo")
    const young = {
      ...duolingo,
      days: duolingo.days.map((one) =>
        one.day < "2026-12-10" ? { ...one, state: "off" as const } : one,
      ),
    }
    expect(at(pastGridOf(young, today, "2026-12-10"), "2026-12-09")).toMatchObject({
      mark: "off",
      choice: null,
    })
    const workout = rhythm("r-workout")
    const paused = pastGridOf({ ...workout, paused: true, dueToday: false }, today, longAgo)
    expect(cells(paused).every((one) => one.choice === null || one.today)).toBe(true)
  })

  it("offers a weekly rhythm every past day since it began", () => {
    const grid = pastGridOf(rhythm("r-workout"), today, "2026-12-09")
    expect(at(grid, "2026-12-08")).toMatchObject({ mark: "off", choice: null })
    expect(at(grid, "2026-12-09")).toMatchObject({ mark: "missed", choice: "day:2026-12-09" })
    expect(at(grid, "2026-12-15")).toMatchObject({ mark: "missed", choice: "day:2026-12-15" })
  })

  it("is offered from the menu only when a past day can be marked", () => {
    const duolingo = rhythm("r-duolingo")
    const fresh = {
      ...duolingo,
      days: duolingo.days.map((one) => ({ ...one, state: "off" as const })),
    }
    expect(ids({ rhythm: fresh, page: "root", carrier: null, today, began: today })).not.toContain(
      "page:days",
    )
  })
})
