import { describe, expect, test } from "bun:test"
import { calendarActions } from "../src/api-calendar.ts"
import { memoryStore } from "../src/store.ts"
import {
  type CalendarSettings,
  calendarDataOf,
  durationMs,
  eventsIn,
  linkOf,
  nextMeeting,
  parseWhen,
  readCalendar,
  writeCalendar,
} from "../src/calendar.ts"
import { SecretError } from "../src/secrets.ts"

const NOW = Date.parse("2026-12-01T17:00:00Z")

const event = (...lines: string[]) =>
  ["BEGIN:VCALENDAR", "BEGIN:VEVENT", ...lines, "END:VEVENT", "END:VCALENDAR"].join("\r\n")

describe("reading a time", () => {
  test("UTC, a zone (quoted or not) and a whole day", () => {
    expect(parseWhen("20261201T180000Z", undefined)?.ms).toBe(Date.parse("2026-12-01T18:00:00Z"))
    // 10:00 in Los Angeles in December is 18:00 UTC (PST, UTC-8); in July, 17:00 (PDT).
    expect(parseWhen("20261201T100000", "America/Los_Angeles")?.ms).toBe(
      Date.parse("2026-12-01T18:00:00Z"),
    )
    expect(parseWhen("20260701T100000", '"America/Los_Angeles"')?.ms).toBe(
      Date.parse("2026-07-01T17:00:00Z"),
    )
    expect(parseWhen("20261201", undefined)?.allDay).toBe(true)
    expect(parseWhen("nonsense", undefined)).toBeNull()
  })

  test("a floating time, or a zone Intl does not know, is this machine's clock", () => {
    const local = new Date(2026, 11, 1, 10, 0, 0).getTime()
    expect(parseWhen("20261201T100000", undefined)?.ms).toBe(local)
    expect(parseWhen("20261201T100000", "Pacific Standard Time")?.ms).toBe(local)
  })
})

describe("the events in a calendar", () => {
  test("those not yet ended, with their text unescaped and their link", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "SUMMARY:Ended",
      "DTSTART:20261201T150000Z",
      "DTEND:20261201T160000Z",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "SUMMARY:Weekly\\, EXA",
      "DTSTART;TZID=America/Los_Angeles:20261201T100000",
      "DTEND;TZID=America/Los_Angeles:20261201T103000",
      "LOCATION:Zoom",
      // A long line folds: the next line's leading space joins it back.
      "DESCRIPTION:Join here: https://zoom.us/j/12",
      " 3, or call in.",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n")
    const events = eventsIn(ics, NOW)
    expect(events.map((one) => one.title)).toEqual(["Weekly, EXA"])
    expect(events[0]).toMatchObject({
      start: "2026-12-01T18:00:00.000Z",
      end: "2026-12-01T18:30:00.000Z",
      location: "Zoom",
      link: "https://zoom.us/j/123",
      description: "Join here: https://zoom.us/j/123, or call in.",
      allDay: false,
    })
  })

  test("an event with a DURATION in place of DTEND ends when it says, and counts until then", () => {
    const sync = event("SUMMARY:Sync", "DTSTART:20261201T165000Z", "DURATION:PT15M")
    expect(eventsIn(sync, NOW)[0]?.end).toBe("2026-12-01T17:05:00.000Z")
    expect(eventsIn(sync, Date.parse("2026-12-01T17:05:00Z"))).toEqual([])
    expect(durationMs("PT1H30M")).toBe(5_400_000)
    expect(durationMs("P1W")).toBe(604_800_000)
    expect(durationMs("P1DT2H")).toBe(93_600_000)
    expect(durationMs("PT")).toBeNull()
    expect(durationMs("soon")).toBeNull()
  })

  test("cancelled ones, and ones I declined, are left out; others' declines are not", () => {
    const base = ["SUMMARY:Sync", "DTSTART:20261201T180000Z", "DTEND:20261201T183000Z"]
    expect(eventsIn(event(...base, "STATUS:CANCELLED"), NOW)).toEqual([])
    const declined = "ATTENDEE;CN=Me;PARTSTAT=DECLINED:mailto:me@example.com"
    expect(eventsIn(event(...base, declined), NOW, "Me@Example.com")).toEqual([])
    expect(
      eventsIn(
        event(...base, "ATTENDEE;PARTSTAT=DECLINED:mailto:you@example.com"),
        NOW,
        "me@example.com",
      ),
    ).toHaveLength(1)
  })

  test("the first web link: the URL, then the location, then the description", () => {
    expect(linkOf("https://a.example/x", "https://b.example", null)).toBe("https://a.example/x")
    expect(linkOf(null, "Room 4", "see https://meet.example/x.")).toBe("https://meet.example/x")
    expect(linkOf(null, null, null)).toBeNull()
  })

  test("calendar-data comes out of a multistatus reply with XML's escapes undone", () => {
    const xml = `<d:multistatus xmlns:d="DAV:"><d:response><cal:calendar-data xmlns:cal="urn:x">BEGIN:VEVENT&#13;&#10;SUMMARY:A &amp; B&#13;&#10;END:VEVENT</cal:calendar-data></d:response><d:response><calendar-data><![CDATA[BEGIN:VEVENT
SUMMARY:<raw>
END:VEVENT]]></calendar-data></d:response></d:multistatus>`
    expect(calendarDataOf(xml)).toEqual([
      "BEGIN:VEVENT\r\nSUMMARY:A & B\r\nEND:VEVENT",
      "BEGIN:VEVENT\nSUMMARY:<raw>\nEND:VEVENT",
    ])
  })
})

describe("the next meeting", () => {
  const settings: CalendarSettings = {
    url: "https://dav.example/cal/me/default/",
    user: "me@example.com",
    password: "env:TEST_CALDAV_PASSWORD",
  }
  const reply = (...bodies: string[]) =>
    `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${bodies
      .map(
        (one) =>
          `<d:response><d:propstat><d:prop><c:calendar-data>${one}</c:calendar-data></d:prop></d:propstat></d:response>`,
      )
      .join("")}</d:multistatus>`

  test("is the earliest timed event, read with a REPORT and the login", async () => {
    process.env.TEST_CALDAV_PASSWORD = "s3cret"
    const seen: Array<{ url: string; init: RequestInit }> = []
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen.push({ url, init })
      return new Response(
        reply(
          event("SUMMARY:Later", "DTSTART:20261202T180000Z", "DTEND:20261202T190000Z"),
          event("SUMMARY:Holiday", "DTSTART;VALUE=DATE:20261201", "DTEND;VALUE=DATE:20261202"),
          event("SUMMARY:Sooner", "DTSTART:20261201T170000Z", "DTEND:20261201T173000Z"),
        ),
        { status: 207 },
      )
    }) as unknown as typeof fetch
    const meeting = await nextMeeting(settings, NOW, 7, fetchFn)
    // Under way (it started at 17:00) still counts; the all-day holiday is not a meeting.
    expect(meeting?.title).toBe("Sooner")
    expect(meeting).not.toHaveProperty("allDay")
    expect(seen).toHaveLength(1)
    expect(seen[0]!.url).toBe(settings.url)
    expect(seen[0]!.init.method).toBe("REPORT")
    const headers = seen[0]!.init.headers as Record<string, string>
    expect(headers.Authorization).toBe(
      `Basic ${Buffer.from("me@example.com:s3cret").toString("base64")}`,
    )
    expect(String(seen[0]!.init.body)).toContain(
      '<c:time-range start="20261201T170000Z" end="20261208T170000Z"/>',
    )
  })

  test("is null when no calendar is set up, and a refusal is an error", async () => {
    expect(await nextMeeting({ url: "", user: "", password: "" }, NOW)).toBeNull()
    process.env.TEST_CALDAV_PASSWORD = "s3cret"
    const refused = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch
    await expect(nextMeeting(settings, NOW, 7, refused)).rejects.toThrow(
      "the calendar answered 401",
    )
  })
})

describe("the calendar's actions", () => {
  const meeting = {
    title: "Sync",
    start: "2026-12-01T18:00:00.000Z",
    end: null,
    location: null,
    link: null,
    description: null,
  }
  const set: CalendarSettings = {
    url: "https://dav.example/cal/me/default/",
    user: "me@example.com",
    password: "env:CALDAV_PASSWORD",
  }
  const named = (actions: ReturnType<typeof calendarActions>, name: string) =>
    actions.find((one) => one.name === name)!.run as (input?: unknown) => Promise<unknown>
  const kept = (initial: CalendarSettings) => {
    let settings = initial
    return {
      settings: async () => settings,
      save: async (next: CalendarSettings) => (settings = next),
    }
  }

  test("are kept in the database, the password in its secrets and never answered", async () => {
    const db = await memoryStore()
    const actions = calendarActions({
      settings: () => readCalendar(db),
      save: (next) => writeCalendar(db, next),
    })
    expect(await named(actions, "get_calendar")()).toEqual({
      url: "",
      user: "",
      passwordSet: false,
    })
    const answered = await named(
      actions,
      "set_calendar",
    )({
      url: " https://dav.example/cal/me/default/ ",
      user: " me@example.com ",
      password: " s3cret pass ",
    })
    expect(answered).toEqual({
      url: "https://dav.example/cal/me/default/",
      user: "me@example.com",
      passwordSet: true,
    })
    expect(JSON.stringify(answered)).not.toContain("s3cret")
    // The password as typed, in the secrets table; the settings row has no trace of it.
    expect((await readCalendar(db)).password).toBe(" s3cret pass ")
    const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = 'calendar'")
    expect(row?.value).not.toContain("s3cret")
    expect(
      (
        await db.get<{ value: string }>(
          "SELECT value FROM secrets WHERE name = 'calendar_password'",
        )
      )?.value,
    ).toBe(" s3cret pass ")
    // What is not given stays; "" clears.
    await named(actions, "set_calendar")({ user: "you@example.com" })
    expect((await readCalendar(db)).password).toBe(" s3cret pass ")
    await named(actions, "set_calendar")({ password: "" })
    expect(await named(actions, "get_calendar")()).toMatchObject({ passwordSet: false })
    expect(await db.all("SELECT 1 FROM secrets")).toEqual([])
    await db.close()
  })

  test("refuse an address that is not https, and read a password given as a reference", async () => {
    const actions = calendarActions(kept(set))
    await expect(
      named(actions, "set_calendar")({ url: "http://dav.example/cal/" }),
    ).rejects.toThrow("https")
    expect(
      await named(actions, "set_calendar")({ url: "http://127.0.0.1:8399/cal/" }),
    ).toMatchObject({ url: "http://127.0.0.1:8399/cal/" })
    process.env.TEST_CALDAV_PASSWORD = "from-env"
    let sent = ""
    const fetchFn = (async (_url: string, init: RequestInit) => {
      sent = (init.headers as Record<string, string>).Authorization ?? ""
      return new Response('<d:multistatus xmlns:d="DAV:"/>', { status: 207 })
    }) as unknown as typeof fetch
    await nextMeeting({ ...set, password: "env:TEST_CALDAV_PASSWORD" }, NOW, 7, fetchFn)
    expect(sent).toBe(`Basic ${Buffer.from("me@example.com:from-env").toString("base64")}`)
    await nextMeeting({ ...set, password: "plain one" }, NOW, 7, fetchFn)
    expect(sent).toBe(`Basic ${Buffer.from("me@example.com:plain one").toString("base64")}`)
  })

  test("the next meeting is a 404 with no calendar set up", async () => {
    const actions = calendarActions({ ...kept({ ...set, url: "" }), read: async () => meeting })
    await expect(named(actions, "get_next_meeting")()).rejects.toMatchObject({ status: 404 })
  })

  test("the calendar is read at most once a minute, a failure included; a change reads it afresh", async () => {
    let now = NOW
    let reads = 0
    let fail = false
    const actions = calendarActions({
      ...kept(set),
      read: async () => {
        reads++
        if (fail) throw new Error("the calendar answered 503")
        return meeting
      },
      clock: () => now,
    })
    const next = named(actions, "get_next_meeting")
    expect(await next()).toEqual({ meeting })
    now += 59_000
    expect(await next()).toEqual({ meeting })
    expect(reads).toBe(1)
    now += 2_000
    fail = true
    await expect(next()).rejects.toMatchObject({
      status: 502,
      message: "the calendar could not be read: the calendar answered 503",
    })
    await expect(next()).rejects.toMatchObject({ status: 502 })
    expect(reads).toBe(2)
    fail = false
    await named(actions, "set_calendar")({ user: "you@example.com" })
    expect(await next()).toEqual({ meeting })
    expect(reads).toBe(3)
  })

  test("a password reference that does not resolve says so, never more", async () => {
    const actions = calendarActions({
      ...kept(set),
      read: async () => {
        throw new SecretError("env:NOPE is not set")
      },
    })
    await expect(named(actions, "get_next_meeting")()).rejects.toMatchObject({
      message: "the calendar's password: env:NOPE is not set",
    })
  })
})
