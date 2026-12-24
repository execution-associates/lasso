// The capture line, read as the server reads it (`#where fri ! @bot @me
// after <words>`), for the chips under the field as it is typed. The
// server's reading is the truth; this is a preview of it, and where it
// cannot be sure it says less, never a guess.
import type { AreaView, PlanSnapshot, ProjectView, TaskView } from "@throne/protocol"
import { addDays, weekdayOf } from "./days.ts"
import { isOpen, projectName } from "./lens.ts"

const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]
const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
const weekday = /^(sun(day)?|mon(day)?|tue(sday)?|wed(nesday)?|thu(rsday)?|fri(day)?|sat(urday)?)$/i

const nextWeekday = (today: string, name: string): string =>
  addDays(today, (weekdays.indexOf(name.slice(0, 3)) - weekdayOf(today) + 7) % 7 || 7)

/** A spoken day as a calendar day; null when it is not one. */
export const dayOf = (raw: string, today: string): string | null => {
  const day = raw.trim().toLowerCase()
  if (day === "today") return today
  if (day === "tomorrow") return addDays(today, 1)
  if (day === "next week") return nextWeekday(today, "mon")
  if (weekday.test(day)) return nextWeekday(today, day)
  if (/^\d{4}-\d\d-\d\d$/.test(day)) return addDays(day, 0) === day ? day : null
  const match = /^([a-z]+) (\d{1,2})(?:st|nd|rd|th)?$/.exec(day)
  if (match) {
    const m = months.indexOf(day.slice(0, 3)) + 1
    if (m === 0) return null
    const suffix = `-${String(m).padStart(2, "0")}-${String(match[2]).padStart(2, "0")}`
    const result = `${Number(today.slice(0, 4)) + Number(suffix < today.slice(4))}${suffix}`
    return addDays(result, 0) === result ? result : null
  }
  return null
}

const dayWords =
  /\b(?:due\s+)?(today|tomorrow|next week|sun(?:day)?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?) \d{1,2}(?:st|nd|rd|th)?|\d{4}-\d\d-\d\d)\b/i

/** The line's parts: the title, and what each marker said. */
export interface Captured {
  readonly title: string
  readonly where: string | undefined
  readonly after: string | undefined
  readonly owner: string | null
  readonly me: boolean
  readonly starred: boolean
  readonly due: string | null
}

export const parseCapture = (text: string, today: string): Captured => {
  let owner: string | null = null
  let me = false
  let starred = false
  let due: string | null = null
  const rest = text
    .replace(/(?:^|\s)@([\w.-]+)/g, (_, name: string) => {
      if (name === "me") me = true
      else owner = name
      return " "
    })
    .replace(/!(?=\s|$)/g, () => {
      starred = true
      return " "
    })
    .replace(dayWords, (whole: string, day: string) => {
      const got = dayOf(day, today)
      if (got === null) return whole
      due = got
      return " "
    })
  const parts = rest.split(/(\s+after\s+|(?:^|\s)#)/i)
  let where: string | undefined
  let after: string | undefined
  for (let i = 1; i < parts.length; i += 2) {
    if (parts[i]?.includes("#")) where = parts[i + 1]?.trim()
    else after = parts[i + 1]?.trim()
  }
  return {
    title: parts[0]?.trim().replace(/\s+/g, " ") ?? "",
    where,
    after,
    owner,
    me,
    starred,
    due,
  }
}

const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
const contains = (hay: string, needle: string) =>
  normalize(needle) !== "" && ` ${normalize(hay)} `.includes(` ${normalize(needle)} `)
const matchesAll = (name: string, q: string) =>
  normalize(q)
    .split(" ")
    .every((word) => contains(name, word))

/** The one of several, or nothing when there are none or more than one. */
const only = <A>(values: ReadonlyArray<A>): A | undefined =>
  values.length === 1 ? values[0] : undefined

/**
 * Where `#where` (or, with none, the page it was typed on) puts the task:
 * an area by its name or an alias, else a project by its area's name and its
 * own words. Null for each part it cannot be sure of; `ambiguous` when the
 * words name more than one.
 */
export const placeOf = (
  plan: PlanSnapshot,
  where: string | undefined,
  context: { readonly areaId: string | null; readonly projectId: string | null },
): {
  readonly area: AreaView | null
  readonly project: ProjectView | null
  readonly ambiguous: boolean
  readonly unknown: boolean
} => {
  const none = { area: null, project: null, ambiguous: false, unknown: false }
  if (where === undefined || where.trim() === "") {
    const project = plan.projects.find((one) => one.id === context.projectId) ?? null
    const area = plan.areas.find((one) => one.id === (project?.areaId ?? context.areaId)) ?? null
    return { ...none, area, project }
  }
  const areas = plan.areas.filter((one) => !one.archived)
  const names = (area: AreaView) => [area.name, ...area.aliases]
  const exact = areas.filter((area) =>
    names(area).some((name) => normalize(name) === normalize(where)),
  )
  if (exact.length > 1) return { ...none, ambiguous: true }
  if (exact.length === 1) return { ...none, area: exact[0]! }
  const active = plan.projects.filter(
    (project) => project.state === "active" && areas.some((area) => area.id === project.areaId),
  )
  const candidates = active.filter((project) => {
    const parent = areas.find((area) => area.id === project.areaId)!
    return (
      names(parent).some((name) => matchesAll(`${name} ${projectName(project)}`, where)) &&
      normalize(where)
        .split(" ")
        .some((word) => contains(projectName(project), word))
    )
  })
  if (candidates.length > 1) return { ...none, ambiguous: true }
  const project = only(candidates)
  if (project === undefined) return { ...none, unknown: true }
  return {
    ...none,
    project,
    area: plan.areas.find((area) => area.id === project.areaId) ?? null,
  }
}

/** The open task `after <words>` names, when exactly one matches. */
export const afterOf = (plan: PlanSnapshot, words: string | undefined): TaskView | null => {
  if (words === undefined || normalize(words) === "") return null
  return only(plan.tasks.filter((task) => isOpen(task) && matchesAll(task.title, words))) ?? null
}

/** The bot that will carry it: the one named, else the project's lead, else the area's. */
export const botOf = (
  captured: Captured,
  place: { readonly area: AreaView | null; readonly project: ProjectView | null },
): { readonly bot: string | null; readonly how: "named" | "project" | "area" | null } => {
  if (captured.owner !== null) return { bot: captured.owner, how: "named" }
  if (place.project?.lead) return { bot: place.project.lead, how: "project" }
  if (place.area?.lead) return { bot: place.area.lead, how: "area" }
  return { bot: null, how: null }
}
