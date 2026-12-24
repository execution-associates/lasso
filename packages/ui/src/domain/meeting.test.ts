import type { Meeting } from "@throne/protocol"
import { describe, expect, it } from "vitest"
import { isSoon, linkHost, linkPieces, meetingSpan, meetingWhen, upcoming } from "./meeting.ts"
import { clock } from "./time.ts"

const at = (iso: string) => Date.parse(iso)
const meeting = (start: string, end: string | null = null): Meeting => ({
  title: "Sync",
  start,
  end,
  location: null,
  link: null,
  description: null,
})

describe("the next meeting's words", () => {
  const sync = meeting("2026-12-01T18:45:00.000Z", "2026-12-01T19:00:00.000Z")

  it("says how soon it starts, then that it is on", () => {
    expect(meetingWhen(at("2026-12-01T18:20:00Z"), sync)).toBe("in 25m")
    expect(meetingWhen(at("2026-12-01T18:44:30Z"), sync)).toBe("in 1m")
    expect(meetingWhen(at("2026-12-01T18:50:00Z"), sync)).toBe("Now")
  })

  it("further off, the time of day, or the day too", () => {
    const later = at("2026-12-01T18:45:00Z")
    const now = later - 5 * 3_600_000
    // The day it falls on depends on the browser's zone; the words follow it.
    const sameDay = new Date(now).toDateString() === new Date(later).toDateString()
    expect(meetingWhen(now, sync)).toBe(sameDay ? clock(later) : `Tomorrow ${clock(later)}`)
    expect(meetingWhen(later - 3 * 86_400_000, sync)).not.toMatch(/^(Today|in )/)
  })

  it("is shown until it ends, and marked from a quarter of an hour before", () => {
    expect(upcoming(at("2026-12-01T18:59:00Z"), sync)).toBe(sync)
    expect(upcoming(at("2026-12-01T19:00:00Z"), sync)).toBeNull()
    expect(upcoming(at("2026-12-01T18:00:00Z"), null)).toBeNull()
    expect(isSoon(at("2026-12-01T18:20:00Z"), sync)).toBe(false)
    expect(isSoon(at("2026-12-01T18:31:00Z"), sync)).toBe(true)
    expect(isSoon(at("2026-12-01T18:55:00Z"), sync)).toBe(true)
  })

  it("cuts a description into its text and its links", () => {
    expect(linkPieces("Join: https://meet.example/a-b. Or call.")).toEqual([
      { text: "Join: ", link: false },
      { text: "https://meet.example/a-b", link: true },
      { text: ".", link: false },
      { text: " Or call.", link: false },
    ])
    expect(linkPieces("no links")).toEqual([{ text: "no links", link: false }])
  })

  it("spans start to end, and names the link's host", () => {
    const now = at("2026-12-01T18:00:00Z")
    expect(meetingSpan(now, sync)).toMatch(new RegExp(`${clock(at(sync.end!))}$`))
    expect(meetingSpan(now, meeting(sync.start))).not.toContain("–")
    expect(linkHost("https://www.meet.google.com/xft-mmyr-ckw")).toBe("meet.google.com")
    expect(linkHost("not a link")).toBe("not a link")
  })
})
