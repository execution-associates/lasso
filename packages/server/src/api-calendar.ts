// The calendar Now shows its next meeting from (calendar.ts) as actions:
// Settings › Connections › Calendar's settings, and the next meeting. Now asks every few
// seconds; the calendar is read at most once a minute, a failure included, so
// a calendar that is down or refuses the login is not asked again and again.
// A change to the settings reads it afresh. The password is taken, kept in
// throne's secrets and used; no action ever returns it.
import type { Meeting } from "@throne/protocol"
import { Schema } from "effect"
import { action, ActionError, type ThroneAction } from "./actions.ts"
import { type CalendarSettings, calendarSet, calendarUrl, nextMeeting } from "./calendar.ts"
import { SecretError } from "./secrets.ts"

const S = Schema
const optional = Schema.optionalKey
const freshMs = 60_000

export interface CalendarDeps {
  readonly settings: () => Promise<CalendarSettings>
  readonly save: (settings: CalendarSettings) => Promise<CalendarSettings>
  readonly read?: (settings: CalendarSettings, now: number) => Promise<Meeting | null>
  readonly clock?: () => number
}

type Kept = { readonly at: number } & (
  | { readonly meeting: Meeting | null }
  | { readonly error: string }
)

/** The settings as an action answers them: whether a password is saved, never the password. */
const shown = ({ url, user, password }: CalendarSettings) => ({
  url,
  user,
  passwordSet: password !== "",
})

export function calendarActions(deps: CalendarDeps): ReadonlyArray<ThroneAction> {
  const read = deps.read ?? ((settings, now) => nextMeeting(settings, now))
  const clock = deps.clock ?? Date.now
  let kept: Kept | undefined
  let reading: Promise<Kept> | undefined
  const fresh = async (settings: CalendarSettings): Promise<Kept> => {
    const now = clock()
    if (kept && now - kept.at < freshMs) return kept
    // Two pages asking at once share one read.
    reading ??= read(settings, now)
      .then(
        (meeting): Kept => ({ at: now, meeting }),
        (error: unknown): Kept => ({
          at: now,
          // A reference that does not resolve says which; anything else, only that it failed.
          error:
            error instanceof SecretError
              ? `the calendar's password: ${error.message}`
              : `the calendar could not be read: ${error instanceof Error ? error.message : String(error)}`,
        }),
      )
      .finally(() => {
        reading = undefined
      })
    kept = await reading
    return kept
  }
  return [
    action({
      name: "get_calendar",
      description:
        "The calendar Now shows the next meeting from: its CalDAV collection URL, the login name, and whether a password is saved (passwordSet). The password itself is never returned.",
      method: "GET",
      path: "calendar",
      run: async () => shown(await deps.settings()),
    }),
    action({
      name: "set_calendar",
      description:
        'Set up the calendar Now shows the next meeting from; what is not given stays, "" clears. url: the CalDAV calendar collection (https, e.g. https://mail.example.com/dav/cal/me@example.com/default/). user: the login name. password: the password (an app password is best), kept in throne\'s secrets and never returned; an op://vault/item/field or env:NAME reference in its place is read when it is used. Answers what get_calendar does.',
      method: "PUT",
      path: "calendar",
      input: S.Struct({
        url: optional(S.String),
        user: optional(S.String),
        password: optional(S.String),
      }),
      run: async ({ url, user, password }) => {
        const current = await deps.settings()
        const address = url === undefined ? current.url : url.trim() === "" ? "" : calendarUrl(url)
        if (address === null) throw new ActionError("url is the calendar's https address")
        kept = undefined
        return shown(
          await deps.save({
            url: address,
            user: user === undefined ? current.user : user.trim(),
            // Kept as typed: a password's spaces may be its own.
            password:
              password === undefined ? current.password : password.trim() === "" ? "" : password,
          }),
        )
      },
    }),
    action({
      name: "get_next_meeting",
      description:
        "The person's next meeting, from the calendar set up in Settings › Connections › Calendar (get_calendar): the first in the next 7 days that has not ended, so one under way counts. Its title, start and end (ISO instants), location, link (the first web link the event names, usually where to join) and description. All-day events, cancelled ones and ones the person declined are left out. meeting is null when nothing is coming; 404 when no calendar is set up. Read at most once a minute.",
      method: "GET",
      path: "calendar/next",
      run: async () => {
        const settings = await deps.settings()
        if (!calendarSet(settings)) throw new ActionError("no calendar is set up", 404)
        const got = await fresh(settings)
        if ("error" in got) throw new ActionError(got.error, 502)
        return { meeting: got.meeting }
      },
    }),
  ]
}
