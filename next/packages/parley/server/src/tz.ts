/**
 * Wall clocks in IANA zones, from the runtime's own zone data (`Intl`). Parley
 * never guesses a zone: every caller names one, checked with `isZone`.
 */

const DAY = 24 * 60 * 60 * 1000

export interface Wall {
  year: number
  /** 1-12 */
  month: number
  day: number
  hour: number
  minute: number
}

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone)
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
    formatters.set(zone, f)
  }
  return f
}

/** Whether `zone` is a zone this runtime knows. An empty string is not. */
export function isZone(zone: string): boolean {
  if (!zone || zone.trim() !== zone) return false
  try {
    formatter(zone)
    return true
  } catch {
    return false
  }
}

function parts(ms: number, zone: string): Wall & { second: number } {
  const out = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 }
  for (const p of formatter(zone).formatToParts(ms)) {
    if (p.type in out) out[p.type as keyof typeof out] = Number(p.value)
  }
  return out
}

/** The wall clock of an instant in a zone. */
export function wallOf(ms: number, zone: string): Wall {
  const { second: _second, ...wall } = parts(ms, zone)
  return wall
}

/** The zone's offset from UTC at an instant, in milliseconds (east is positive). */
export function offsetOf(ms: number, zone: string): number {
  const p = parts(ms, zone)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return asUtc - Math.floor(ms / 1000) * 1000
}

/**
 * The instants at which a zone's clock reads `wall`, earliest first: none for
 * a time a spring-forward skips, two for one a fall-back repeats, otherwise
 * one.
 */
export function instantsOf(wall: Wall, zone: string): number[] {
  const guess = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute)
  const offsets = new Set([offsetOf(guess - DAY, zone), offsetOf(guess + DAY, zone)])
  const out: number[] = []
  for (const offset of offsets) {
    const t = guess - offset
    if (offsetOf(t, zone) === offset) out.push(t)
  }
  return out.toSorted((a, b) => a - b)
}

/**
 * The first instant after `after` at which the zone's clock reads
 * `minuteOfDay`. On a day whose clock skips that time, the moment the skip
 * lands on stands in for it.
 */
export function nextClockTime(after: number, clock: number, zone: string): number {
  const start = wallOf(after, zone)
  const base = Date.UTC(start.year, start.month - 1, start.day)
  for (let i = -1; i <= 3; i++) {
    const d = new Date(base + i * DAY)
    const wall: Wall = {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: Math.floor(clock / 60),
      minute: clock % 60,
    }
    const exact = instantsOf(wall, zone)[0]
    // In a skipped hour the clock never reads this time: use the offset in
    // force before the skip, which lands just past it.
    const guess = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute)
    const t = exact ?? guess - offsetOf(guess - DAY, zone)
    if (t > after) return t
  }
  return after + DAY
}

/** Minutes since midnight on the zone's clock. */
export function minuteOfDay(ms: number, zone: string): number {
  const w = wallOf(ms, zone)
  return w.hour * 60 + w.minute
}

/** An instant as the zone's clock reads it, with the zone's own abbreviation: `2026-06-01 12:01 PDT`. */
export function stampOf(ms: number, zone: string): string {
  const w = wallOf(ms, zone)
  const two = (n: number) => String(n).padStart(2, "0")
  const name =
    new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" })
      .formatToParts(ms)
      .find((p) => p.type === "timeZoneName")?.value ?? zone
  return `${w.year}-${two(w.month)}-${two(w.day)} ${two(w.hour)}:${two(w.minute)} ${name}`
}
