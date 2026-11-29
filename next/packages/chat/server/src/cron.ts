/**
 * Five-field cron: minute hour day-of-month month day-of-week.
 *
 * Fields take `*`, `n`, `a-b`, a step after any of them (`/s`) and comma lists; months
 * and weekdays also take their English names (`jan`, `mon`). Day-of-week 7 is
 * Sunday. When both day fields are restricted a day matches either one, as in
 * Vixie cron. `@hourly`, `@daily`, `@weekly`, `@monthly` and `@yearly` are
 * accepted.
 *
 * A schedule is read on the wall clock of an IANA zone the caller names. A
 * time a spring-forward skips does not fire that day; one a fall-back repeats
 * fires once, the first time.
 */
import { instantsOf, wallOf } from "./tz.ts"

const DAY = 24 * 60 * 60 * 1000

export class CronError extends Error {}

export interface Cron {
  minutes: number[]
  hours: number[]
  dom: boolean[]
  months: boolean[]
  dow: boolean[]
  /** Whether the day-of-month / day-of-week field began with `*`. */
  domStar: boolean
  dowStar: boolean
}

const SHORTHANDS: Record<string, string> = {
  "@hourly": "0 * * * *",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@weekly": "0 0 * * 0",
  "@monthly": "0 0 1 * *",
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
}
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]

function field(
  source: string,
  what: string,
  lo: number,
  hi: number,
  names?: { list: readonly string[]; base: number },
): boolean[] {
  const bits: boolean[] = Array.from({ length: hi + 1 }, () => false)
  const num = (raw: string): number => {
    const named = names ? names.list.indexOf(raw.toLowerCase()) : -1
    if (named >= 0) return named + (names as { base: number }).base
    if (!/^\d{1,3}$/.test(raw)) throw new CronError(`${what}: "${raw}" is not a number`)
    const n = Number(raw)
    if (n < lo || n > hi) throw new CronError(`${what}: ${n} is outside ${lo}-${hi}`)
    return n
  }
  if (source === "") throw new CronError(`${what}: empty`)
  for (const part of source.split(",")) {
    const [range, stepRaw, extra] = part.split("/")
    if (range === undefined || range === "" || extra !== undefined) {
      throw new CronError(`${what}: "${part}" is not a value, a range or a step`)
    }
    let step = 1
    if (stepRaw !== undefined) {
      if (!/^\d{1,3}$/.test(stepRaw) || Number(stepRaw) < 1) {
        throw new CronError(`${what}: step "${stepRaw}" is not a positive number`)
      }
      step = Number(stepRaw)
    }
    let a = lo
    let b = hi
    if (range !== "*") {
      const ends = range.split("-")
      if (ends.length > 2) throw new CronError(`${what}: "${range}" is not a range`)
      a = num(ends[0] as string)
      // "5/15" is 5, 20, 35, 50: a start with a step runs to the end.
      b = ends[1] !== undefined ? num(ends[1]) : stepRaw !== undefined ? hi : a
      if (a > b) throw new CronError(`${what}: range "${range}" runs backwards`)
    }
    for (let v = a; v <= b; v += step) bits[v] = true
  }
  return bits
}

const picked = (bits: boolean[]): number[] => bits.flatMap((on, i) => (on ? [i] : []))

/** Parses a five-field expression, or throws a `CronError` that says what is wrong. */
export function parseCron(source: string): Cron {
  const trimmed = source.trim()
  const fields = (SHORTHANDS[trimmed.toLowerCase()] ?? trimmed).split(/\s+/)
  if (fields.length !== 5) {
    throw new CronError(
      "a schedule is five fields: minute hour day-of-month month day-of-week (e.g. `30 8 * * 1-5`)",
    )
  }
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string]
  const dowBits = field(dow, "day-of-week", 0, 7, { list: DAYS, base: 0 })
  if (dowBits[7]) dowBits[0] = true
  return {
    minutes: picked(field(minute, "minute", 0, 59)),
    hours: picked(field(hour, "hour", 0, 23)),
    dom: field(dom, "day-of-month", 1, 31),
    months: field(month, "month", 1, 12, { list: MONTHS, base: 1 }),
    dow: dowBits.slice(0, 7),
    domStar: dom.startsWith("*"),
    dowStar: dow.startsWith("*"),
  }
}

/** The first fire strictly after `after`, on the zone's wall clock; `undefined` if none in five years. */
export function nextFire(cron: Cron, after: number, zone: string): number | undefined {
  const start = wallOf(after, zone)
  const first = Date.UTC(start.year, start.month - 1, start.day)
  for (let i = 0; i <= 366 * 5; i++) {
    const d = new Date(first + i * DAY)
    const month = d.getUTCMonth() + 1
    const day = d.getUTCDate()
    if (!cron.months[month]) continue
    const dom = cron.dom[day] === true
    const dow = cron.dow[d.getUTCDay()] === true
    if (!(cron.domStar || cron.dowStar ? dom && dow : dom || dow)) continue
    for (const hour of cron.hours) {
      // Clocks shift by an hour at most, so earlier hours of the first day are past.
      if (i === 0 && hour < start.hour - 1) continue
      for (const minute of cron.minutes) {
        // The first time the clock reads it: a repeated hour fires once.
        const t = instantsOf({ year: d.getUTCFullYear(), month, day, hour, minute }, zone)[0]
        if (t !== undefined && t > after) return t
      }
    }
  }
  return undefined
}

/** The next `count` fires, for a schedule's preview. */
export function nextFires(cron: Cron, after: number, zone: string, count: number): number[] {
  const out: number[] = []
  let from = after
  while (out.length < count) {
    const t = nextFire(cron, from, zone)
    if (t === undefined) break
    out.push(t)
    from = t
  }
  return out
}

/**
 * A cron that names one date and time (single minute, hour, day of month and
 * month, any weekday), such as `0 9 30 11 *`: a one-off written as a cron,
 * which would fire again a year on. Its intended instant is its first fire
 * after `since` (when it was made); `undefined` for any other cron.
 */
export function datedCronAt(source: string, zone: string, since: number): number | undefined {
  const fields = source.trim().split(/\s+/)
  if (fields.length !== 5 || fields[4] !== "*") return undefined
  if (!fields.slice(0, 4).every((one) => /^\d{1,2}$/.test(one))) return undefined
  try {
    return nextFire(parseCron(source), since, zone)
  } catch {
    return undefined
  }
}
