// A job's schedule as the person builds it, and the five-field cron
// expression chat takes. The time zone is the job's own and is required:
// nothing is ever read in UTC by default.

export type ScheduleKind = "minutes" | "hours" | "daily" | "weekdays" | "cron"

export const scheduleKinds: ReadonlyArray<{ readonly kind: ScheduleKind; readonly label: string }> =
  [
    { kind: "minutes", label: "Every N minutes" },
    { kind: "hours", label: "Every N hours" },
    { kind: "daily", label: "Daily at a time" },
    { kind: "weekdays", label: "Weekdays at a time" },
    { kind: "cron", label: "Cron expression" },
  ]

/** What the schedule builder holds: every field as typed, whichever kind is picked. */
export interface ScheduleDraft {
  readonly kind: ScheduleKind
  /** How many minutes or hours apart. */
  readonly every: string
  /** A time of day, `HH:MM`. */
  readonly at: string
  /** Five fields, as typed. */
  readonly cron: string
}

export const emptySchedule: ScheduleDraft = { kind: "daily", every: "15", at: "09:00", cron: "" }

export type Built =
  | { readonly ok: true; readonly cron: string }
  | { readonly ok: false; readonly reason: string }

const whole = (text: string): number | null =>
  /^\d{1,3}$/.test(text.trim()) ? Number(text.trim()) : null

const clock = (at: string): { readonly hour: number; readonly minute: number } | null => {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(at.trim())
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null
}

/** The cron expression a schedule draft means, or what is wrong with it. */
export const cronOf = (draft: ScheduleDraft): Built => {
  switch (draft.kind) {
    case "minutes": {
      const every = whole(draft.every)
      if (every === null || every < 1 || every > 59) {
        return { ok: false, reason: "Minutes apart is a number from 1 to 59." }
      }
      return { ok: true, cron: every === 1 ? "* * * * *" : `*/${every} * * * *` }
    }
    case "hours": {
      const every = whole(draft.every)
      if (every === null || every < 1 || every > 23) {
        return { ok: false, reason: "Hours apart is a number from 1 to 23." }
      }
      return { ok: true, cron: every === 1 ? "0 * * * *" : `0 */${every} * * *` }
    }
    case "daily":
    case "weekdays": {
      const at = clock(draft.at)
      if (at === null) return { ok: false, reason: "The time is HH:MM, such as 08:30." }
      return {
        ok: true,
        cron: `${at.minute} ${at.hour} * * ${draft.kind === "weekdays" ? "1-5" : "*"}`,
      }
    }
    case "cron": {
      const fields = draft.cron.trim().split(/\s+/)
      if (draft.cron.trim() === "") return { ok: false, reason: "The cron expression is empty." }
      // `@daily` and friends are one word; anything else is five fields.
      if (fields.length === 1 && fields[0]!.startsWith("@")) return { ok: true, cron: fields[0]! }
      if (fields.length !== 5) {
        return {
          ok: false,
          reason: "Cron is five fields: minute hour day-of-month month day-of-week.",
        }
      }
      return { ok: true, cron: fields.join(" ") }
    }
  }
}

const two = (value: string) => value.padStart(2, "0")

/** A cron expression in words where it is one the builder makes; else as written. */
export const describeCron = (cron: string): string => {
  const fields = cron.trim().split(/\s+/)
  if (fields.length !== 5) return cron
  const [minute, hour, day, month, weekday] = fields as [string, string, string, string, string]
  if (day !== "*" || month !== "*") return cron
  const plain = /^\d{1,2}$/
  if (weekday === "*" && hour === "*") {
    if (minute === "*") return "Every minute"
    const step = /^\*\/(\d{1,2})$/.exec(minute)
    if (step) return `Every ${step[1]} minutes`
  }
  if (weekday === "*" && minute === "0") {
    if (hour === "*") return "Every hour"
    const step = /^\*\/(\d{1,2})$/.exec(hour)
    if (step) return `Every ${step[1]} hours`
  }
  if (plain.test(minute) && plain.test(hour)) {
    if (weekday === "*") return `Daily at ${two(hour)}:${two(minute)}`
    if (weekday === "1-5") return `Weekdays at ${two(hour)}:${two(minute)}`
  }
  return cron
}

/** Whether a name is a time zone this browser knows, such as `America/Los_Angeles`. */
export const zoneKnown = (zone: string): boolean => {
  if (zone.trim() === "") return false
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone.trim() })
    return true
  } catch {
    return false
  }
}

/** The zone this browser is in; empty when it will not say, and the person types one. */
export const browserZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? ""
  } catch {
    return ""
  }
}

/**
 * An instant as a `datetime-local` input holds it on a zone's clock,
 * `2026-12-03T09:00`; empty when the zone is unknown.
 */
export const wallInput = (at: number, zone: string): string => {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(at)
    const part = (type: string) => parts.find((one) => one.type === type)?.value ?? ""
    return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`
  } catch {
    return ""
  }
}

/** A one-off's starting value: tomorrow at 09:00 on the zone's clock. */
export const tomorrowAtNine = (now: number, zone: string): string => {
  const day = wallInput(now + 86_400_000, zone)
  return day === "" ? "" : `${day.slice(0, 10)}T09:00`
}

/** Whether a `datetime-local` value is a whole date and time. */
export const wallValid = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value.trim())

export interface JobDraft {
  readonly name: string
  readonly message: string
  readonly schedule: ScheduleDraft
  readonly zone: string
}

export type CheckedJob =
  | {
      readonly ok: true
      readonly job: {
        readonly name: string
        readonly message: string
        readonly cron: string
        readonly time_zone: string
      }
    }
  | { readonly ok: false; readonly field: string; readonly reason: string }

/**
 * The job a draft asks for, or the first thing wrong with it. A job with no
 * time zone is never sent: chat would refuse it, and guessing one is how a
 * job fires at the wrong hour.
 */
export const checkJob = (draft: JobDraft): CheckedJob => {
  const name = draft.name.trim()
  if (name === "") return { ok: false, field: "name", reason: "A job has a name." }
  if (name.length > 64)
    return { ok: false, field: "name", reason: "A name is at most 64 characters." }
  const message = draft.message.trim()
  if (message === "") {
    return { ok: false, field: "message", reason: "A job has a prompt: what the bot is handed." }
  }
  const built = cronOf(draft.schedule)
  if (!built.ok) return { ok: false, field: "schedule", reason: built.reason }
  const zone = draft.zone.trim()
  if (zone === "") {
    return {
      ok: false,
      field: "zone",
      reason:
        "A job needs a time zone, such as America/Los_Angeles. Nothing is read in UTC by default.",
    }
  }
  if (!zoneKnown(zone)) {
    return { ok: false, field: "zone", reason: `${zone} is not a time zone this browser knows.` }
  }
  return { ok: true, job: { name, message, cron: built.cron, time_zone: zone } }
}
