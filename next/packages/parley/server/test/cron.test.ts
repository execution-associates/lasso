import { describe, expect, test } from "bun:test"
import { CronError, nextFire, nextFires, parseCron } from "../src/index.ts"
import { instantsOf, isZone, nextClockTime } from "../src/tz.ts"

const LA = "America/Los_Angeles"
const at = (iso: string) => Date.parse(iso)
const iso = (ms: number | undefined) => (ms === undefined ? undefined : new Date(ms).toISOString())
const next = (expr: string, after: string, zone = LA) =>
  iso(nextFire(parseCron(expr), at(after), zone))
const run = (expr: string, after: string, n: number, zone = LA) =>
  nextFires(parseCron(expr), at(after), zone, n).map((t) => new Date(t).toISOString())

describe("parsing", () => {
  test("values, ranges, steps, lists and names", () => {
    const c = parseCron("*/15 9-17 1,15 jan-mar mon-fri")
    expect(c.minutes).toEqual([0, 15, 30, 45])
    expect(c.hours).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17])
    expect(c.dom.flatMap((on, i) => (on ? [i] : []))).toEqual([1, 15])
    expect(c.months.flatMap((on, i) => (on ? [i] : []))).toEqual([1, 2, 3])
    expect(c.dow).toEqual([false, true, true, true, true, true, false])
    expect(parseCron("5/20 * * * *").minutes).toEqual([5, 25, 45])
    expect(parseCron("10-20/5 * * * *").minutes).toEqual([10, 15, 20])
    // 7 is Sunday, as 0 is.
    expect(parseCron("0 0 * * 7").dow[0]).toBe(true)
    expect(parseCron("0 0 * * SUN").dow[0]).toBe(true)
    expect(parseCron("@daily")).toEqual(parseCron("0 0 * * *"))
    expect(parseCron("  0   8  * * *  ").hours).toEqual([8])
  })

  test("what is wrong is said", () => {
    for (const [expr, why] of [
      ["0 8 * *", "five fields"],
      ["0 8 * * * *", "five fields"],
      ["", "five fields"],
      ["60 * * * *", "outside 0-59"],
      ["* 24 * * *", "outside 0-23"],
      ["* * 0 * *", "outside 1-31"],
      ["* * * 13 *", "outside 1-12"],
      ["* * * * 8", "outside 0-7"],
      ["*/0 * * * *", "step"],
      ["5-1 * * * *", "backwards"],
      ["a * * * *", "not a number"],
      ["1,,2 * * * *", "not a value"],
      ["* * * foo *", "not a number"],
      ["1-2-3 * * * *", "not a range"],
    ] as const) {
      expect(() => parseCron(expr)).toThrow(CronError)
      expect(() => parseCron(expr)).toThrow(why)
    }
  })
})

describe("the next fire, on a zone's wall clock", () => {
  test("is read in the zone named, not in UTC", () => {
    // 8:30 in Los Angeles in January is 16:30 UTC; in July, 15:30.
    expect(next("30 8 * * *", "2026-01-15T00:00:00Z")).toBe("2026-01-15T16:30:00.000Z")
    expect(next("30 8 * * *", "2026-07-15T00:00:00Z")).toBe("2026-07-15T15:30:00.000Z")
    expect(next("30 8 * * *", "2026-01-15T00:00:00Z", "UTC")).toBe("2026-01-15T08:30:00.000Z")
    expect(next("30 8 * * *", "2026-01-15T00:00:00Z", "Asia/Kolkata")).toBe(
      "2026-01-15T03:00:00.000Z",
    )
    // Strictly after: asked at the minute it fires, the answer is the next day.
    expect(next("30 8 * * *", "2026-01-15T16:30:00Z")).toBe("2026-01-16T16:30:00.000Z")
    expect(next("* * * * *", "2026-01-15T16:30:20Z")).toBe("2026-01-15T16:31:00.000Z")
  })

  test("weekdays, month ends and the day-of-month OR day-of-week rule", () => {
    // 2026-11-27 is a Friday.
    expect(run("0 9 * * 1-5", "2026-11-27T20:00:00Z", 2)).toEqual([
      "2026-11-30T17:00:00.000Z",
      "2026-12-01T17:00:00.000Z",
    ])
    expect(next("0 0 31 * *", "2026-02-01T12:00:00Z")).toBe("2026-03-31T07:00:00.000Z")
    expect(next("0 0 29 2 *", "2026-03-01T12:00:00Z")).toBe("2028-02-29T08:00:00.000Z")
    // Both day fields restricted: the 13th, or any Friday.
    expect(run("0 0 13 * 5", "2026-11-01T12:00:00Z", 3)).toEqual([
      "2026-11-06T08:00:00.000Z",
      "2026-11-13T08:00:00.000Z",
      "2026-11-20T08:00:00.000Z",
    ])
    // A day that never comes has no next fire.
    expect(next("0 0 31 2 *", "2026-01-01T00:00:00Z")).toBeUndefined()
  })

  describe("across daylight saving in America/Los_Angeles", () => {
    // 2026: clocks go from 01:59 PST to 03:00 PDT on March 8, and from 01:59
    // PDT back to 01:00 PST on November 1.
    test("spring forward: a time the clock skips does not fire that day", () => {
      expect(run("30 2 * * *", "2026-03-07T00:00:00-08:00", 3)).toEqual([
        "2026-03-07T10:30:00.000Z", // 02:30 PST on the 7th
        "2026-03-09T09:30:00.000Z", // the 8th has no 02:30; 02:30 PDT on the 9th
        "2026-03-10T09:30:00.000Z",
      ])
    })

    test("spring forward: times around the gap keep their wall-clock hour", () => {
      expect(run("0 1,3 * * *", "2026-03-08T00:00:00-08:00", 2)).toEqual([
        "2026-03-08T09:00:00.000Z", // 01:00 PST
        "2026-03-08T10:00:00.000Z", // 03:00 PDT, one real hour later
      ])
      // A daily 08:30 stays at 08:30 on the wall: an hour earlier in UTC from the 8th.
      expect(run("30 8 * * *", "2026-03-06T12:00:00-08:00", 3)).toEqual([
        "2026-03-07T16:30:00.000Z",
        "2026-03-08T15:30:00.000Z",
        "2026-03-09T15:30:00.000Z",
      ])
    })

    test("spring forward: an every-hour schedule fires 23 times that day", () => {
      const fires = run("0 * * * *", "2026-03-07T23:30:00-08:00", 30).filter(
        (t) => t >= "2026-03-08T08:00:00.000Z" && t < "2026-03-09T07:00:00.000Z",
      )
      expect(fires).toHaveLength(23)
      // 00:00 and 01:00 PST, then 03:00 PDT: consecutive real hours.
      expect(fires.slice(0, 3)).toEqual([
        "2026-03-08T08:00:00.000Z",
        "2026-03-08T09:00:00.000Z",
        "2026-03-08T10:00:00.000Z",
      ])
    })

    test("fall back: a time the clock repeats fires once, the first time", () => {
      expect(run("30 1 * * *", "2026-10-31T12:00:00-07:00", 2)).toEqual([
        "2026-11-01T08:30:00.000Z", // 01:30 PDT, the first of the two
        "2026-11-02T09:30:00.000Z", // 01:30 PST the next day
      ])
      // Asked between the two 01:30s, the second one is not a fire.
      expect(next("30 1 * * *", "2026-11-01T09:00:00Z")).toBe("2026-11-02T09:30:00.000Z")
    })

    test("fall back: a daily time after the change moves an hour in UTC, and every-hour skips the repeat", () => {
      expect(run("30 8 * * *", "2026-10-31T00:00:00-07:00", 3)).toEqual([
        "2026-10-31T15:30:00.000Z",
        "2026-11-01T16:30:00.000Z",
        "2026-11-02T16:30:00.000Z",
      ])
      expect(run("0 * * * *", "2026-11-01T00:30:00-07:00", 3)).toEqual([
        "2026-11-01T08:00:00.000Z", // 01:00 PDT
        "2026-11-01T10:00:00.000Z", // 02:00 PST; the second 01:00 already fired
        "2026-11-01T11:00:00.000Z",
      ])
    })

    test("the next fires are always in order and never repeat", () => {
      for (const start of ["2026-03-07T00:00:00Z", "2026-10-31T00:00:00Z"]) {
        const fires = nextFires(parseCron("*/20 * * * *"), at(start), LA, 250)
        expect(fires).toHaveLength(250)
        for (let i = 1; i < fires.length; i++) {
          expect(fires[i] as number).toBeGreaterThan(fires[i - 1] as number)
        }
      }
    })
  })
})

describe("zones", () => {
  test("a zone is named and known, or it is not a zone", () => {
    expect(isZone(LA)).toBe(true)
    expect(isZone("UTC")).toBe(true)
    for (const bad of ["", " ", "Mars/Olympus", "America/Los_Angeles ", "PST8"]) {
      expect(isZone(bad)).toBe(false)
    }
  })

  test("a wall-clock time has no instant in a gap and two in an overlap", () => {
    expect(instantsOf({ year: 2026, month: 3, day: 8, hour: 2, minute: 30 }, LA)).toEqual([])
    expect(instantsOf({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, LA).map(iso)).toEqual(
      ["2026-11-01T08:30:00.000Z", "2026-11-01T09:30:00.000Z"],
    )
    expect(instantsOf({ year: 2026, month: 6, day: 1, hour: 12, minute: 0 }, LA).map(iso)).toEqual([
      "2026-06-01T19:00:00.000Z",
    ])
  })

  test("the next time a clock reads HH:MM, even on the day it skips it", () => {
    // 07:00 the next morning.
    expect(iso(nextClockTime(at("2026-06-01T23:00:00-07:00"), 7 * 60, LA))).toBe(
      "2026-06-02T14:00:00.000Z",
    )
    // 02:30 on March 8 does not exist: the moment the skip lands on stands in.
    expect(iso(nextClockTime(at("2026-03-08T00:00:00-08:00"), 2 * 60 + 30, LA))).toBe(
      "2026-03-08T10:30:00.000Z",
    )
  })
})
