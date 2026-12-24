import { DateTime } from "effect"
import type { Area, Project, Task } from "../../protocol/src/plan.ts"
import { ActionError } from "./actions.ts"

const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]
const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
const weekday = /^(sun(day)?|mon(day)?|tue(sday)?|wed(nesday)?|thu(rsday)?|fri(day)?|sat(urday)?)$/i
export const dayMs = 86400000
const serverZone = Intl.DateTimeFormat().resolvedOptions().timeZone
export const planTimeZone = () => process.env.THRONE_PLAN_TIME_ZONE || serverZone
let calendar = new Intl.DateTimeFormat("sv-SE")
let calendarZone = serverZone
export function localDay(now: number) {
  const timeZone = planTimeZone()
  if (timeZone !== calendarZone) {
    calendar = new Intl.DateTimeFormat("sv-SE", { timeZone })
    calendarZone = timeZone
  }
  return calendar.format(now)
}
export const midnight = (day: string) =>
  DateTime.toEpochMillis(
    DateTime.makeZonedUnsafe(Date.parse(day), {
      timeZone: planTimeZone(),
      adjustForTimeZone: true,
    }),
  )
export const monday = (today: string) => plus(today, -((new Date(today).getUTCDay() + 6) % 7))
export function plus(day: string, days: number) {
  const date = new Date(Date.parse(day) + days * dayMs)
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() > 9999)
    throw new ActionError("Day out of range")
  return date.toISOString().slice(0, 10)
}
function nextWeekday(day: string, name: string) {
  return plus(day, (weekdays.indexOf(name.slice(0, 3)) - new Date(day).getUTCDay() + 7) % 7 || 7)
}
export function dateOf(raw: string, today: string) {
  const day = raw.trim().toLowerCase()
  if (day === "today") return today
  if (day === "tomorrow") return plus(today, 1)
  if (day === "next week") return nextWeekday(today, "mon")
  if (weekday.test(day)) return nextWeekday(today, day)
  if (/^\d{4}-\d\d-\d\d$/.test(day) && plus(day, 0) === day) return day
  const match = /^([a-z]+) (\d{1,2})(?:st|nd|rd|th)?$/.exec(day)
  if (match) {
    const m = months.indexOf(day.slice(0, 3)) + 1
    const suffix = `-${String(m).padStart(2, "0")}-${String(match[2]).padStart(2, "0")}`
    const result = Number(today.slice(0, 4)) + Number(suffix < today.slice(4)) + suffix
    if (m && plus(result, 0) === result) return result
  }
  throw new ActionError(`Unrecognized day: ${raw}`)
}
export function nextRepeat(raw: string, day: string) {
  const rule = raw.trim().toLowerCase()
  if (rule.startsWith("every ") && weekday.test(rule.slice(6)))
    return nextWeekday(day, rule.slice(6))
  const step = /^every ([1-9]\d{0,3}) (day|week|month)s?$/.exec(rule)
  const monthly = /^monthly on the ([1-9]|[12]\d|3[01])(?:st|nd|rd|th)?$/.exec(rule)
  if (!step && !monthly)
    throw new ActionError("Use every Friday, every N days/weeks/months or monthly on the 1st")
  if (step && step[2] !== "month") return plus(day, Number(step[1]) * (step[2] === "week" ? 7 : 1))
  const date = new Date(day)
  const wanted = monthly ? Number(monthly[1]) : date.getUTCDate()
  date.setUTCMonth(date.getUTCMonth() + (step ? Number(step[1]) : 0) + 1, 0)
  date.setUTCDate(Math.min(wanted, date.getUTCDate()))
  if (date.getUTCFullYear() > 9999) throw new ActionError("Day out of range")
  const result = date.toISOString().slice(0, 10)
  if (result > day) return result
  date.setUTCMonth(date.getUTCMonth() + 2, 0)
  date.setUTCDate(Math.min(wanted, date.getUTCDate()))
  return date.toISOString().slice(0, 10)
}
export function capture(text: string, today: string, tasks?: readonly Task[]) {
  let owner: string | null = null,
    me = false,
    starred = false,
    due: string | null = null
  const rest = text
    .replace(
      /\b(?:due\s+)?(today|tomorrow|next week|sun(?:day)?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?) \d{1,2}(?:st|nd|rd|th)?|\d{4}-\d\d-\d\d)\b/gi,
      (raw: string, day: string, offset: number) => {
        // A day in prose ("Plan the sat launch") is part of the title. A
        // trailing day may be followed by capture flags rather than prose.
        if (due !== null) return raw
        const before = text.slice(0, offset),
          tail = text.slice(offset + raw.length)
        const marked =
          /(?:^|\s)@\S+\s+$|!\s+$/.test(before) ||
          /(?:^|\s)#\S+[^#!@]*\s$/i.test(before.split(/\s+after\s+/i).at(-1) ?? "")
        if (!marked && !/^(?:\s*@[-.\w]+|\s*!)*\s*$/.test(tail)) return raw
        due = dateOf(day, today)
        return " "
      },
    )
    .replace(/(?:^|\s)@([\w.-]+)/g, (_, name: string) => {
      if (name === "me") me = true
      else owner = name
      return " "
    })
    .replace(/!(?=\s|$)/g, () => {
      starred = true
      return " "
    })
  const parts = rest.split(/(\s+after\s+|(?:^|\s)#)/i)
  let title = parts[0] ?? ""
  let where: string | undefined, after: string | undefined
  for (let i = 1; i < parts.length; i += 2) {
    if (parts[i]?.includes("#")) where = parts[i + 1]?.trim()
    else {
      const words = parts[i + 1]?.trim() ?? ""
      // Only inferred dependencies are optional. Ambiguous phrases still ask
      // which task, and an explicit after field always requires a match.
      if (tasks && !matchingTask(tasks.filter(open), words)) title += parts[i] + words
      else after = words
    }
  }
  return {
    title: title.trim().replace(/\s+/g, " "),
    where,
    after,
    owner,
    me,
    starred,
    due: due as string | null,
  }
}
const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
const contains = (hay: string, needle: string) =>
  !!normalize(needle) && ` ${normalize(hay)} `.includes(` ${normalize(needle)} `)
const matches = (name: string, q: string) =>
  normalize(q)
    .split(" ")
    .every((word) => contains(name, word))
function unique<T extends { id: string }>(values: readonly T[], label: (t: T) => string) {
  if (values.length > 1)
    throw new ActionError(`Which one? ${values.map((v) => `${label(v)} (${v.id})`).join(" or ")}`)
  return values[0]
}
export const open = (task: Task) => task.status === "todo" || task.status === "in_progress"
function matchingTask<T extends Task>(tasks: readonly T[], query: string) {
  return (
    tasks.find((t) => t.id === query) ??
    unique(
      tasks.filter((t) => open(t) && matches(t.title, query)),
      (t) => t.title,
    )
  )
}
export function findTask<T extends Task>(tasks: readonly T[], query: string) {
  const task = matchingTask(tasks, query)
  if (!task) throw new ActionError(`No matching task: ${query}`, 404)
  return task
}
export const projectName = (p: Project) => (p.client ? `${p.client} · ${p.name}` : p.name)
const areaNames = (a: Area) => [a.name, ...a.aliases]
export const matchingAreas = (areas: readonly Area[], query: string) =>
  areas.filter((a) => !a.archived && areaNames(a).some((n) => normalize(n) === normalize(query)))
export function locate(
  { areas, projects }: { areas: readonly Area[]; projects: readonly Project[] },
  where?: string,
  title = "",
  context?: string,
) {
  const q = where ?? context
  const label = (p: Project) => `${areas.find((a) => a.id === p.areaId)?.name} › ${projectName(p)}`
  let project = projects.find((p) => p.id === q)
  let area = areas.find((a) => a.id === q)
  const active = projects.filter(
    (p) => p.state === "active" && areas.some((a) => a.id === p.areaId && !a.archived),
  )
  if (!project && !area) {
    const candidates = q
      ? matchingAreas(areas, q)
      : areas.filter((a) => !a.archived && areaNames(a).some((n) => contains(title, n)))
    // What was said must be sure or refused; a title's words only place it when one matches.
    if (!q && candidates.length > 1) return { areaId: null, projectId: null }
    area = q
      ? unique(candidates, (a) => a.name)
      : candidates.length === 1
        ? candidates[0]
        : undefined
    if (q && !area)
      project = unique(
        active.filter((p) => {
          const parent = areas.find((a) => a.id === p.areaId)!
          return (
            areaNames(parent).some((n) => matches(`${n} ${projectName(p)}`, q)) &&
            normalize(q)
              .split(" ")
              .some((w) => contains(projectName(p), w))
          )
        }),
        label,
      )
    if (q && !area && !project) throw new ActionError(`No matching area or project: ${q}`, 404)
  }
  if (!project && title) {
    const scope = active.filter((p) => !area || p.areaId === area.id)
    const named = scope.filter((p) => contains(title, p.name))
    const guesses = named.length
      ? named
      : scope.filter((p) => p.client && contains(title, p.client))
    if (guesses.length === 1) project = guesses[0]
  }
  return { areaId: project?.areaId ?? area?.id ?? null, projectId: project?.id ?? null }
}
