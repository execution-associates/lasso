// Rhythms as Plan draws them: rates to keep (Duolingo daily, LinkedIn
// 3/week), not tasks. The server works out each one's mark, streak and strip;
// here they become words and cells, and a hit logged on this page shows at
// once, before throne answers. docs/design/plan-rhythms.md.
import type { Cadence, PlanSnapshot, RhythmView } from "@throne/protocol"
import { addDays, daysBetween, shortDate, weekdayOf } from "./days.ts"

/** Weekdays as a cadence numbers them: 0 Monday to 6 Sunday. */
const dayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

/** The weekday a cadence counts for a day: 0 Monday to 6 Sunday. */
export const cadenceDayOf = (day: string): number => (weekdayOf(day) + 6) % 7

/** The Monday a day's week starts on. */
export const mondayOf = (day: string): string => addDays(day, -cadenceDayOf(day))

/** "daily", "3/week", "every Fri", "Mon Wed Fri". */
export const cadenceWord = (cadence: Cadence): string => {
  if (cadence.kind === "daily") return "daily"
  if (cadence.kind === "weekly") return `${cadence.times}/week`
  const days = cadence.days.toSorted((a, b) => a - b).map((one) => dayNames[one] ?? "")
  return days.length === 1 ? `every ${days[0]}` : days.join(" ")
}

const dayWords: Record<string, number> = {
  mon: 0,
  monday: 0,
  tue: 1,
  tues: 1,
  tuesday: 1,
  wed: 2,
  weds: 2,
  wednesday: 2,
  thu: 3,
  thur: 3,
  thurs: 3,
  thursday: 3,
  fri: 4,
  friday: 4,
  sat: 5,
  saturday: 5,
  sun: 6,
  sunday: 6,
}

/** How often, as said ("daily", "3/week", "every fri", "mon wed fri"), or null when it says none. */
export const parseEvery = (text: string): Cadence | null => {
  const said = text.trim().toLowerCase()
  if (said === "") return null
  if (/^(daily|every ?day|each day)$/.test(said)) return { kind: "daily" }
  if (/^(weekly|once a week|1\/week)$/.test(said)) return { kind: "weekly", times: 1 }
  const times = /^(\d+)\s*(?:\/|x|times?|a|per)?\s*(?:a|per|\/)?\s*(?:week|wk|w)$/.exec(said)
  if (times) {
    const n = Number(times[1])
    return n >= 1 && n <= 7 ? (n === 7 ? { kind: "daily" } : { kind: "weekly", times: n }) : null
  }
  const words = said
    .replace(/^every\s+/, "")
    .split(/[\s,]+|\band\b/)
    .filter((one) => one !== "" && one !== "and")
  const days = words.map((one) => dayWords[one.replace(/s$/, "")] ?? dayWords[one])
  if (days.length === 0 || days.some((one) => one === undefined)) return null
  const unique = [...new Set(days as ReadonlyArray<number>)].toSorted((a, b) => a - b)
  return unique.length === 7 ? { kind: "daily" } : { kind: "days", days: unique }
}

/** Live: neither paused nor archived. */
export const isLive = (rhythm: RhythmView): boolean => !rhythm.paused && !rhythm.archived

/** Rhythms today, as Now draws them: his, due today, not yet kept. */
export const rhythmsTodayOf = (
  rhythms: ReadonlyArray<RhythmView> | undefined,
): ReadonlyArray<RhythmView> =>
  (rhythms ?? []).filter(
    (rhythm) => isLive(rhythm) && rhythm.yours && rhythm.dueToday && !rhythm.doneToday,
  )

/** An area's rhythms, not archived, in the order they were made. */
export const rhythmsIn = (plan: PlanSnapshot, areaId: string | null): ReadonlyArray<RhythmView> =>
  (plan.rhythms ?? [])
    .filter((rhythm) => !rhythm.archived && rhythm.areaId === areaId)
    .toSorted((a, b) => a.createdAt - b.createdAt)

const markOrder = { off_track: 0, at_risk: 1, quiet: 2, on_track: 3, delivered: 4 } as const

/** Worst first (misses first), then by name. */
export const byMisses = (a: RhythmView, b: RhythmView): number =>
  markOrder[a.health.mark] - markOrder[b.health.mark] || a.name.localeCompare(b.name)

/** Its streak in words: "12-day streak", "4 Fridays running", "3 weeks running"; "" with none. */
export const streakWords = (rhythm: RhythmView): string => {
  const n = rhythm.streak
  if (n <= 0) return ""
  if (rhythm.cadence.kind === "daily") return `${n}-day streak`
  if (rhythm.cadence.kind === "weekly") return n === 1 ? "1 week met" : `${n} weeks running`
  const only = rhythm.cadence.days.length === 1 ? rhythm.cadence.days[0] : undefined
  const names = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
  return only === undefined
    ? `${n} in a row`
    : `${n} ${names[only] ?? "day"}${n === 1 ? "" : "s"} running`
}

/** What a Now chip says beside the name: the week for n/week ("2 of 3"), else the streak. */
export const chipWords = (rhythm: RhythmView): string =>
  rhythm.cadence.kind === "weekly"
    ? `${rhythm.week.hits} of ${rhythm.week.wants}`
    : streakWords(rhythm)

/** An area row's status: paused, the reason when it is not on track, else the streak or the week. */
export const statusOf = (
  rhythm: RhythmView,
): { readonly text: string; readonly troubled: boolean } => {
  if (rhythm.paused) return { text: "paused", troubled: false }
  const mark = rhythm.health.mark
  if (mark === "at_risk" || mark === "off_track")
    return { text: rhythm.health.reason, troubled: true }
  if (rhythm.cadence.kind === "weekly")
    return { text: `this week ${rhythm.week.hits} of ${rhythm.week.wants}`, troubled: false }
  return { text: streakWords(rhythm) || "new", troubled: false }
}

export type CellState = "hit" | "miss" | "off" | "open" | "future"

/** One cell of a strip: its glyph, its words for a reader, and the day when it is one. */
export interface StripCell {
  readonly glyph: string
  readonly state: CellState
  readonly label: string
  readonly day: string | null
  /** Today's own cell: clicking it logs or takes back the hit. */
  readonly today: boolean
}

/** A run of cells read together: all 14 days, or one week of a weekly rhythm. */
export interface StripGroup {
  readonly key: string
  readonly label: string
  readonly cells: ReadonlyArray<StripCell>
}

const dayGlyph: Record<CellState, string> = {
  hit: "●",
  miss: "○",
  open: "◌",
  off: " ",
  future: "·",
}

const dayState: Record<CellState, string> = {
  hit: "kept",
  miss: "missed",
  open: "open",
  off: "not a day it counts",
  future: "still to come",
}

/**
 * The strip: the last 14 days (● hit, ○ missed, ◌ today open, blank for a day
 * that does not count, · to come), or for n/week the last 4 weeks, one cell
 * per hit it wanted (▮ a hit, ▯ a miss, · still to come this week).
 */
export const stripOf = (rhythm: RhythmView, today: string): ReadonlyArray<StripGroup> => {
  if (rhythm.cadence.kind !== "weekly") {
    const cells = rhythm.days.map(({ day, state }): StripCell => {
      const isToday = day === today
      return {
        glyph: dayGlyph[state],
        state,
        label: `${shortDate(day)}${isToday ? ", today" : ""}: ${dayState[state]}`,
        day,
        today: isToday && (state === "open" || state === "hit"),
      }
    })
    return [{ key: "days", label: `The last ${cells.length} days`, cells }]
  }
  const times = rhythm.cadence.times
  const thisWeek = mondayOf(today)
  return rhythm.weeks.map(({ week, hits, wants }) => {
    const current = week === thisWeek
    const later = daysBetween(thisWeek, week) > 0
    const width = Math.max(wants === 0 ? times : wants, hits)
    const cells = Array.from({ length: width }, (_, index): StripCell => {
      const state: CellState =
        wants === 0 && index >= hits
          ? "off"
          : index < hits
            ? "hit"
            : current || later
              ? "future"
              : "miss"
      return {
        glyph: state === "hit" ? "▮" : state === "miss" ? "▯" : state === "future" ? "·" : " ",
        state,
        label: "",
        day: null,
        today: false,
      }
    })
    const label =
      wants === 0
        ? `Week of ${shortDate(week)}: before it began`
        : `Week of ${shortDate(week)}${current ? ", this week" : ""}: ${hits} of ${wants}`
    return { key: week, label, cells }
  })
}

/**
 * The glance's strip, for Plan's head: the last 7 days of a daily or on-days
 * rhythm, or this week's cells of an n/week one.
 */
export const glanceStripOf = (rhythm: RhythmView, today: string): ReadonlyArray<StripGroup> => {
  const groups = stripOf(rhythm, today)
  return rhythm.cadence.kind === "weekly"
    ? groups.slice(-1)
    : groups.map((group) => ({ ...group, cells: group.cells.slice(-7) }))
}

/** Is it owed today and not yet kept? */
const dueAndOpen = (rhythm: RhythmView) => !rhythm.paused && rhythm.dueToday && !rhythm.doneToday

/**
 * The rhythms Plan's head shows, yours and the bots': every one not archived,
 * those due today and not yet kept first, then the rest, the paused last;
 * each run in the order they were made.
 */
export const glanceRhythmsOf = (
  rhythms: ReadonlyArray<RhythmView> | undefined,
): ReadonlyArray<RhythmView> => {
  const rank = (rhythm: RhythmView) => (rhythm.paused ? 2 : dueAndOpen(rhythm) ? 0 : 1)
  return (rhythms ?? [])
    .filter((rhythm) => !rhythm.archived)
    .toSorted((a, b) => rank(a) - rank(b) || a.createdAt - b.createdAt)
}

/** The most rows the head's glance stands before "N more": about the title's height. */
export const glanceRows = 3

/**
 * The glance laid out at most `widest` columns across: as few rows as fill
 * them evenly (four rhythms in two columns of two, not three and one), at
 * most `glanceRows` rows; past that `more` are hidden until it is opened.
 * The rows run across, then down.
 */
export const glanceLayoutOf = (
  count: number,
  widest: number,
  open = false,
): { readonly columns: number; readonly shown: number; readonly more: number } => {
  if (count === 0) return { columns: 1, shown: 0, more: 0 }
  const rows = Math.min(glanceRows, Math.ceil(count / widest))
  const columns = Math.min(widest, Math.ceil(count / rows))
  const shown = open ? count : Math.min(count, rows * columns)
  return { columns, shown, more: count - shown }
}

/**
 * The rhythm with today's hit logged (or taken back), as the server will say
 * it: done today, today's cell kept, the week and the streak one more. The
 * page draws it at once; the next snapshot says what throne worked out.
 */
export const withHit = (rhythm: RhythmView, today: string, on: boolean): RhythmView => {
  if (rhythm.doneToday === on) return rhythm
  const by = on ? 1 : -1
  const dueDay = rhythm.cadence.kind !== "days" || rhythm.cadence.days.includes(cadenceDayOf(today))
  const days = rhythm.days.map((one) =>
    one.day === today ? { day: one.day, state: on ? ("hit" as const) : ("open" as const) } : one,
  )
  const thisWeek = mondayOf(today)
  const weeks = rhythm.weeks.map((one) =>
    one.week === thisWeek ? { ...one, hits: Math.max(0, one.hits + by) } : one,
  )
  const hits = Math.max(0, rhythm.week.hits + by)
  const weekly = rhythm.cadence.kind === "weekly"
  return {
    ...rhythm,
    doneToday: on,
    dueToday: on ? false : weekly ? hits < rhythm.week.wants : dueDay,
    days,
    weeks,
    week: { ...rhythm.week, hits },
    streak: weekly ? rhythm.streak : Math.max(0, rhythm.streak + by),
  }
}

/** What throne says back on a hit, when its answer carries no words: "Duolingo: 13-day streak." */
export const hitWords = (rhythm: RhythmView, undone: boolean): string => {
  if (undone) return `Took back today's ${rhythm.name}.`
  const said = chipWords(rhythm)
  return said === "" ? `Logged ${rhythm.name}.` : `${rhythm.name}: ${said}.`
}

/**
 * The rhythm with a hit logged (or taken back) on any day up to today, as
 * the page draws it before throne answers: today as withHit says; a past
 * day's cell kept or missed, and its week one more or one less. The streak
 * and the mark wait for throne's next snapshot.
 */
export const withHitOn = (
  rhythm: RhythmView,
  day: string,
  today: string,
  on: boolean,
): RhythmView => {
  if (day === today) return withHit(rhythm, today, on)
  const was = rhythm.days.find((one) => one.day === day)
  if (was !== undefined && (was.state === "hit") === on) return rhythm
  const by = on ? 1 : -1
  const weekly = rhythm.cadence.kind === "weekly"
  const days = rhythm.days.map((one) =>
    one.day === day
      ? { day, state: on ? ("hit" as const) : weekly ? ("off" as const) : ("miss" as const) }
      : one,
  )
  const week = mondayOf(day)
  const weeks = rhythm.weeks.map((one) =>
    one.week === week ? { ...one, hits: Math.max(0, one.hits + by) } : one,
  )
  const thisWeek = week === mondayOf(today)
  return {
    ...rhythm,
    days,
    weeks,
    week: thisWeek ? { ...rhythm.week, hits: Math.max(0, rhythm.week.hits + by) } : rhythm.week,
  }
}
