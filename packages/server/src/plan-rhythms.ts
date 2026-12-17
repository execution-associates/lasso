import {
  leadYou,
  type Cadence,
  type Health,
  type Rhythm,
  type RhythmView,
} from "../../protocol/src/plan.ts"
import { ActionError } from "./actions.ts"
import { dateOf, localDay, monday, plus } from "./plan-capture.ts"

const names = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
const weekday = (day: string) => (new Date(day).getUTCDay() + 6) % 7
export function parseEvery(raw: string): Cadence {
  // The same spoken forms Plan's rhythm form takes: "weekly", "3x a week", "Mon, Wed and Fri", "fridays".
  const phrase = raw
    .trim()
    .toLowerCase()
    .replace(/,/g, " ")
    .replace(/ and /g, " ")
    .replace(/\s+/g, " ")
  if (["daily", "every day", "everyday", "each day"].includes(phrase)) return { kind: "daily" }
  if (phrase === "weekdays" || phrase === "every weekday")
    return { kind: "days", days: [0, 1, 2, 3, 4] }
  if (phrase === "weekly" || phrase === "once a week") return { kind: "weekly", times: 1 }
  const weekly = /^([1-7]) ?(?:x|times?)? ?(?:\/|a|per|each) ?(?:week|wk)$/.exec(phrase)
  if (weekly) return { kind: "weekly", times: Number(weekly[1]) }
  const words = phrase.replace(/^every /, "").split(" ")
  const days = words.map((w) => {
    const word = w.replace(/s$/, "")
    return word.length < 3 ? -1 : names.findIndex((name) => name.toLowerCase().startsWith(word))
  })
  if (
    !days.includes(-1) &&
    // One day takes "every" or a plural ("every Fri", "fridays"); several take neither.
    (words.length === 1
      ? phrase.startsWith("every ") || words[0]!.endsWith("s")
      : !phrase.startsWith("every ")) &&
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
  // With no area there is no lead to route to: it is his, as Plan's owner.
  const carriedBy = r.owner ?? (r.areaId === null ? leadYou : lead)
  const due = (day: string) => cadence.kind !== "days" || cadence.days.includes(weekday(day))
  // Paused, the history before the pause still shows; from today on nothing counts.
  const active = (day: string) =>
    (!paused || day < today) &&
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
        reason: `missed ${misses.toReversed().map(missedDay).join(" and ")}`,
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

/** What log_hit says back, in the words Plan's rows use: "Duolingo: 13-day streak.", "Workout: 2 of 3 this week." */
export function hitWords(rhythm: RhythmView, day: string, today: string, undo: boolean) {
  const when =
    day === today
      ? "today's"
      : `${new Date(day).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" })}'s`
  if (undo) return `Took back ${when} ${rhythm.name}.`
  const n = rhythm.streak
  const { cadence } = rhythm
  if (cadence.kind === "weekly")
    return `${rhythm.name}: ${rhythm.week.hits} of ${rhythm.week.wants} this week.`
  if (n <= 0) return `Logged ${rhythm.name}.`
  if (cadence.kind === "daily") return `${rhythm.name}: ${n}-day streak.`
  const only = cadence.days.length === 1 ? names[cadence.days[0]!] : undefined
  return `${rhythm.name}: ${only ? `${n} ${only}${n === 1 ? "" : "s"} running` : `${n} in a row`}.`
}

/** A hit's day as said: a date, "yesterday", or a weekday or "Dec 16" meaning the last one, not the next. */
export function hitDay(raw: string, today: string) {
  const said = raw.trim().toLowerCase()
  if (said === "yesterday") return plus(today, -1)
  const day = dateOf(raw, today)
  if (day <= today || /^\d{4}-/.test(said) || said === "tomorrow" || said === "next week")
    return day
  if (/^[a-z]+$/.test(said)) return plus(day, -7)
  // "Dec 16" said on Dec 17 is this year's, which dateOf reads as next year's.
  const lastYear = `${Number(day.slice(0, 4)) - 1}${day.slice(4)}`
  return day.slice(0, 4) > today.slice(0, 4) && plus(lastYear, 0) === lastYear ? lastYear : day
}

/** The rhythm log_hit means: an id, its name, or else the one name that begins with or is said in it. */
export function findRhythm<R extends Rhythm>(
  rows: readonly R[],
  raw: string,
  where: (r: R) => string,
) {
  const query = raw.trim().toLowerCase()
  const direct = rows.find((r) => r.id === raw.trim())
  if (direct) return direct
  const named = (test: (name: string) => boolean) => rows.filter((r) => test(r.name.toLowerCase()))
  let matches = named((name) => name === query)
  // Else the name it begins ("linkedin p", three letters at least) or the name said inside it ("did my duolingo").
  if (!matches.length)
    matches = named(
      (name) =>
        (query.length >= 3 && name.startsWith(query)) ||
        new RegExp(`\\b${literal(name)}\\b`).test(query),
    )
  if (matches.length > 1)
    throw new ActionError(
      `Which rhythm? ${matches.map((r) => `${r.name} in ${where(r)} (${r.id})`).join(" or ")}`,
    )
  if (!matches[0]) throw new ActionError("No matching rhythm", 404)
  return matches[0]
}
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** How often in Plan's words: "daily", "3/week", "every Fri", "Mon Wed Fri". */
export function cadenceWords(cadence: Cadence) {
  if (cadence.kind === "daily") return "daily"
  if (cadence.kind === "weekly") return `${cadence.times}/week`
  const days = cadence.days.map((d) => names[d]!.slice(0, 3))
  return days.length === 1 ? `every ${days[0]}` : days.join(" ")
}
