import {
  leadYou,
  type Cadence,
  type Health,
  type Rhythm,
  type RhythmView,
} from "../../protocol/src/plan.ts"
import { ActionError } from "./actions.ts"
import { localDay, monday, plus } from "./plan-capture.ts"

const names = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
const weekday = (day: string) => (new Date(day).getUTCDay() + 6) % 7
export function parseEvery(raw: string): Cadence {
  const phrase = raw.trim().toLowerCase().replace(/\s+/g, " ")
  if (phrase === "daily" || phrase === "every day") return { kind: "daily" }
  if (phrase === "weekdays") return { kind: "days", days: [0, 1, 2, 3, 4] }
  const weekly = /^([1-7])(?:\/week| times a week)$/.exec(phrase)
  if (weekly) return { kind: "weekly", times: Number(weekly[1]) }
  const words = phrase.replace(/^every /, "").split(" ")
  const days = words.map((w) =>
    names.findIndex((name) => [name.toLowerCase(), name.slice(0, 3).toLowerCase()].includes(w)),
  )
  if (
    !days.includes(-1) &&
    (words.length === 1) === phrase.startsWith("every ") &&
    new Set(days).size === days.length
  )
    return { kind: "days", days: days.sort((a, b) => a - b) }
  throw new ActionError(
    "Use daily, every day, n/week, n times a week (n from 1 to 7), every Fri, Mon Wed Fri or weekdays.",
  )
}

// Half-open local date ranges keep days spent paused out of later streaks and marks.
export type StoredRhythm = Rhythm & { pauses?: { from: string; until: string | null }[] }
export function rhythmView(
  record: StoredRhythm,
  hits: ReadonlySet<string>,
  today: string,
  lead: string | null,
): RhythmView {
  const { pauses = [], ...r } = record
  const { cadence, paused } = r
  const start = localDay(r.createdAt)
  // A manually backfilled hit can extend a streak. It cannot create earlier obligations.
  let earliest = start
  for (const day of hits) if (day < earliest) earliest = day
  const carriedBy = r.owner ?? lead
  const due = (day: string) => cadence.kind !== "days" || cadence.days.includes(weekday(day))
  const active = (day: string) =>
    !paused &&
    (day >= start || hits.has(day)) &&
    !pauses.some((p) => p.from <= day && (!p.until || day < p.until))
  const current = monday(today)
  const doneToday = !paused && hits.has(today)
  function period(week: string) {
    let count = 0,
      wants = 0,
      full = true
    for (let i = 0; i < 7; i++) {
      const day = plus(week, i)
      if (!active(day)) {
        full = false
        continue
      }
      if (!due(day)) continue
      wants++
      if (day <= today && hits.has(day)) count++
    }
    // Only full, completed weeks can be missed. Keep the current goal visible.
    if (cadence.kind === "weekly") wants = !paused && (full || week === current) ? cadence.times : 0
    return { week, hits: count, wants }
  }
  const weeks = Array.from({ length: 4 }, (_, i) => period(plus(current, (i - 3) * 7)))
  const { hits: count, wants } = weeks[3]!
  const daysLeft = paused ? 0 : 7 - weekday(today) - Number(doneToday)
  const week = { hits: count, wants, daysLeft }
  const dueToday =
    active(today) && !doneToday && due(today) && (cadence.kind !== "weekly" || count < wants)
  const days = Array.from({ length: 14 }, (_, i): RhythmView["days"][number] => {
    const day = plus(today, i - 13)
    if (!active(day) || !due(day)) return { day, state: "off" }
    if (hits.has(day)) return { day, state: "hit" }
    if (day === today) return { day, state: dueToday ? "open" : "off" }
    return { day, state: cadence.kind === "weekly" ? "off" : "miss" }
  })
  let streak = 0
  let health: Health = { mark: "on_track", reason: "on track" }
  if (paused) health = { mark: "on_track", reason: "paused" }
  else if (cadence.kind === "weekly") {
    const last = weeks[2]!,
      before = weeks[1]!
    if (count >= wants) streak++
    for (let w = plus(current, -7); w >= monday(earliest); w = plus(w, -7)) {
      const past = period(w)
      if (!past.wants && past.hits < cadence.times) {
        if (w < start) break
        continue
      }
      if (past.hits < cadence.times) break
      streak++
    }
    const missed = last.hits < last.wants
    if (missed && before.hits < before.wants)
      health = { mark: "off_track", reason: "missed 2 weeks running" }
    else if (plus(current, -7) >= start && count + daysLeft < wants)
      health = {
        mark: "at_risk",
        reason: `${count} of ${wants} this week, ${daysLeft} ${daysLeft === 1 ? "day" : "days"} left`,
      }
    else if (missed) health = { mark: "at_risk", reason: `${last.hits} of ${last.wants} last week` }
  } else {
    // An open today neither breaks a streak nor displaces a completed due day.
    let considered = 0
    const misses: string[] = []
    for (
      let day = doneToday ? today : plus(today, -1);
      day >= earliest && (considered < 7 || !misses.length);
      day = plus(day, -1)
    ) {
      if (!due(day)) continue
      if (day < start && !hits.has(day)) break
      if (!active(day)) continue
      considered++
      if (!hits.has(day)) {
        if (considered > 7) break
        misses.push(day)
      } else if (!misses.length) streak++
    }
    const missedDay = (day: string) =>
      day < plus(today, -6)
        ? new Date(day).toLocaleDateString("en-US", {
            timeZone: "UTC",
            month: "short",
            day: "numeric",
          })
        : names[weekday(day)]!.slice(0, 3)
    if (misses.length >= 3)
      health = { mark: "off_track", reason: `missed ${misses.length} of the last 7` }
    else if (misses.length)
      health = {
        mark: "at_risk",
        reason: `missed ${misses.map(missedDay).join(" and ")}`,
      }
  }
  return {
    ...r,
    carriedBy,
    yours: carriedBy === leadYou,
    health,
    streak,
    dueToday,
    doneToday,
    week,
    days,
    weeks,
  }
}
