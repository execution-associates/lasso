import { describe, expect, it } from "vitest"
import {
  checkJob,
  cronOf,
  describeCron,
  emptySchedule,
  type JobDraft,
  type ScheduleDraft,
  zoneKnown,
} from "./schedule.ts"

const schedule = (fields: Partial<ScheduleDraft>): ScheduleDraft => ({
  ...emptySchedule,
  ...fields,
})

describe("the schedule builder", () => {
  it("makes the cron for each preset", () => {
    expect(cronOf(schedule({ kind: "minutes", every: "15" }))).toEqual({
      ok: true,
      cron: "*/15 * * * *",
    })
    expect(cronOf(schedule({ kind: "minutes", every: "1" }))).toEqual({
      ok: true,
      cron: "* * * * *",
    })
    expect(cronOf(schedule({ kind: "hours", every: "4" }))).toEqual({
      ok: true,
      cron: "0 */4 * * *",
    })
    expect(cronOf(schedule({ kind: "hours", every: "1" }))).toEqual({ ok: true, cron: "0 * * * *" })
    expect(cronOf(schedule({ kind: "daily", at: "08:30" }))).toEqual({
      ok: true,
      cron: "30 8 * * *",
    })
    expect(cronOf(schedule({ kind: "daily", at: "00:05" }))).toEqual({
      ok: true,
      cron: "5 0 * * *",
    })
    expect(cronOf(schedule({ kind: "weekdays", at: "17:00" }))).toEqual({
      ok: true,
      cron: "0 17 * * 1-5",
    })
  })

  it("takes a raw cron of five fields as written, and the one-word forms", () => {
    expect(cronOf(schedule({ kind: "cron", cron: "  0  9 1 * mon " }))).toEqual({
      ok: true,
      cron: "0 9 1 * mon",
    })
    expect(cronOf(schedule({ kind: "cron", cron: "@daily" }))).toEqual({ ok: true, cron: "@daily" })
    expect(cronOf(schedule({ kind: "cron", cron: "0 9 * *" }))).toMatchObject({ ok: false })
    expect(cronOf(schedule({ kind: "cron", cron: "" }))).toMatchObject({ ok: false })
  })

  it("refuses what no clock has", () => {
    expect(cronOf(schedule({ kind: "minutes", every: "0" }))).toMatchObject({ ok: false })
    expect(cronOf(schedule({ kind: "minutes", every: "60" }))).toMatchObject({ ok: false })
    expect(cronOf(schedule({ kind: "minutes", every: "1.5" }))).toMatchObject({ ok: false })
    expect(cronOf(schedule({ kind: "hours", every: "24" }))).toMatchObject({ ok: false })
    expect(cronOf(schedule({ kind: "daily", at: "25:00" }))).toMatchObject({ ok: false })
    expect(cronOf(schedule({ kind: "weekdays", at: "8" }))).toMatchObject({ ok: false })
  })

  it("says a cron in words when it is one the builder makes", () => {
    expect(describeCron("*/15 * * * *")).toBe("Every 15 minutes")
    expect(describeCron("* * * * *")).toBe("Every minute")
    expect(describeCron("0 */4 * * *")).toBe("Every 4 hours")
    expect(describeCron("0 * * * *")).toBe("Every hour")
    expect(describeCron("30 8 * * *")).toBe("Daily at 08:30")
    expect(describeCron("0 17 * * 1-5")).toBe("Weekdays at 17:00")
    expect(describeCron("0 9 1 * mon")).toBe("0 9 1 * mon")
    expect(describeCron("@daily")).toBe("@daily")
  })
})

describe("checkJob", () => {
  const draft: JobDraft = {
    name: " morning ",
    message: " What is on today? ",
    schedule: schedule({ kind: "weekdays", at: "08:30" }),
    zone: " America/Los_Angeles ",
  }

  it("turns a draft into the job parley takes", () => {
    expect(checkJob(draft)).toEqual({
      ok: true,
      job: {
        name: "morning",
        message: "What is on today?",
        cron: "30 8 * * 1-5",
        time_zone: "America/Los_Angeles",
      },
    })
  })

  it("a job without a time zone is refused, and so is a zone nobody knows", () => {
    expect(checkJob({ ...draft, zone: "  " })).toMatchObject({ ok: false, field: "zone" })
    expect(checkJob({ ...draft, zone: "Mars/Olympus" })).toMatchObject({ ok: false, field: "zone" })
    expect(zoneKnown("Europe/Berlin")).toBe(true)
  })

  it("names the first thing wrong", () => {
    expect(checkJob({ ...draft, name: "" })).toMatchObject({ ok: false, field: "name" })
    expect(checkJob({ ...draft, message: " " })).toMatchObject({ ok: false, field: "message" })
    expect(
      checkJob({ ...draft, schedule: schedule({ kind: "cron", cron: "nope" }) }),
    ).toMatchObject({ ok: false, field: "schedule" })
  })
})
