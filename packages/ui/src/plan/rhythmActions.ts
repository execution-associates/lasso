// What a rhythm row offers past its circle: its right-click menu (today's
// hit, a past day's, edit, pause, archive, a message about it, its link)
// and the past days of its strip that a click can mark kept or not. Pure,
// so the rules are tested apart from the views; the App draws the menu and
// acts on it, wherever the row is (an area, the Tasks lens, Now, the review).
import type { RhythmView } from "@throne/protocol"
import type { MenuGrid, MenuGridCell, MenuItem } from "../shell/Menu.ts"
import { addDays, shortDate } from "./days.ts"
import { mondayOf } from "./rhythms.ts"
import type { Carrier } from "./taskActions.ts"

/** Which page of the menu is showing: its root, or the past days to mark. */
export type RhythmMenuPage = "root" | "days"

export const rhythmMenuPages: ReadonlyArray<RhythmMenuPage> = ["root", "days"]

/** How many days back a past hit can be marked: the strip's 14, today aside. */
const pastSpan = 13

/** A past day as the menu and the strip offer it: kept or not. */
export interface PastDay {
  readonly day: string
  readonly kept: boolean
}

/**
 * The past days a hit can be marked or taken back on, newest first: the
 * days its strip counts (a kept day, or a missed one), never one before it
 * began or while it was paused. A weekly rhythm counts any day of its weeks,
 * so every past day since it began is offered while it is not paused.
 */
export const pastDaysOf = (
  rhythm: RhythmView,
  today: string,
  began: string,
): ReadonlyArray<PastDay> => {
  const states = new Map(rhythm.days.map((one) => [one.day, one.state]))
  const weekly = rhythm.cadence.kind === "weekly"
  return Array.from({ length: pastSpan }, (_, index) => addDays(today, -(index + 1))).flatMap(
    (day): ReadonlyArray<PastDay> => {
      const state = states.get(day) ?? "off"
      if (state === "hit") return [{ day, kept: true }]
      if (state === "miss") return [{ day, kept: false }]
      if (weekly && state === "off" && !rhythm.paused && day >= began) return [{ day, kept: false }]
      return []
    },
  )
}

/** A strip cell a click marks: a past day it counts, kept or not; null for any other. */
export const pastCellOf = (
  rhythm: RhythmView,
  day: string | null,
  today: string,
  began: string,
): PastDay | null =>
  day === null || day >= today
    ? null
    : (pastDaysOf(rhythm, today, began).find((one) => one.day === day) ?? null)

/** A past cell's words for a reader: what it is, and what a click does. */
export const pastCellLabel = (past: PastDay): string =>
  `${shortDate(past.day)}: ${past.kept ? "kept. Mark not kept" : "not kept. Mark kept"}`

/** The weekdays over a past-day calendar's columns, Monday first. */
const weekLetters = ["M", "T", "W", "T", "F", "S", "S"]

/**
 * The "Log a past day…" page as a calendar: last week and this one, Monday
 * to Sunday. A day it counts is kept ● or missed ○ and a click flips it;
 * today, ringed, logs or takes back today's hit; a day before it began,
 * paused or off is dimmed, and a day to come is empty, neither one marked.
 */
export const pastGridOf = (rhythm: RhythmView, today: string, began: string): MenuGrid => {
  const past = new Map(pastDaysOf(rhythm, today, began).map((one) => [one.day, one.kept]))
  const start = addDays(mondayOf(today), -7)
  const cell = (day: string): MenuGridCell => {
    const text = String(Number(day.slice(8)))
    const date = shortDate(day)
    if (day > today)
      return {
        key: day,
        text,
        mark: "future",
        today: false,
        choice: null,
        label: `${date}: still to come`,
      }
    if (day === today) {
      const loggable = loggableToday(rhythm)
      const mark = rhythm.doneToday ? "kept" : loggable ? "open" : "off"
      return {
        key: day,
        text,
        mark,
        today: true,
        choice: rhythm.doneToday ? "unlog" : loggable ? "log" : null,
        label: rhythm.doneToday
          ? `${date}, today: kept. Take back`
          : loggable
            ? `${date}, today: not yet kept. Log it`
            : `${date}, today: not a day it counts`,
      }
    }
    const kept = past.get(day)
    if (kept === undefined)
      return {
        key: day,
        text,
        mark: "off",
        today: false,
        choice: null,
        label: `${date}: not a day it counts`,
      }
    return {
      key: day,
      text,
      mark: kept ? "kept" : "missed",
      today: false,
      choice: `day:${day}`,
      label: `${date}: ${kept ? "kept. Take back" : "not kept. Mark kept"}`,
    }
  }
  return {
    title: `${rhythm.name} · past 2 weeks`,
    back: "page:root",
    columns: weekLetters,
    rows: [0, 7].map((week) =>
      Array.from({ length: 7 }, (_, index) => cell(addDays(start, week + index))),
    ),
  }
}

/** A past-day calendar has a day a click marks: one before today. */
const markablePast = (grid: MenuGrid): boolean =>
  grid.rows.some((row) => row.some((cell) => cell.choice?.startsWith("day:") === true))

/** Today's hit can be logged, or taken back: a day it counts, or one already kept. */
export const loggableToday = (rhythm: RhythmView): boolean =>
  rhythm.doneToday || (rhythm.dueToday && !rhythm.paused)

export interface RhythmMenuInput {
  readonly rhythm: RhythmView
  readonly page: RhythmMenuPage
  /** Who keeps it, while that bot or agent is live: "Message …" goes to it. */
  readonly carrier: Carrier | null
  readonly today: string
  /** The day it began, in Plan's time zone. */
  readonly began: string
}

const item = (id: string, label: string, more: Partial<MenuItem> = {}): MenuItem => ({
  id,
  label,
  danger: false,
  ...more,
})

/**
 * The items of a rhythm's menu: the messages first (its carrier's while it
 * is live, and Duet's), then today's hit and a past day's, Edit, Pause or
 * Resume, its link, and Archive. The "days" page has no items: it is its
 * calendar, `pastGridOf`.
 */
export const rhythmMenuItems = (input: RhythmMenuInput): ReadonlyArray<MenuItem> => {
  const { rhythm } = input
  if (input.page === "days") return []
  const today = loggableToday(rhythm)
    ? [
        rhythm.doneToday
          ? item("unlog", "Take back today", { apart: true })
          : item("log", "Log today", { apart: true }),
      ]
    : []
  const past = markablePast(pastGridOf(rhythm, input.today, input.began))
    ? [item("page:days", "Log a past day…", today.length === 0 ? { apart: true } : {})]
    : []
  return [
    ...(input.carrier === null
      ? []
      : [item("message:carrier", `Message ${input.carrier.label}…`, { icon: "prompt" as const })]),
    item("message:duet", "Message Duet…", { icon: "prompt" as const }),
    ...today,
    ...past,
    item("edit", "Edit…", today.length === 0 && past.length === 0 ? { apart: true } : {}),
    rhythm.paused ? item("resume", "Resume") : item("pause", "Pause"),
    item("copy", "Copy link", { apart: true }),
    item("archive", "Archive", { danger: true, apart: true }),
  ]
}

/** What a menu item does, from its id. */
export type RhythmMenuChoice =
  | { readonly kind: "page"; readonly page: RhythmMenuPage }
  | { readonly kind: "hit"; readonly day: string | null; readonly on: boolean | null }
  | { readonly kind: "message"; readonly to: "carrier" | "duet" }
  | {
      readonly kind: "change"
      readonly change: { readonly paused?: boolean; readonly archived?: boolean }
    }
  | { readonly kind: "edit" | "copy" }

/**
 * A menu item's choice. A day's item toggles that day (`on` null: the
 * menu's check says which way); Log and Take back are today's.
 */
export const rhythmMenuChoice = (id: string): RhythmMenuChoice | null => {
  const [head = "", rest = ""] = id.split(/:(.*)/s)
  switch (head) {
    case "page":
      return rhythmMenuPages.includes(rest as RhythmMenuPage)
        ? { kind: "page", page: rest as RhythmMenuPage }
        : null
    case "log":
      return { kind: "hit", day: null, on: true }
    case "unlog":
      return { kind: "hit", day: null, on: false }
    case "day":
      return /^\d{4}-\d{2}-\d{2}$/.test(rest) ? { kind: "hit", day: rest, on: null } : null
    case "message":
      return rest === "carrier" || rest === "duet" ? { kind: "message", to: rest } : null
    case "pause":
    case "resume":
      return { kind: "change", change: { paused: head === "pause" } }
    case "archive":
      return { kind: "change", change: { archived: true } }
    case "edit":
    case "copy":
      return { kind: head }
    default:
      return null
  }
}

/** The notice's words for a past day marked: "Duolingo: Dec 12 kept." */
export const pastHitWords = (rhythm: RhythmView, day: string, on: boolean): string =>
  `${rhythm.name}: ${shortDate(day)} ${on ? "kept" : "not kept"}.`

/** The line a message about a rhythm starts with: what, how often, and where to find it. */
export const messageAboutRhythm = (rhythm: RhythmView, link: string): string =>
  `About the rhythm "${rhythm.name}" (${rhythm.every}), id ${rhythm.id}: ${link}\n\n`
