// What a task row offers past its own click: picking several (the far-left
// box, x, shift- and ⌘-click), its right-click menu, and the line a message
// about it starts with. Pure, so the rules are tested apart from the views;
// the App keeps the selection, the menu and the composer, and acts on them.
import { leadYou, type TaskStatus, type TaskView } from "@throne/protocol"
import type { MenuItem } from "../shell/Menu.ts"
import type { TaskChange } from "./client.ts"
import { addDays } from "./days.ts"
import { statusWords } from "./lens.ts"

// ------------------------------------------------------------------ selection

/** The tasks picked to act on together, and the one a shift-click ranges from. */
export interface TaskSelection {
  readonly ids: ReadonlyArray<string>
  readonly anchor: string | null
}

export const noSelection: TaskSelection = { ids: [], anchor: null }

/** One task in or out; it becomes the anchor either way. */
export const toggleSelected = (selection: TaskSelection, id: string): TaskSelection => ({
  ids: selection.ids.includes(id)
    ? selection.ids.filter((one) => one !== id)
    : [...selection.ids, id],
  anchor: id,
})

/**
 * Every task from the anchor to this one, in the order the rows are drawn,
 * added to what is picked. With no anchor drawn on the page, only this one.
 */
export const selectRange = (
  selection: TaskSelection,
  order: ReadonlyArray<string>,
  id: string,
): TaskSelection => {
  const from = selection.anchor === null ? -1 : order.indexOf(selection.anchor)
  const to = order.indexOf(id)
  if (from < 0 || to < 0) return toggleSelected(selection, id)
  const span = order.slice(Math.min(from, to), Math.max(from, to) + 1)
  return {
    ids: [...selection.ids, ...span.filter((one) => !selection.ids.includes(one))],
    anchor: selection.anchor,
  }
}

/** The modifier keys a click carried. */
export interface Keys {
  readonly shift: boolean
  readonly meta: boolean
  readonly ctrl: boolean
}

/**
 * What a click on a row does to the selection: shift ranges, ⌘ or Ctrl
 * toggles; a plain click is not a pick (null), it opens the task.
 */
export const clickSelection = (
  selection: TaskSelection,
  order: ReadonlyArray<string>,
  id: string,
  keys: Keys,
): TaskSelection | null =>
  keys.shift
    ? selectRange(selection, order, id)
    : keys.meta || keys.ctrl
      ? toggleSelected(selection, id)
      : null

/** A click on the row's own box: shift still ranges, anything else toggles. */
export const boxSelection = (
  selection: TaskSelection,
  order: ReadonlyArray<string>,
  id: string,
  keys: Keys,
): TaskSelection => (keys.shift ? selectRange(selection, order, id) : toggleSelected(selection, id))

/** The picked tasks still on the page, in the order they are drawn. */
export const selectionIn = (
  selection: TaskSelection,
  order: ReadonlyArray<string>,
): TaskSelection => {
  const ids = order.filter((id) => selection.ids.includes(id))
  return ids.length === selection.ids.length ? selection : { ...selection, ids }
}

// ------------------------------------------------------------------ the menu

/** Who a task's "Message …" goes to: the agent working it, else its bot, when either is live. */
export interface Carrier {
  readonly kind: "agent" | "bot"
  /** The terminal a message is typed into. */
  readonly address: string
  /** As the menu names it: the agent's title or the bot's name. */
  readonly label: string
}

/** A live terminal, as the carrier rule needs it. */
export interface LiveAgent {
  readonly address: string
  readonly id: string
  readonly title: string
}

/** A bot, and its own session's terminal while it runs (null when it is stopped or held). */
export interface LiveBot {
  readonly name: string
  readonly terminal: string | null
}

/** The task's live carrier: the agent on it while its terminal is live, else its bot while it runs. */
export const carrierOf = (
  task: Pick<TaskView, "agent" | "carriedBy">,
  agents: ReadonlyArray<LiveAgent>,
  bots: ReadonlyArray<LiveBot>,
): Carrier | null => {
  const agent =
    task.agent === null
      ? undefined
      : agents.find((one) => one.address === task.agent || one.id === task.agent)
  if (agent !== undefined) return { kind: "agent", address: agent.address, label: agent.title }
  if (task.carriedBy === null || task.carriedBy === leadYou) return null
  const bot = bots.find((one) => one.name === task.carriedBy)
  return bot?.terminal != null ? { kind: "bot", address: bot.terminal, label: bot.name } : null
}

/** Which page of the menu is showing: its root, or one of its lists. */
export type TaskMenuPage = "root" | "status" | "due" | "area" | "bot"

export const taskMenuPages: ReadonlyArray<TaskMenuPage> = ["root", "status", "due", "area", "bot"]

export interface TaskMenuInput {
  /** The tasks it acts on: the one right-clicked, or every one picked. */
  readonly tasks: ReadonlyArray<TaskView>
  /** It acts on a selection (the message items are not offered). */
  readonly selection: boolean
  readonly page: TaskMenuPage
  readonly carrier: Carrier | null
  readonly today: string
  readonly areas: ReadonlyArray<{ readonly id: string; readonly name: string }>
  readonly bots: ReadonlyArray<string>
}

const item = (id: string, label: string, more: Partial<MenuItem> = {}): MenuItem => ({
  id,
  label,
  danger: false,
  ...more,
})

/** Monday after today: "next week" as a due day. */
export const nextMonday = (today: string): string => {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay()
  return addDays(today, (8 - weekday) % 7 || 7)
}

/** One value shared by every task, else undefined. */
const shared = <A>(tasks: ReadonlyArray<TaskView>, of: (task: TaskView) => A): A | undefined => {
  const first = tasks[0]
  if (first === undefined) return undefined
  const value = of(first)
  return tasks.every((one) => of(one) === value) ? value : undefined
}

const statusOrder: ReadonlyArray<TaskStatus> = ["todo", "in_progress", "done", "cancelled"]

/**
 * The items of a task's menu, or of a selection's. The message items come
 * first, only for one task: its carrier's when it is live, and Duet's.
 */
export const taskMenuItems = (input: TaskMenuInput): ReadonlyArray<MenuItem> => {
  const { tasks, page } = input
  if (tasks.length === 0) return []
  const one = !input.selection && tasks.length === 1 ? tasks[0]! : null
  switch (page) {
    case "status": {
      const now = shared(tasks, (task) => task.status)
      return statusOrder.map((status) =>
        item(`status:${status}`, statusWords[status], { checked: now === status }),
      )
    }
    case "due": {
      return [
        item(`due:${input.today}`, "Today"),
        item(`due:${addDays(input.today, 1)}`, "Tomorrow"),
        item(`due:${nextMonday(input.today)}`, "Next week"),
        item("pick-due", "Pick a day…"),
        ...(tasks.some((task) => task.due !== null)
          ? [item("due:", "No due day", { apart: true })]
          : []),
      ]
    }
    case "area": {
      const area = shared(tasks, (task) => task.areaId)
      return [
        ...input.areas.map((one) => item(`area:${one.id}`, one.name, { checked: area === one.id })),
        item("area:", "No area", { checked: area === null }),
      ]
    }
    case "bot": {
      const owner = shared(tasks, (task) => task.owner)
      return [
        item("bot:", "Its lead", { checked: owner === null }),
        ...input.bots.map((bot) => item(`bot:${bot}`, bot, { checked: owner === bot })),
      ]
    }
    case "root":
      break
  }
  const starred = tasks.every((task) => task.starred)
  const mine = tasks.every((task) => task.me)
  const open = tasks.some((task) => task.status !== "cancelled")
  return [
    ...(one === null
      ? []
      : [
          ...(input.carrier === null
            ? []
            : [
                item("message:carrier", `Message ${input.carrier.label}…`, {
                  icon: "prompt" as const,
                }),
              ]),
          item("message:duet", "Message Duet…", { icon: "prompt" as const }),
          item("open", "Open", { apart: true }),
        ]),
    item("page:status", "Status…"),
    item("page:due", "Due…"),
    starred ? item("unstar", "Unstar") : item("star", "Star"),
    mine ? item("unme", "Unmark me") : item("me", "Mark me"),
    item("page:area", "Move to area…"),
    item("page:bot", "Assign bot…"),
    ...(one === null
      ? [item("clear", "Clear selection", { apart: true })]
      : [item("copy", "Copy link", { apart: true }), item("select", "Select")]),
    ...(open
      ? [
          item(
            "cancel",
            one !== null || tasks.length === 1 ? "Cancel task" : `Cancel ${tasks.length} tasks`,
            {
              danger: true,
              apart: true,
            },
          ),
        ]
      : []),
  ]
}

/** What a menu item does, from its id. */
export type TaskMenuChoice =
  | { readonly kind: "page"; readonly page: TaskMenuPage }
  | { readonly kind: "change"; readonly change: TaskChange }
  | { readonly kind: "message"; readonly to: "carrier" | "duet" }
  | { readonly kind: "open" | "copy" | "select" | "clear" | "pick-due" }

export const taskMenuChoice = (id: string): TaskMenuChoice | null => {
  const [head = "", rest = ""] = id.split(/:(.*)/s)
  switch (head) {
    case "page":
      return taskMenuPages.includes(rest as TaskMenuPage)
        ? { kind: "page", page: rest as TaskMenuPage }
        : null
    case "status":
      return statusOrder.includes(rest as TaskStatus)
        ? { kind: "change", change: { status: rest as TaskStatus } }
        : null
    case "due":
      return { kind: "change", change: { due: rest === "" ? null : rest } }
    case "area":
      return {
        kind: "change",
        change: { areaId: rest === "" ? null : rest, projectId: null, milestoneId: null },
      }
    case "bot":
      return { kind: "change", change: { owner: rest === "" ? null : rest } }
    case "message":
      return rest === "carrier" || rest === "duet" ? { kind: "message", to: rest } : null
    case "star":
    case "unstar":
      return { kind: "change", change: { starred: head === "star" } }
    case "me":
    case "unme":
      return { kind: "change", change: { me: head === "me" } }
    case "cancel":
      return { kind: "change", change: { status: "cancelled" } }
    case "open":
    case "copy":
    case "select":
    case "clear":
    case "pick-due":
      return { kind: head }
    default:
      return null
  }
}

// ------------------------------------------------------------------ changes

/** What puts a task back as it was before a change: the same fields, at their old values. */
export const restoreOf = (task: TaskView, change: TaskChange): TaskChange => {
  const back: Record<string, unknown> = {}
  for (const key of Object.keys(change) as ReadonlyArray<keyof TaskChange>) {
    if (key in task) back[key] = task[key as keyof TaskView]
  }
  return back as TaskChange
}

/** A change with only what differs from the task: nothing when it is so already. */
export const changeFor = (task: TaskView, change: TaskChange): TaskChange => {
  const needed: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(change)) {
    if (task[key as keyof TaskView] !== value) needed[key] = value
  }
  return needed as TaskChange
}

/** The notice's words for a change to `n` tasks. */
export const changedWords = (tasks: ReadonlyArray<TaskView>, change: TaskChange): string => {
  const what = tasks.length === 1 ? (tasks[0]?.title ?? "the task") : `${tasks.length} tasks`
  if (change.status === "done") return `Done: ${what}.`
  if (change.status === "cancelled") return `Cancelled ${what}.`
  if (change.status !== undefined) return `${what}: ${statusWords[change.status].toLowerCase()}.`
  if (change.starred !== undefined) return `${change.starred ? "Starred" : "Unstarred"} ${what}.`
  if (change.me !== undefined) return `${change.me ? "Marked" : "Unmarked"} ${what} as yours.`
  if (change.due !== undefined)
    return change.due === null ? `${what}: no due day.` : `${what}: due ${change.due}.`
  if (change.areaId !== undefined) return `Moved ${what}.`
  if (change.owner !== undefined) return `${what}: ${change.owner ?? "its lead"} carries it.`
  return `Changed ${what}.`
}

// ------------------------------------------------------------------ messages

/** The line a message about a task starts with: what, where, and how to find it. */
export const messageAbout = (task: TaskView, link: string): string =>
  `About the task "${task.title}" (${task.where}), id ${task.id}: ${link}\n\n`
