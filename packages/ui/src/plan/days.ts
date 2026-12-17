// Calendar days as Plan says them. A day is `YYYY-MM-DD` in the server's
// zone and the snapshot carries its `today`, so every sum here is in days and
// never reads the browser's clock; an instant becomes a day only in the
// Plan's zone (`dayOf`).

const dayMs = 86400000
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

const utc = (day: string): number => Date.parse(`${day}T00:00:00Z`)

/**
 * The day an instant falls on in the Plan's zone (the server's, an IANA name
 * the snapshot carries), or the browser's when it names none. Never UTC: an
 * evening in California is still that day.
 */
export const dayOf = (ms: number, timeZone?: string): string => {
  const parts = (zone: string | undefined) =>
    new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      ...(zone === undefined ? {} : { timeZone: zone }),
    }).formatToParts(ms)
  let got: ReadonlyArray<Intl.DateTimeFormatPart>
  try {
    got = parts(timeZone)
  } catch {
    // A zone this browser does not know: its own.
    got = parts(undefined)
  }
  const part = (type: string) => got.find((one) => one.type === type)?.value ?? ""
  return `${part("year")}-${part("month")}-${part("day")}`
}

/** The Plan's zone, when the snapshot names one. */
export const zoneOf = (plan: object | null): string | undefined => {
  const zone = (plan as { readonly timeZone?: unknown } | null)?.timeZone
  return typeof zone === "string" && zone !== "" ? zone : undefined
}

/** Days from `from` to `to`: positive when `to` is later. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((utc(to) - utc(from)) / dayMs)

/** The day `n` days after `day`. */
export const addDays = (day: string, n: number): string =>
  new Date(utc(day) + n * dayMs).toISOString().slice(0, 10)

/** Its weekday, 0 for Sunday. */
export const weekdayOf = (day: string): number => new Date(utc(day)).getUTCDay()

/** `Dec 4`. */
export const shortDate = (day: string): string => {
  const date = new Date(utc(day))
  return `${months[date.getUTCMonth()]} ${date.getUTCDate()}`
}

/** `Fri Dec 18`. */
export const longDate = (day: string): string => `${weekdays[weekdayOf(day)]} ${shortDate(day)}`

/**
 * A due day in the fewest words, as a row's day column says it: `today`,
 * `tomorrow`, the weekday within the week ahead (`Fri`), else `Dec 4`.
 */
export const dayLabel = (day: string, today: string): string => {
  const n = daysBetween(today, day)
  if (n === 0) return "today"
  if (n === 1) return "tomorrow"
  if (n === -1) return "yesterday"
  if (n > 1 && n < 7) return weekdays[weekdayOf(day)]!
  return shortDate(day)
}

/** The day an epoch-ms moment fell on, in `today`'s terms: whole days before it, never negative. */
export const daysSince = (at: number, nowMs: number): number =>
  Math.max(0, Math.floor((nowMs - at) / dayMs))

/** `3d`, `2h`, `5m`: how long since, in one short unit. */
export const sinceShort = (at: number, nowMs: number): string => {
  const minutes = Math.floor((nowMs - at) / 60000)
  if (minutes < 60) return `${Math.max(1, minutes)}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}
