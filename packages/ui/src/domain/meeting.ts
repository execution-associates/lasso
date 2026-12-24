// The next meeting as Now says it (the server reads it: calendar.ts). Every
// function takes `now`, so the words tick with the clock.
import type { Meeting } from "@throne/protocol"
import { clock, when } from "./time.ts"

const minute = 60_000

const startOf = (meeting: Meeting) => Date.parse(meeting.start)
const endOf = (meeting: Meeting) =>
  meeting.end === null ? Date.parse(meeting.start) : Date.parse(meeting.end)

/** The meeting while it is still to come or under way; null once it has ended. */
export const upcoming = (now: number, meeting: Meeting | null): Meeting | null =>
  meeting !== null && (now < startOf(meeting) || now < endOf(meeting)) ? meeting : null

/** Whether it is under way, or starts within a quarter of an hour: Now marks it. */
export const isSoon = (now: number, meeting: Meeting): boolean =>
  startOf(meeting) - now < 15 * minute && now < Math.max(startOf(meeting), endOf(meeting))

/** When, in the fewest words: `Now`, `in 25m`, `16:00` today, `Tomorrow 09:30`, `Monday 08:30`. */
export const meetingWhen = (now: number, meeting: Meeting): string => {
  const start = startOf(meeting)
  if (start <= now) return "Now"
  if (start - now < 60 * minute) return `in ${Math.max(1, Math.ceil((start - now) / minute))}m`
  const at = when(now, start)
  return at.startsWith("Today ") ? at.slice("Today ".length) : at
}

/** Its span, for the details: `Today 10:45–11:00`, or the start alone when it has no end. */
export const meetingSpan = (now: number, meeting: Meeting): string => {
  const start = when(now, startOf(meeting))
  if (meeting.end === null || endOf(meeting) <= startOf(meeting)) return start
  const sameDay =
    new Date(endOf(meeting)).toDateString() === new Date(startOf(meeting)).toDateString()
  return `${start}–${sameDay ? clock(endOf(meeting)) : when(now, endOf(meeting))}`
}

/** Text cut into its plain runs and its web links, so the links can be drawn as links. */
export const linkPieces = (
  text: string,
): ReadonlyArray<{ readonly text: string; readonly link: boolean }> =>
  text.split(/(https?:\/\/[^\s<>"']+)/).flatMap((piece, index) => {
    if (index % 2 === 0) return piece === "" ? [] : [{ text: piece, link: false }]
    // A sentence's last mark is not the link's.
    const link = piece.replace(/[).,;:!?]+$/, "")
    const rest = piece.slice(link.length)
    return [{ text: link, link: true }, ...(rest === "" ? [] : [{ text: rest, link: false }])]
  })

/** Where its link goes, for the Join button: `meet.google.com`. */
export const linkHost = (link: string): string => {
  try {
    return new URL(link).host.replace(/^www\./, "")
  } catch {
    return link
  }
}
