import { expect, test } from "bun:test"
import {
  findRhythm,
  hitDay,
  hitWords,
  parseEvery,
  rhythmView,
  type StoredRhythm,
} from "../src/plan-rhythms.ts"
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
  // What Plan's rhythm form takes, the server takes too.
  for (const phrase of ["weekly", "once a week"])
    expect(parseEvery(phrase)).toEqual({ kind: "weekly", times: 1 })
  for (const phrase of ["3x a week", "3 per week", "3 x/week"])
    expect(parseEvery(phrase)).toEqual({ kind: "weekly", times: 3 })
  for (const phrase of ["fridays", "every friday"])
    expect(parseEvery(phrase)).toEqual({ kind: "days", days: [4] })
  expect(parseEvery("Mon, Wed and Fri")).toEqual({ kind: "days", days: [0, 2, 4] })
  expect(parseEvery("tues thurs")).toEqual({ kind: "days", days: [1, 3] })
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
    const paused = view(every, 22, [21, 22], {
      paused: true,
      pauses: [{ from: day(22), until: null }],
    })
    expect(paused).toMatchObject({
      streak: 0,
      dueToday: false,
      doneToday: false,
      week: { daysLeft: 0 },
      health: { mark: "on_track", reason: "paused" },
    })
    // Nothing counts from the pause on, but the history before it still shows.
    expect(paused.days.at(-1)?.state).toBe("off")
    expect(paused.days.at(-2)).toEqual({ day: day(21), state: "hit" })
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

test("a rhythm with no area and no owner is his", () => {
  expect(view("daily", 0, [], { areaId: null })).toMatchObject({ carriedBy: "you", yours: true })
})

test("misses read oldest first", () => {
  expect(view("daily", 7, [0, 1, 2, 4, 6]).health).toEqual({
    mark: "at_risk",
    reason: "missed Thu and Sat",
  })
})

test("log_hit's words, its day and its name", () => {
  const today = day(3)
  expect(hitWords(view("daily", 3, [1, 2, 3]), today, today, false)).toBe("Study: 3-day streak.")
  expect(hitWords(view("3/week", 3, [3]), today, today, false)).toBe("Study: 1 of 3 this week.")
  expect(hitWords(view("every Thu", 3, [3]), today, today, false)).toBe(
    "Study: 1 Thursday running.",
  )
  expect(hitWords(view("daily", 3), today, today, true)).toBe("Took back today's Study.")
  expect(hitWords(view("daily", 3), day(1), today, true)).toBe("Took back Dec 15's Study.")
  expect(hitDay("yesterday", today)).toBe(day(2))
  expect(hitDay("mon", today)).toBe(day(0))
  expect(hitDay("thu", today)).toBe(today)
  expect(hitDay("fri", today)).toBe(day(-3))
  expect(hitDay("dec 16", today)).toBe(day(2))
  expect(hitDay("dec 20", today)).toBe("2026-12-20")
  const rows = [
    { ...view("daily", 0), id: "a", name: "Duolingo" },
    { ...view("daily", 0), id: "b", name: "LinkedIn post" },
    { ...view("daily", 0), id: "c", name: "LinkedIn comment" },
  ]
  const where = () => "Personal"
  expect(findRhythm(rows, "DUOLINGO", where).id).toBe("a")
  expect(findRhythm(rows, "did my duolingo", where).id).toBe("a")
  expect(findRhythm(rows, "linkedin p", where).id).toBe("b")
  expect(() => findRhythm(rows, "du", where)).toThrow("No matching rhythm")
  expect(() => findRhythm(rows, "linkedin", where)).toThrow(
    /Which rhythm\? LinkedIn post .* or LinkedIn comment/,
  )
  expect(() => findRhythm(rows, "walk", where)).toThrow("No matching rhythm")
})
