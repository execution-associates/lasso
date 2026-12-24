// The next meeting on Now, read from a CalDAV calendar. Settings › Connections › Calendar
// keeps it in the database: the collection's URL and the login name with the
// settings, the password in the `secrets` table (secrets.ts), never served.
// A password given as a reference (`op://…`, `env:NAME`) is resolved when it
// is used. With none set, Now counts what needs the person.
//
// Repeating events come back expanded by the server (one event per date), so
// this reads each event as it is and does not expand RRULEs itself.

import type { Db } from "@throne/chat-server/pg"
import type { Meeting } from "@throne/protocol"
import { readSecret, resolveRef, writeSecret } from "./secrets.ts"

/** An event as read: a meeting, and whether it takes whole days (no time of day). */
export interface CalendarEvent extends Meeting {
  readonly allDay: boolean
}

export interface CalendarSettings {
  /** The calendar collection's URL, e.g. https://mail.example.com/dav/cal/me/default/; "" when unset. */
  readonly url: string
  /** The login name; meetings it declined are left out. */
  readonly user: string
  /** The password (or a reference to it: `op://…`, `env:NAME`); "" when unset. Never served. */
  readonly password: string
}

const kvKey = "calendar"
const passwordName = "calendar_password"
const textOf = (value: unknown) => (typeof value === "string" ? value : "")
const none: CalendarSettings = { url: "", user: "", password: "" }

export async function readCalendar(db: Db): Promise<CalendarSettings> {
  const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", kvKey)
  if (!row) return none
  let raw: Partial<CalendarSettings>
  try {
    raw = JSON.parse(row.value) as Partial<CalendarSettings>
  } catch {
    return none
  }
  return {
    url: textOf(raw.url),
    user: textOf(raw.user),
    password: (await readSecret(db, passwordName)) ?? "",
  }
}

export async function writeCalendar(db: Db, settings: CalendarSettings): Promise<CalendarSettings> {
  await db.tx(async () => {
    await db.run(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      kvKey,
      JSON.stringify({ url: settings.url, user: settings.user }),
    )
    await writeSecret(db, passwordName, settings.password)
  })
  return readCalendar(db)
}

/** Whether a calendar is set up: all three given. */
export const calendarSet = (settings: CalendarSettings): boolean =>
  settings.url !== "" && settings.user !== "" && settings.password !== ""

/** A collection URL as kept: https, or http on this machine's loopback; null if neither. */
export function calendarUrl(value: string): string | null {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null
  return url.toString()
}

const MEETING_LINK = /https?:\/\/[^\s<>"']+/

/** Unfolds RFC 5545 lines: a line starting with a space or tab continues the one before. */
const unfold = (text: string): string[] =>
  text
    .replace(/\r\n/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n")
    .filter((line) => line !== "")

/** The text of a property value, with iCal's escapes undone. */
const unescapeIcal = (value: string): string =>
  value.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1")

/** The UTC instant of a wall-clock time in an IANA zone, found by asking Intl for its offset. */
export const zonedToUtc = (
  wall: { y: number; mo: number; d: number; h: number; mi: number; s: number },
  zone: string,
): number => {
  const asUtc = Date.UTC(wall.y, wall.mo - 1, wall.d, wall.h, wall.mi, wall.s)
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })
  const offsetAt = (instant: number) => {
    const parts = Object.fromEntries(
      fmt.formatToParts(new Date(instant)).map((p) => [p.type, p.value]),
    )
    const local = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second),
    )
    return local - instant
  }
  const first = asUtc - offsetAt(asUtc)
  return asUtc - offsetAt(first)
}

const knownZone = (zone: string) => {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone !== ""
  } catch {
    return false
  }
}

const WALL = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?)?(Z)?$/

/** A DTSTART/DTEND value to an instant, and whether it is a whole day. Null if unreadable. */
export const parseWhen = (
  value: string,
  tzid: string | undefined,
): { ms: number; allDay: boolean } | null => {
  const m = WALL.exec(value)
  if (m === null) return null
  const [, y, mo, d, h, mi, s, z] = m
  const wall = {
    y: Number(y),
    mo: Number(mo),
    d: Number(d),
    h: Number(h ?? 0),
    mi: Number(mi ?? 0),
    s: Number(s ?? 0),
  }
  const allDay = h === undefined
  if (z === "Z")
    return { ms: Date.UTC(wall.y, wall.mo - 1, wall.d, wall.h, wall.mi, wall.s), allDay }
  const zone = tzid?.replace(/^"|"$/g, "")
  // A floating time, or a zone Intl does not know (Outlook's "Pacific Standard
  // Time"), is read on this machine's clock: the person's, for a calendar of theirs.
  if (zone === undefined || !knownZone(zone)) {
    return { ms: new Date(wall.y, wall.mo - 1, wall.d, wall.h, wall.mi, wall.s).getTime(), allDay }
  }
  return { ms: zonedToUtc(wall, zone), allDay }
}

/** An RFC 5545 DURATION (PT15M, PT1H30M, P1D, P1W) in milliseconds, or null if unreadable. */
export const durationMs = (value: string): number | null => {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
    value.trim(),
  )
  if (m === null || value.trim() === "P" || value.trim().endsWith("T")) return null
  const [, sign, w, d, h, mi, sec] = m
  const ms =
    (((Number(w ?? 0) * 7 + Number(d ?? 0)) * 24 + Number(h ?? 0)) * 60 + Number(mi ?? 0)) *
      60_000 +
    Number(sec ?? 0) * 1000
  return sign === "-" ? -ms : ms
}

/** The first web link in an event's own text, or null. */
export const linkOf = (...texts: Array<string | null | undefined>): string | null => {
  for (const text of texts) {
    const found = text === undefined || text === null ? null : MEETING_LINK.exec(text)
    if (found !== null) return found[0].replace(/[).,;]+$/, "")
  }
  return null
}

/**
 * The events in one iCal document (one calendar-data body) that have not ended
 * by `now`, less those cancelled or that `me` (the login's address) declined.
 */
export const eventsIn = (ics: string, now: number, me = ""): CalendarEvent[] => {
  const lines = unfold(ics)
  const out: CalendarEvent[] = []
  let current: Map<string, { params: string; value: string }[]> | null = null
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") {
      current = new Map()
      continue
    }
    if (line === "END:VEVENT") {
      if (current !== null) {
        const meeting = meetingOf(current, now, me.toLowerCase())
        if (meeting !== null) out.push(meeting)
      }
      current = null
      continue
    }
    if (current === null) continue
    const colon = line.indexOf(":")
    if (colon < 0) continue
    const head = line.slice(0, colon)
    const [name = "", ...params] = head.split(";")
    const entry = { params: params.join(";"), value: line.slice(colon + 1) }
    const list = current.get(name.toUpperCase()) ?? []
    list.push(entry)
    current.set(name.toUpperCase(), list)
  }
  return out
}

type Props = Map<string, { params: string; value: string }[]>

const meetingOf = (props: Props, now: number, me: string): CalendarEvent | null => {
  const first = (name: string) => props.get(name)?.[0]
  if (first("STATUS")?.value.toUpperCase() === "CANCELLED") return null
  const declined = (props.get("ATTENDEE") ?? []).some(
    (one) =>
      me !== "" &&
      one.value.toLowerCase() === `mailto:${me}` &&
      /(^|;)PARTSTAT=DECLINED(;|$)/i.test(one.params),
  )
  if (declined) return null
  const start = first("DTSTART")
  if (start === undefined) return null
  const tzid = /TZID=("[^"]*"|[^;]+)/.exec(start.params)?.[1]
  const begin = parseWhen(start.value, tzid)
  if (begin === null) return null
  // Its end: DTEND, else DTSTART plus DURATION, else a day for a whole day and none for a time.
  const endProp = first("DTEND")
  const endTz = endProp ? /TZID=("[^"]*"|[^;]+)/.exec(endProp.params)?.[1] : undefined
  const lasts = first("DURATION")
  const lastsMs = lasts ? durationMs(lasts.value) : null
  const end = endProp
    ? parseWhen(endProp.value, endTz)
    : lastsMs !== null
      ? { ms: begin.ms + lastsMs, allDay: begin.allDay }
      : null
  const endMs = end?.ms ?? (begin.allDay ? begin.ms + 86_400_000 : begin.ms)
  if (endMs <= now) return null
  const location = first("LOCATION")?.value ?? null
  const description = first("DESCRIPTION")?.value ?? null
  const url = first("URL")?.value ?? null
  const cleanLocation = location === null ? null : unescapeIcal(location)
  const cleanDescription = description === null ? null : unescapeIcal(description)
  return {
    title: unescapeIcal(first("SUMMARY")?.value ?? "Untitled meeting"),
    start: new Date(begin.ms).toISOString(),
    end: end === null ? null : new Date(end.ms).toISOString(),
    allDay: begin.allDay,
    location: cleanLocation,
    link: linkOf(url, cleanLocation, cleanDescription),
    description: cleanDescription,
  }
}

/** XML's escapes undone: the named five, numeric ones (a CR is often `&#13;`), and a CDATA wrapper. */
const unxml = (text: string) => {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/.exec(text)
  if (cdata) return cdata[1] ?? ""
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, "&")
}

/** The calendar-data bodies in a REPORT's multistatus reply. */
export const calendarDataOf = (xml: string): string[] =>
  [
    ...xml.matchAll(/<(?:[\w.-]+:)?calendar-data[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?calendar-data>/g),
  ].map((m) => unxml(m[1] ?? ""))

const ics = (d: Date) =>
  d
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "")

/**
 * The next meeting in the calendar that has not ended: the earliest start within
 * `days` ahead, read over CalDAV. All-day events (a holiday, time off) are not
 * meetings and are left out. Null when nothing is set up or nothing is coming.
 */
export const nextMeeting = async (
  config: CalendarSettings,
  now: number = Date.now(),
  days = 7,
  fetchFn: typeof fetch = fetch,
): Promise<Meeting | null> => {
  if (!calendarSet(config)) return null
  const password = await resolveRef(config.password)
  const start = new Date(now)
  const end = new Date(now + days * 86_400_000)
  const body = `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><c:calendar-data><c:expand start="${ics(start)}" end="${ics(end)}"/></c:calendar-data></d:prop>
  <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">
    <c:time-range start="${ics(start)}" end="${ics(end)}"/>
  </c:comp-filter></c:comp-filter></c:filter>
</c:calendar-query>`
  const response = await fetchFn(config.url, {
    method: "REPORT",
    headers: {
      Authorization: `Basic ${Buffer.from(`${config.user}:${password}`).toString("base64")}`,
      Depth: "1",
      "Content-Type": "application/xml; charset=utf-8",
    },
    body,
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`the calendar answered ${response.status}`)
  const meetings = calendarDataOf(await response.text())
    .flatMap((text) => eventsIn(text, now, config.user))
    .filter((event) => !event.allDay)
  meetings.sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
  const first = meetings[0]
  if (first === undefined) return null
  const { allDay: _, ...meeting } = first
  return meeting
}
