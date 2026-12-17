import { expect, test } from "bun:test"
import { parseEvery, rhythmView, type StoredRhythm } from "../src/plan-rhythms.ts"
import { plus } from "../src/plan-capture.ts"
import { midnight } from "../src/plan-review.ts"

const monday = "2026-12-14"
const day = (offset: number) => plus(monday, offset)
const view = (
  every: string,
  offset: number,
  hits: number[] = [],
  patch: Partial<StoredRhythm> = {},
) =>
  rhythmView(
    {
      id: "1",
      name: "Study",
      owner: null,
      areaId: "a",
      cadence: parseEvery(every),
      every,
      paused: false,
      archived: false,
      createdAt: midnight(monday),
      ...patch,
    },
    new Set(hits.map(day)),
    day(offset),
    "you",
  )
test("cadence accepts spoken forms and rejects impossible or ambiguous ones", () => {
  for (const phrase of ["DAILY", "every day"]) expect(parseEvery(phrase)).toEqual({ kind: "daily" })
  for (const phrase of ["3/week", "3 times a week"])
    expect(parseEvery(phrase)).toEqual({ kind: "weekly", times: 3 })
  expect(parseEvery("every Fri")).toEqual({ kind: "days", days: [4] })
  expect(parseEvery("Mon Wed Fri")).toEqual({ kind: "days", days: [0, 2, 4] })
  expect(parseEvery("weekdays")).toEqual({ kind: "days", days: [0, 1, 2, 3, 4] })
  for (const phrase of [
    "",
    "8/week",
    "0/week",
    "3.5/week",
    "fortnightly",
    "mon mon",
    "every fri sat",
    "mon abc",
  ])
    expect(() => parseEvery(phrase)).toThrow(/daily.*weekdays/)
})
test("today is open and earlier days before creation are off, with routing by lead or owner", () => {
  const first = view("daily", 0)
  expect(first).toMatchObject({
    carriedBy: "you",
    yours: true,
    dueToday: true,
    doneToday: false,
    streak: 0,
    health: { mark: "on_track" },
  })
  expect(first.days).toHaveLength(14)
  expect(first.days.map((d) => d.state)).toEqual([...Array(13).fill("off"), "open"])
  expect(view("daily", 1, [0, 1], { owner: "bot" })).toMatchObject({
    carriedBy: "bot",
    yours: false,
    streak: 2,
    doneToday: true,
    dueToday: false,
  })
})
test("marks look back seven due days while streaks keep going past the strip", () => {
  expect(view("daily", 1).health).toEqual({ mark: "at_risk", reason: "missed Mon" })
  expect(view("daily", 2).health.mark).toBe("at_risk")
  expect(view("daily", 3).health.mark).toBe("off_track")
  expect(view("daily", 7, [1, 2, 3, 4, 5, 6]).health.mark).toBe("at_risk")
  expect(view("daily", 7, [1, 2, 3, 4, 5, 6, 7]).health.mark).toBe("on_track")
  expect(
    view(
      "daily",
      20,
      Array.from({ length: 20 }, (_, i) => i),
    ).streak,
  ).toBe(20)
  expect(view("every Fri", 4).health.mark).toBe("on_track")
  expect(view("every Fri", 24).health.mark).toBe("off_track")
  expect(view("every Fri", 25, [4, 11, 18])).toMatchObject({
    dueToday: true,
    streak: 3,
    health: { mark: "on_track" },
  })
  expect(view("weekdays", 6, [0, 1, 2, 3, 4])).toMatchObject({
    dueToday: false,
    streak: 5,
    week: { hits: 5, wants: 5 },
  })
  expect(
    view("Mon Wed Fri", 4, [0, 1])
      .days.slice(-5)
      .map((d) => d.state),
  ).toEqual(["hit", "off", "miss", "off", "open"])
})
test("weekly goals change on Monday, count only available slots and protect the first full week", () => {
  expect(view("3/week", 6).health.mark).toBe("on_track")
  expect(view("3/week", 13, [], { createdAt: midnight(day(1)) }).health.mark).toBe("on_track")
  expect(view("3/week", 7).health.mark).toBe("at_risk")
  expect(view("3/week", 14).health).toEqual({ mark: "off_track", reason: "missed 2 weeks running" })
  const previous = [1, 3, 6]
  expect(view("3/week", 11, previous)).toMatchObject({
    streak: 1,
    week: { hits: 0, wants: 3, daysLeft: 3 },
    health: { mark: "on_track" },
  })
  expect(view("3/week", 12, previous)).toMatchObject({
    streak: 1,
    week: { hits: 0, wants: 3, daysLeft: 2 },
    health: { mark: "at_risk" },
  })
  expect(view("3/week", 12, [...previous, 12])).toMatchObject({
    dueToday: false,
    week: { hits: 1, wants: 3, daysLeft: 1 },
    health: { mark: "at_risk" },
  })
  const met = view("3/week", 13, [...previous, 7, 8, 10])
  expect(met).toMatchObject({
    dueToday: false,
    streak: 2,
    doneToday: false,
    health: { mark: "on_track" },
  })
  expect(met.weeks.map((w) => [w.week, w.hits, w.wants])).toEqual([
    [day(-14), 0, 0],
    [day(-7), 0, 0],
    [day(0), 3, 3],
    [day(7), 3, 3],
  ])
  expect(view("3/week", 14, [...previous, 7, 8, 10])).toMatchObject({
    dueToday: true,
    week: { hits: 0, daysLeft: 7 },
    streak: 2,
  })
})
test("paused intervals add no misses and preserve the earlier streak when resumed", () => {
  for (const every of ["daily", "weekdays", "3/week"]) {
    const paused = view(every, 22, [21, 22], { paused: true })
    expect(paused).toMatchObject({
      streak: 0,
      dueToday: false,
      doneToday: false,
      week: { hits: 0, wants: 0 },
      health: { mark: "on_track", reason: "paused" },
    })
    expect(paused.days.every((d) => d.state === "off")).toBe(true)
  }
  expect(view("daily", 9, [0], { pauses: [{ from: day(1), until: day(9) }] })).toMatchObject({
    streak: 1,
    health: { mark: "on_track" },
  })
})

test("backfilled days can extend a streak without adding earlier misses", () => {
  expect(view("daily", 0, [-2, -1, 0])).toMatchObject({
    streak: 3,
    health: { mark: "on_track" },
    week: { hits: 1 },
  })
  expect(view("daily", 0, [-2, 0])).toMatchObject({ streak: 1, health: { mark: "on_track" } })
  expect(view("3/week", 0, [-3, -2, -1])).toMatchObject({ streak: 1, health: { mark: "on_track" } })
})
