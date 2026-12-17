// Plan's pages: Plan itself (by area, by date, by what blocks it), an area,
// and a project, as a list or as a board. One component, keyed by the page,
// so each page keeps its own focus and what it has peeked open. The keys
// move one hand along the ladder: j/k, → peeks, Enter opens, ← and Esc step
// back up, v the board, b only what is blocked, [ and ] the status.
import { Command, Component, UiSchema, type View } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import {
  type AreaView,
  type Mark as HealthMark,
  Mark as HealthMarkSchema,
  PlanSnapshot,
  ProjectUpdate,
  type ProjectView,
  TaskStatus,
  type TaskView,
} from "@lasso/protocol"
import { Effect, Schema } from "effect"
import { Router } from "@effect/ui"
import { Availability } from "../domain/world.ts"
import { Icon } from "../icons.ts"
import {
  AppRoute,
  areaRoute,
  botRoute,
  agentRoute,
  href,
  planRoute,
  projectRoute,
  reviewRoute,
  type PlanLens,
} from "../routes.ts"
import { remember, remembered } from "../storage.ts"
import { Mark, type MarkKind } from "../ui.ts"
import { buttonClass } from "../ui/Button.ts"
import { Kicker, kickerClass } from "../ui/Kicker.ts"
import { Loading } from "../ui/Loading.ts"
import { Segmented } from "../ui/Segmented.ts"
import { getBotDay, getUpdates, postUpdate, TaskChange } from "./client.ts"
import { dayLabel, dayOf, shortDate, zoneOf } from "./days.ts"
import { Burnup, PaceStats, UpdateEntry } from "./PacePanel.ts"
import { areaClass } from "../ui/Field.ts"
import {
  againstTarget,
  clientsLens,
  clientsWeek,
  oldestOutside,
  stalledDays,
  byWords,
  paceLine,
  areasWorstFirst,
  areaSize,
  blockedLens,
  boardColumns,
  byMilestone,
  byWork,
  isOpen,
  looseTasks,
  markWords,
  milestoneState,
  projectName,
  projectsOf,
  reposOf,
  sparkline,
  standing,
  standsOf,
  statuses,
  statusWords,
  stepStatus,
  tasksAt,
  toRouteWhy,
  troubleOf,
  troubled,
  upcoming,
  upcomingTitles,
} from "./lens.ts"

/** Where the page is on the ladder. */
export const PlanAt = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("plan"),
    lens: Schema.Literals(["areas", "clients", "upcoming", "blocked"]),
  }),
  Schema.Struct({ kind: Schema.Literal("area"), id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("project"), id: Schema.String }),
])
export type PlanAt = typeof PlanAt.Type

/** An agent in the fleet, as a row's last column and a page's Agents panel show it. */
export const PlanAgent = Schema.Struct({
  address: Schema.String,
  id: Schema.String,
  title: Schema.String,
  repo: Schema.String,
  mark: Schema.String,
  time: Schema.String,
})
export type PlanAgent = typeof PlanAgent.Type

/** A bot, as a lead panel shows it: its state and how many asks it has open with you. */
export const PlanBot = Schema.Struct({
  name: Schema.String,
  state: Schema.String,
  asks: Schema.Number,
})
export type PlanBot = typeof PlanBot.Type

const Layout = Schema.Literals(["list", "board"])
type Layout = typeof Layout.Type

/** What a lead did today, in counts, for its panel's "today" line. */
const BotDaySummary = Schema.Struct({
  closed: Schema.Number,
  started: Schema.Number,
  added: Schema.Number,
  asks: Schema.Number,
})

const UpdateDraft = Schema.Struct({
  mark: HealthMarkSchema,
  moved: Schema.String,
  next: Schema.String,
  inTheWay: Schema.String,
  posting: Schema.Boolean,
  problem: Schema.NullOr(Schema.String),
})

export const PlanViewMessage = UiSchema.TaggedEnum({
  MovedFocus: { by: Schema.Number },
  Focused: { index: Schema.Number },
  PressedRight: {},
  PressedLeft: {},
  PressedEnter: {},
  PressedEscape: {},
  ToggledPeek: { key: Schema.String },
  ToggledMore: { key: Schema.String },
  ToggledLayout: {},
  ToggledBlocked: {},
  SteppedStatus: { by: Schema.Number },
  ToggledClosed: { status: TaskStatus },
  ToggledProjectsDone: {},
  ClickedTask: { id: Schema.String },
  CheckedTask: { id: Schema.String, done: Schema.Boolean },
  StarredTask: { id: Schema.String, starred: Schema.Boolean },
  DroppedTask: { id: Schema.String, status: TaskStatus },
  ClickedNew: {},
  RecalledLayout: { layout: Layout },
  ToggledPace: {},
  LoadedUpdates: { updates: Schema.Array(ProjectUpdate) },
  FailedUpdates: { reason: Schema.String },
  StartedUpdate: {},
  EditedUpdate: { field: Schema.Literals(["moved", "next", "inTheWay"]), text: Schema.String },
  PickedUpdateMark: { mark: HealthMarkSchema },
  SubmittedUpdate: {},
  PostedUpdate: { said: Schema.String },
  FailedPost: { reason: Schema.String },
  CancelledUpdate: {},
  LoadedBotDay: { day: BotDaySummary },
})
export type PlanViewMessage = typeof PlanViewMessage.Type

export const PlanViewEvents = UiSchema.TaggedEnum({
  OpenedTask: { id: Schema.String },
  ChangedTask: { id: Schema.String, change: TaskChange },
  /** + New, or "Add a task…": the New task box, starting on this page. */
  OpenedCapture: {},
  /** A write the page made itself (an update): its words, and the Plan to load again. */
  Wrote: { said: Schema.String },
})

const PlanViewModel = Schema.Struct({
  focus: Schema.Number,
  /** The row the keys stand on, by key, after a change that moves it (a card to another column). */
  held: Schema.NullOr(Schema.String),
  /** Rows peeked open in place (→), by their key. */
  peeked: Schema.Array(Schema.String),
  /** Lists shown whole past their first few, by key. */
  more: Schema.Array(Schema.String),
  layout: Layout,
  blockedOnly: Schema.Boolean,
  /** The board's closed columns opened in place. */
  closedOpen: Schema.Array(TaskStatus),
  /** An area's delivered and cancelled projects, in place of its open ones. */
  projectsDone: Schema.Boolean,
  /** A project's pace and updates, open under its head. */
  paceOpen: Schema.Boolean,
  updates: Schema.NullOr(Schema.Array(ProjectUpdate)),
  updatesError: Schema.NullOr(Schema.String),
  /** An update being written, until it is posted. */
  writing: Schema.NullOr(UpdateDraft),
  /** What the page's lead did today. */
  botDay: Schema.NullOr(BotDaySummary),
})
type PlanViewModel = typeof PlanViewModel.Type

type Props = {
  readonly plan: PlanSnapshot | null
  readonly state: Availability
  readonly at: PlanAt
  readonly now: number
  readonly agents: ReadonlyArray<PlanAgent>
  readonly bots: ReadonlyArray<PlanBot>
  readonly covered?: boolean
}

const LoadUpdates = Command.make(
  "plan/LoadUpdates",
  { args: { projectId: Schema.String } },
  ({ projectId }) =>
    Effect.promise(async () => {
      const got = await getUpdates(projectId)
      return got.ok
        ? PlanViewMessage.LoadedUpdates({ updates: got.value })
        : PlanViewMessage.FailedUpdates({ reason: got.reason })
    }),
)

const PostUpdate = Command.make(
  "plan/PostUpdate",
  {
    args: {
      projectId: Schema.String,
      update: Schema.Struct({
        mark: HealthMarkSchema,
        moved: Schema.String,
        next: Schema.String,
        inTheWay: Schema.String,
      }),
    },
  },
  ({ projectId, update }) =>
    Effect.promise(async () => {
      const got = await postUpdate(projectId, update)
      return got.ok
        ? PlanViewMessage.PostedUpdate({ said: got.value.said })
        : PlanViewMessage.FailedPost({ reason: got.reason })
    }),
)

const LoadBotDay = Command.make(
  "plan/LoadBotDay",
  { args: { bot: Schema.String, projectId: Schema.NullOr(Schema.String) } },
  ({ bot, projectId }) =>
    Effect.promise(async () => {
      const got = await getBotDay(bot, projectId)
      return got.ok
        ? PlanViewMessage.LoadedBotDay({
            day: {
              closed: got.value.closed.length,
              started: got.value.started.length,
              added: got.value.added.length,
              asks: got.value.asks.length,
            },
          })
        : Component.noop
    }),
)

/** The bot whose day the page's lead panel shows: the project's lead, else the area's. */
const leadOf = (plan: PlanSnapshot | null, at: PlanAt): string | null => {
  if (plan === null || at.kind === "plan") return null
  if (at.kind === "area") return plan.areas.find((one) => one.id === at.id)?.lead ?? null
  return plan.projects.find((one) => one.id === at.id)?.ledBy ?? null
}

/** Keep the row the keys stand on in view, after it is drawn. */
export const ShowPlanRow = Command.make(
  "plan/ShowRow",
  { args: { key: Schema.String } },
  ({ key }) =>
    Effect.promise(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => {
            document
              .querySelector(`[data-row="${CSS.escape(key)}"]`)
              ?.scrollIntoView({ block: "nearest" })
            done()
          }),
        ),
    ),
)

const layoutKey = (at: PlanAt) =>
  at.kind === "plan" ? null : `lasso.plan.layout.${at.kind}:${at.id}`

export const RecallPlanLayout = Command.make(
  "plan/RecallLayout",
  { args: { key: Schema.String } },
  ({ key }) =>
    Effect.sync(() =>
      PlanViewMessage.RecalledLayout({ layout: remembered(key) === "board" ? "board" : "list" }),
    ),
)

export const RememberPlanLayout = Command.make(
  "plan/RememberLayout",
  { args: { key: Schema.String, layout: Layout } },
  ({ key, layout }) => Effect.sync(() => remember(key, layout)),
)

/** The focused row's index: the held row wherever it now is, else the index. */
const focusOf = (props: Props, model: PlanViewModel): number => {
  if (model.held === null) return model.focus
  const at = rowsOf(props, model).findIndex((row) => row.key === model.held)
  return at < 0 ? model.focus : at
}

/** How many of a list's rows show before "N more". */
const firstFew = 5

/** A list's rows as shown: the first few, or all of them once its "more" is open. */
const shownOf = <A>(model: PlanViewModel, key: string, items: ReadonlyArray<A>, few = firstFew) =>
  model.more.includes(key) || items.length <= few + 1 ? items : items.slice(0, few)

/** One row the keys can stand on, and what it opens. */
type FocusRow =
  | { readonly kind: "area"; readonly id: string; readonly key: string }
  | {
      readonly kind: "project"
      readonly id: string
      readonly key: string
      readonly parent?: string
    }
  | { readonly kind: "task"; readonly id: string; readonly key: string; readonly parent?: string }

const onlyBlocked = (model: PlanViewModel) => (task: TaskView) =>
  !model.blockedOnly || task.blocks.length > 0

/** An area's projects as its page lists them, and the tasks of each one peeked open. */
const areaProjects = (plan: PlanSnapshot, model: PlanViewModel, areaId: string) =>
  projectsOf(plan, areaId, model.projectsDone ? "closed" : "active")

const projectPeek = (plan: PlanSnapshot, model: PlanViewModel, projectId: string) =>
  plan.tasks
    .filter((task) => task.projectId === projectId && isOpen(task))
    .filter(onlyBlocked(model))
    .toSorted(byWork)
    .slice(0, firstFew)

/** The rows of the page, in the order the keys move through them. */
export const rowsOf = (props: Props, model: PlanViewModel): ReadonlyArray<FocusRow> => {
  const plan = props.plan
  if (plan === null) return []
  const at = props.at
  const task = (id: string, parent?: string): FocusRow => ({
    kind: "task",
    id,
    key: `task:${id}`,
    ...(parent ? { parent } : {}),
  })
  const project = (id: string, parent?: string): Array<FocusRow> => {
    const key = `project:${id}`
    return [
      { kind: "project", id, key, ...(parent ? { parent } : {}) },
      ...(model.peeked.includes(key)
        ? projectPeek(plan, model, id).map((one) => task(one.id, key))
        : []),
    ]
  }
  if (at.kind === "plan" && at.lens === "areas") {
    const rows: Array<FocusRow> = []
    for (const area of areasWorstFirst(plan)) {
      const key = `area:${area.id}`
      rows.push({ kind: "area", id: area.id, key })
      const peeked = model.peeked.includes(key)
      const projects = peeked ? projectsOf(plan, area.id) : troubleOf(plan, area.id).shown
      for (const one of projects) rows.push(...project(one.id, key))
    }
    if (model.more.includes("route"))
      rows.push(...blockedLens(plan).toRoute.map((one) => task(one.id)))
    return rows
  }
  if (at.kind === "plan" && at.lens === "clients")
    return clientsLens(plan).clients.flatMap((group) =>
      group.projects.map((one) => ({
        kind: "project" as const,
        id: one.id,
        key: `project:${one.id}`,
      })),
    )
  if (at.kind === "plan" && at.lens === "upcoming")
    return upcoming(plan).groups.flatMap((group) =>
      shownOf(model, group.group, group.tasks, 12).map((one) => task(one.id)),
    )
  if (at.kind === "plan") {
    const lens = blockedLens(plan)
    return [
      ...lens.onYou.map((one) => task(one.task.id)),
      ...lens.outside.map((one) => task(one.task.id)),
      ...lens.byTask.map((one) => task(one.task.id)),
      ...lens.toRoute.map((one) => task(one.id)),
    ]
  }
  if (model.layout === "board") {
    const columns = boardColumns(tasksAt(plan, at).filter(onlyBlocked(model)))
    return statuses.flatMap((status) =>
      isOpen({ status }) || model.closedOpen.includes(status)
        ? columns[status].map((one) => task(one.id))
        : [],
    )
  }
  if (at.kind === "area") {
    const loose = looseTasks(plan, at.id).filter(onlyBlocked(model))
    return [
      ...areaProjects(plan, model, at.id).flatMap((one) => project(one.id)),
      ...shownOf(model, "loose", loose).map((one) => task(one.id)),
    ]
  }
  return byMilestone(plan, at.id)
    .filter((section) => !folded(model, section, plan.today))
    .flatMap((section) =>
      shownOf(
        model,
        `ms:${section.milestone?.id ?? "none"}`,
        section.tasks.filter(onlyBlocked(model)),
      ).map((one) => task(one.id)),
    )
}

/** A milestone is folded once it is done, until it is peeked open; peeking a live one folds it. */
const folded = (
  model: PlanViewModel,
  section: {
    readonly milestone: { readonly id: string } | null
    readonly done: number
    readonly total: number
  },
  _today: string,
) => {
  const key = `ms:${section.milestone?.id ?? "none"}`
  const done = section.total > 0 && section.done === section.total
  return done !== model.peeked.includes(key)
}

const toggled = (list: ReadonlyArray<string>, key: string) =>
  list.includes(key) ? list.filter((one) => one !== key) : [...list, key]

/** One step up the ladder from where the page is: a project to its area, an area to Plan. */
const upFrom = (plan: PlanSnapshot | null, at: PlanAt): AppRoute | null => {
  if (at.kind === "project") {
    const project = plan?.projects.find((one) => one.id === at.id)
    return project ? areaRoute(project.areaId) : planRoute()
  }
  if (at.kind === "area") return planRoute()
  return null
}

const go = (route: AppRoute) => Router.push(AppRoute, route).pipe(Command.asNoop)

export const PlanView = Html.component({
  name: "PlanView",
  props: Schema.Struct({
    plan: Schema.NullOr(PlanSnapshot),
    state: Availability,
    at: PlanAt,
    now: Schema.Number,
    agents: Schema.Array(PlanAgent),
    bots: Schema.Array(PlanBot),
    /** A sheet, the New task box or the palette is over the page: its keys are theirs. */
    covered: Schema.Boolean,
  }),
  model: PlanViewModel,
  message: PlanViewMessage,
  events: PlanViewEvents,
  restore: false,
}).make({
  init: ($) => {
    const start = $.set({
      focus: -1,
      held: null,
      peeked: [],
      more: [],
      layout: "list",
      blockedOnly: false,
      closedOpen: [],
      projectsDone: false,
      paceOpen: false,
      updates: null,
      updatesError: null,
      writing: null,
      botDay: null,
    })
    const key = layoutKey($.props.at)
    const at = $.props.at
    const lead = leadOf($.props.plan, at)
    const recalled = key === null ? start : start.run(RecallPlanLayout.make({ key }))
    return lead === null
      ? recalled
      : recalled.run(
          LoadBotDay.make({ bot: lead, projectId: at.kind === "project" ? at.id : null }),
        )
  },
  update: {
    RecalledLayout: ($, { layout }) => $.evolve({ layout }),
    MovedFocus: ($, { by }) => {
      const count = rowsOf($.props, $.model).length
      if (count === 0) return $.model
      const at = focusOf($.props, $.model)
      const from = at < 0 ? (by > 0 ? -1 : count) : at
      const focus = Math.min(count - 1, Math.max(0, from + by))
      const key = rowsOf($.props, $.model)[focus]?.key
      const moved = $.evolve({ focus, held: null })
      return key === undefined ? moved : moved.run(ShowPlanRow.make({ key }).pipe(Command.asNoop))
    },
    Focused: ($, { index }) => $.evolve({ focus: index, held: null }),
    PressedRight: ($) => {
      const row = rowsOf($.props, $.model)[focusOf($.props, $.model)]
      if (row === undefined) return $.model
      if (row.kind === "task") return $.emit(PlanViewEvents.OpenedTask({ id: row.id }))
      return $.model.peeked.includes(row.key)
        ? $.model
        : $.evolve({ peeked: [...$.model.peeked, row.key] })
    },
    PressedLeft: ($) => {
      const rows = rowsOf($.props, $.model)
      const row = rows[focusOf($.props, $.model)]
      if (row !== undefined && $.model.peeked.includes(row.key))
        return $.evolve({ peeked: $.model.peeked.filter((one) => one !== row.key) })
      const parent = row !== undefined && "parent" in row ? row.parent : undefined
      if (parent !== undefined) {
        const peeked = $.model.peeked.filter((one) => one !== parent)
        const at = rows.findIndex((one) => one.key === parent)
        return $.evolve({ peeked, focus: at, held: null })
      }
      const up = upFrom($.props.plan, $.props.at)
      return up === null ? $.model : $.run(go(up))
    },
    PressedEscape: ($) => {
      const up = upFrom($.props.plan, $.props.at)
      return up === null ? $.evolve({ focus: -1, held: null }) : $.run(go(up))
    },
    PressedEnter: ($) => {
      const row = rowsOf($.props, $.model)[focusOf($.props, $.model)]
      if (row === undefined) return $.model
      if (row.kind === "area") return $.run(go(areaRoute(row.id)))
      if (row.kind === "project") return $.run(go(projectRoute(row.id)))
      return $.emit(PlanViewEvents.OpenedTask({ id: row.id }))
    },
    ToggledPeek: ($, { key }) => $.evolve({ peeked: toggled($.model.peeked, key) }),
    ToggledMore: ($, { key }) => $.evolve({ more: toggled($.model.more, key) }),
    ToggledLayout: ($) => {
      const key = layoutKey($.props.at)
      if (key === null) return $.model
      const layout = $.model.layout === "list" ? "board" : "list"
      return $.evolve({ layout, focus: -1, held: null }).run(
        RememberPlanLayout.make({ key, layout }).pipe(Command.asNoop),
      )
    },
    ToggledBlocked: ($) => $.evolve({ blockedOnly: !$.model.blockedOnly, focus: -1, held: null }),
    SteppedStatus: ($, { by }) => {
      const row = rowsOf($.props, $.model)[focusOf($.props, $.model)]
      const task =
        row?.kind === "task" ? $.props.plan?.tasks.find((one) => one.id === row.id) : undefined
      if (task === undefined) return $.model
      const status = stepStatus(task.status, by < 0 ? -1 : 1)
      // The card moves to another column: the keys go with it, not stay on its old place.
      return status === task.status
        ? $.model
        : $.evolve({ held: row!.key }).emit(
            PlanViewEvents.ChangedTask({ id: task.id, change: { status } }),
          )
    },
    ToggledClosed: ($, { status }) =>
      $.evolve({
        closedOpen: $.model.closedOpen.includes(status)
          ? $.model.closedOpen.filter((one) => one !== status)
          : [...$.model.closedOpen, status],
      }),
    ToggledProjectsDone: ($) =>
      $.evolve({ projectsDone: !$.model.projectsDone, focus: -1, held: null }),
    ClickedTask: ($, { id }) => $.emit(PlanViewEvents.OpenedTask({ id })),
    CheckedTask: ($, { id, done }) =>
      $.emit(PlanViewEvents.ChangedTask({ id, change: { status: done ? "done" : "todo" } })),
    StarredTask: ($, { id, starred }) =>
      $.emit(PlanViewEvents.ChangedTask({ id, change: { starred } })),
    DroppedTask: ($, { id, status }) => {
      const task = $.props.plan?.tasks.find((one) => one.id === id)
      return task === undefined || task.status === status
        ? $.model
        : $.emit(PlanViewEvents.ChangedTask({ id, change: { status } }))
    },
    ClickedNew: ($) => $.emit(PlanViewEvents.OpenedCapture()),
    ToggledPace: ($) => {
      const at = $.props.at
      if (at.kind !== "project") return $.model
      const open = !$.model.paceOpen
      return open && $.model.updates === null
        ? $.evolve({ paceOpen: open }).run(LoadUpdates.make({ projectId: at.id }))
        : $.evolve({ paceOpen: open })
    },
    LoadedUpdates: ($, { updates }) => $.evolve({ updates, updatesError: null }),
    FailedUpdates: ($, { reason }) => $.evolve({ updatesError: reason }),
    StartedUpdate: ($) => {
      const at = $.props.at
      const project =
        at.kind === "project" ? $.props.plan?.projects.find((one) => one.id === at.id) : undefined
      const writing = {
        mark: project?.health.mark ?? ("on_track" as const),
        moved: "",
        next: "",
        inTheWay: "",
        posting: false,
        problem: null,
      }
      const next = $.evolve({ paceOpen: true, writing })
      return $.model.updates === null && at.kind === "project"
        ? next.run(LoadUpdates.make({ projectId: at.id }))
        : next
    },
    EditedUpdate: ($, { field, text }) =>
      $.model.writing === null
        ? $.model
        : $.evolve({ writing: { ...$.model.writing, [field]: text } }),
    PickedUpdateMark: ($, { mark }) =>
      $.model.writing === null ? $.model : $.evolve({ writing: { ...$.model.writing, mark } }),
    SubmittedUpdate: ($) => {
      const draft = $.model.writing
      const at = $.props.at
      if (draft === null || draft.posting || at.kind !== "project") return $.model
      if ([draft.moved, draft.next, draft.inTheWay].every((one) => one.trim() === ""))
        return $.evolve({
          writing: { ...draft, problem: "Say what moved, what is next, or what is in the way." },
        })
      return $.evolve({ writing: { ...draft, posting: true, problem: null } }).run(
        PostUpdate.make({
          projectId: at.id,
          update: {
            mark: draft.mark,
            moved: draft.moved.trim(),
            next: draft.next.trim(),
            inTheWay: draft.inTheWay.trim(),
          },
        }),
      )
    },
    PostedUpdate: ($, { said }) => {
      const at = $.props.at
      const done = $.evolve({ writing: null }).emit(PlanViewEvents.Wrote({ said }))
      return at.kind === "project" ? done.run(LoadUpdates.make({ projectId: at.id })) : done
    },
    FailedPost: ($, { reason }) =>
      $.model.writing === null
        ? $.model
        : $.evolve({ writing: { ...$.model.writing, posting: false, problem: reason } }),
    CancelledUpdate: ($) => $.evolve({ writing: null }),
    LoadedBotDay: ($, { day }) => $.evolve({ botDay: day }),
  },
  subscriptions: ({ props }) =>
    props.covered
      ? []
      : [
          HtmlSubscription.shortcuts([
            { key: "j", message: PlanViewMessage.MovedFocus({ by: 1 }) },
            { key: "k", message: PlanViewMessage.MovedFocus({ by: -1 }) },
            { key: "ArrowDown", message: PlanViewMessage.MovedFocus({ by: 1 }) },
            { key: "ArrowUp", message: PlanViewMessage.MovedFocus({ by: -1 }) },
            { key: "ArrowRight", message: PlanViewMessage.PressedRight() },
            { key: "ArrowLeft", message: PlanViewMessage.PressedLeft() },
            { key: "Enter", message: PlanViewMessage.PressedEnter() },
            { key: "Escape", message: PlanViewMessage.PressedEscape() },
            ...(props.at.kind === "plan"
              ? []
              : [
                  { key: "v", message: PlanViewMessage.ToggledLayout() },
                  { key: "b", message: PlanViewMessage.ToggledBlocked() },
                  { key: "[", message: PlanViewMessage.SteppedStatus({ by: -1 }) },
                  { key: "]", message: PlanViewMessage.SteppedStatus({ by: 1 }) },
                ]),
          ]),
        ],
  view: (h, model) => {
    const props = h.props
    const plan = props.plan
    const rows = rowsOf(props, model)
    const focusKey = rows[focusOf(props, model)]?.key
    if (plan === null)
      return Page(
        h,
        props.state === "absent"
          ? h.p
              .class("plan-absent py-8 text-14 text-muted")
              .children("This lasso has no Plan yet. It comes with the server's next version.")
          : Loading(h, "Loading Plan…"),
      )
    const at = props.at
    const ctx: Ctx = { h, plan, model, rows, focusKey, props }
    if (at.kind === "plan") return PlanPage(ctx, at.lens)
    if (at.kind === "area") {
      const area = plan.areas.find((one) => one.id === at.id)
      return area ? AreaPage(ctx, area) : Gone(h, "This area")
    }
    const project = plan.projects.find((one) => one.id === at.id)
    return project ? ProjectPage(ctx, project) : Gone(h, "This project")
  },
})

type H = Html.H<PlanViewMessage>

interface Ctx {
  readonly h: H
  readonly plan: PlanSnapshot
  readonly model: PlanViewModel
  readonly rows: ReadonlyArray<FocusRow>
  readonly focusKey: string | undefined
  readonly props: Props
}

/** The page's frame: Library's width and padding, a container the rows fold their columns in. */
const Page = (h: H, ...children: ReadonlyArray<View.Input<PlanViewMessage, never>>) =>
  h.div
    .class("view view-plan ground flex h-full min-h-0 flex-col")
    .children(
      h.div
        .class("min-h-0 flex-1 overflow-y-auto")
        .children(
          h.div
            .class(
              "plan-page @container/plan mx-auto flex w-full max-w-page flex-col px-8 pb-8 max-md:px-4",
            )
            .children(...children),
        ),
    )

const Gone = (h: H, what: string) =>
  Page(
    h,
    h.p
      .class("plan-gone py-8 text-14 text-muted")
      .children(
        `${what} is gone: archived, or the link is old. `,
        h.a.attr("href", href(planRoute())).children("Back to Plan"),
      ),
  )

/** A health mark, its meaning spoken. */
export const HealthMarkOf = <M>(h: Html.H<M>, mark: HealthMark) =>
  h.span
    .class("mark")
    .attr("data-kind", `plan-${mark}`)
    .attr("title", markWords[mark])
    .children(h.span.class("visually-hidden").children(markWords[mark]))

const Spark = (h: H, values: ReadonlyArray<number>, hook = "") =>
  h.span
    .class("plan-spark font-mono text-11 text-muted", hook)
    .attr("aria-hidden", "true")
    .children(sparkline(values))

/** A row's focus: lit as the keys stand on it, as the rail's current row is. */
const rowClass = (ctx: Ctx, key: string) =>
  ctx.focusKey === key ? "plan-focus bg-here text-strong" : "hover:bg-hover"

const focusOn = (ctx: Ctx, key: string) => {
  const index = ctx.rows.findIndex((one) => one.key === key)
  return index < 0 ? undefined : PlanViewMessage.Focused({ index })
}

/** The bot at a row's right: its name, muted, or "to route" when none carries it. */
const BotName = (h: H, bot: string | null) =>
  bot === null
    ? h.span.class("plan-bot truncate-1 text-12 text-warn").children("to route")
    : h.a
        .class("plan-bot truncate-1 text-12 text-muted no-underline hover:text-strong")
        .attr("href", href(botRoute(bot)))
        .children(bot)

/** Tabs for Plan's lenses, as the Library's tabs are drawn. */
const LensTabs = (ctx: Ctx, lens: PlanLens) => {
  const { h } = ctx
  const tab = (to: PlanLens, label: string) =>
    h.a
      .key(to)
      .class(
        `plan-lens-${to}`,
        "docs-tab flex-none cursor-pointer whitespace-nowrap py-2 text-13 no-underline",
        lens === to ? "docs-tab-on text-strong" : "text-muted hover:text-strong",
      )
      .attr("href", href(planRoute(to)))
      .attr("role", "tab")
      .attr("aria-selected", lens === to ? "true" : "false")
      .children(label)
  return h.div.class("plan-bar flex items-center gap-1 border-b border-line").children(
    h.div
      .class("flex min-w-0 flex-1 items-center gap-4 overflow-x-auto scrollbar-none")
      .attr("role", "tablist")
      .attr("aria-label", "Plan")
      .children(
        tab("areas", "Areas"),
        tab("clients", "Clients"),
        tab("upcoming", "Upcoming"),
        tab("blocked", "Blocked"),
      ),
    h.a
      .class("plan-review-link flex-none no-underline", buttonClass("quiet"))
      .attr("href", href(reviewRoute()))
      .attr(
        "title",
        ctx.plan.lastReviewedAt === null
          ? "Never reviewed"
          : `Last reviewed ${dayLabel(dayOf(ctx.plan.lastReviewedAt, zoneOf(ctx.plan)), ctx.plan.today)}`,
      )
      .children("Review the week"),
    NewButton(h, "New task"),
  )
}

const NewButton = (h: H, label: string) =>
  h.button
    .class(
      "plan-new grid size-control flex-none cursor-pointer place-items-center rounded-control text-muted hover:bg-hover hover:text-strong",
    )
    .attr("type", "button")
    .attr("aria-label", label)
    .attr("title", `${label} · ⌘E`)
    .attr("aria-keyshortcuts", "Meta+E Control+E")
    .on("click", PlanViewMessage.ClickedNew())
    .children(Icon(h, "plus"))

/** Plan: the lens's tabs, a line of how the week went, then the lens. */
const PlanPage = (ctx: Ctx, lens: PlanLens) => {
  const { h, plan } = ctx
  const totals = plan.totals
  const figure = (n: number) => h.b.class("font-mono font-bold text-strong").children(String(n))
  const overdueNow = plan.overdueWeeks.at(-1) ?? totals.overdue
  const summary = h.p
    .class("plan-summary flex flex-wrap items-baseline gap-x-6 gap-y-1 py-3 text-12 text-muted")
    .children(
      lens === "clients"
        ? [
            h.span.class("text-ink").children("This week"),
            h.span.children(
              clientsWeek(
                clientsLens(plan).clients.flatMap((one) => one.projects),
                plan.today,
                zoneOf(plan),
              ),
            ),
          ]
        : [
            h.span.class("text-ink").children("Last 7 days"),
            h.span
              .class("plan-strip-closed flex items-baseline gap-2")
              .attr("title", `Closed per 7 days, 8 periods: ${plan.closedWeeks.join(", ")}`)
              .children(
                h.span.children(figure(plan.closedWeeks.at(-1) ?? 0), " closed"),
                Spark(h, plan.closedWeeks),
              ),
            h.span
              .class("plan-strip-overdue flex items-baseline gap-2")
              .attr("title", `Overdue at each period's end: ${plan.overdueWeeks.join(", ")}`)
              .children(
                h.span.children(figure(overdueNow), " overdue"),
                Spark(h, plan.overdueWeeks),
              ),
            totals.blocked > 0 &&
              h.span.children(
                figure(totals.blocked),
                " blocked: ",
                [
                  totals.blockedOnYou > 0 && `${totals.blockedOnYou} on you`,
                  totals.blockedOutside > 0 && `${totals.blockedOutside} outside`,
                  totals.blockedByTask > 0 && `${totals.blockedByTask} by a task`,
                ]
                  .filter(Boolean)
                  .join(", "),
              ),
          ],
    )
  return Page(
    h,
    h.h1.class("plan-heading").children("Plan"),
    LensTabs(ctx, lens),
    summary,
    lens === "areas"
      ? AreasLens(ctx)
      : lens === "clients"
        ? ClientsLens(ctx)
        : lens === "upcoming"
          ? UpcomingLens(ctx)
          : BlockedLens(ctx),
  )
}

/** For the agency: the projects by who they are for, each with its date, its pace and where its work waits. */
const ClientsLens = (ctx: Ctx) => {
  const { h, plan } = ctx
  const { clients, without } = clientsLens(plan)
  const head = (text: string, extra = "") =>
    h.span.class("text-11 font-medium uppercase tracking-label text-muted", extra).children(text)
  const num = (n: number, extra = "") =>
    h.span
      .class(
        "plan-client-num text-right font-mono text-12",
        n > 0 ? "text-ink" : "text-faint",
        extra,
      )
      .children(n > 0 ? String(n) : "·")
  const updateDay = (project: ProjectView) =>
    project.latestUpdate === null
      ? "none"
      : dayLabel(dayOf(project.latestUpdate.at, zoneOf(plan)), plan.today)
  const paceWords = (project: ProjectView) => {
    if (project.state === "delivered")
      return project.closedAt === null
        ? "delivered"
        : `delivered ${dayLabel(dayOf(project.closedAt, zoneOf(plan)), plan.today)}`
    const stalled = stalledDays(plan, project, ctx.props.now)
    if (stalled !== null) return `stalled ${stalled}d`
    if (!project.pace.projected || project.pace.onPaceFor === null) return "too early"
    const against = againstTarget(project)
    return `${shortDate(project.pace.onPaceFor)}${against && against !== "on its target" ? ` · ${against.replace(" after target", " late")}` : ""}`
  }
  return h.div.class("plan-clients flex flex-col").children(
    clients.length === 0
      ? h.p.class("py-8 text-center text-13 text-muted").children("No project names a client yet.")
      : [
          h.div
            .class("plan-client-row min-h-control border-b border-line px-3")
            .attr("aria-hidden", "true")
            .children(
              h.span,
              h.span,
              head("target"),
              head("on pace for"),
              head("todo", "plan-client-num text-right"),
              head("in progress", "plan-client-num text-right"),
              head("on you", "plan-client-num text-right"),
              head("on them", "plan-client-num text-right"),
              head("upd.", "plan-client-num text-right"),
            ),
          ...clients.map((group) =>
            h.section
              .key(group.client)
              .class("flex flex-col pt-2")
              .attr("aria-label", group.client)
              .children(
                h.h2.class("px-3 py-1 text-13 font-medium text-strong").children(group.client),
                h.ul.class("flex flex-col").children(
                  ...group.projects.map((project) => {
                    const key = `project:${project.id}`
                    const waits = oldestOutside(plan, project.id, ctx.props.now)
                    return h.li.key(project.id).children(
                      h.a
                        .class(
                          "plan-client-row min-h-row rounded-control px-3 no-underline",
                          rowClass(ctx, key),
                        )
                        .attr("data-row", key)
                        .attr("href", href(projectRoute(project.id)))
                        .on("pointermove", () => focusOn(ctx, key))
                        .children(
                          HealthMarkOf(h, project.health.mark),
                          h.span.class("truncate-1 text-13 text-ink").children(project.name),
                          h.span
                            .class("font-mono text-11 text-muted")
                            .children(project.target ? shortDate(project.target) : ""),
                          h.span
                            .class(
                              "truncate-1 text-12",
                              (againstTarget(project) ?? "").includes("after")
                                ? "text-warn"
                                : "text-muted",
                            )
                            .children(paceWords(project)),
                          num(project.counts.todo),
                          num(project.counts.inProgress),
                          num(project.counts.blockedOnYou),
                          h.span
                            .class(
                              "plan-client-num text-right font-mono text-12",
                              project.counts.blockedOutside > 0 ? "text-ink" : "text-faint",
                            )
                            .children(
                              project.counts.blockedOutside > 0
                                ? `${project.counts.blockedOutside}${waits === null ? "" : ` · ${waits}d`}`
                                : "·",
                            ),
                          h.span
                            .class("plan-client-num text-right font-mono text-11 text-muted")
                            .children(updateDay(project)),
                        ),
                    )
                  }),
                ),
              ),
          ),
        ],
    without.length > 0 &&
      h.p
        .class("border-t border-line px-3 pt-3 mt-3 text-12 text-muted")
        .children(
          `Work with no client (${without.map((one) => one.name).join(", ")}) is under `,
          h.a
            .class("text-muted hover:text-strong")
            .attr("href", href(planRoute()))
            .children("Areas"),
          ".",
        ),
  )
}

/** One line per area, worst first; under one that is not on track, the projects that put it there. */
const AreasLens = (ctx: Ctx) => {
  const { h, plan, model } = ctx
  const areas = areasWorstFirst(plan)
  const toRoute = blockedLens(plan).toRoute
  return h.div.class("plan-areas flex flex-col").children(
    h.ul
      .class("flex flex-col border-b border-line pb-2")
      .attr("aria-label", "Areas")
      .children(
        areas.map((area) => {
          const key = `area:${area.id}`
          const peeked = model.peeked.includes(key)
          const trouble = troubleOf(plan, area.id)
          const projects = peeked ? projectsOf(plan, area.id) : trouble.shown
          return h.li
            .key(area.id)
            .class("flex flex-col", "pt-1")
            .children(
              h.div
                .class(
                  "plan-area-row min-h-row cursor-pointer rounded-control px-3 py-1",
                  rowClass(ctx, key),
                )
                .attr("data-row", key)
                .on("click", PlanViewMessage.ToggledPeek({ key }))
                .on("pointermove", () => focusOn(ctx, key))
                .children(
                  HealthMarkOf(h, area.health.mark),
                  h.a
                    .class(
                      "plan-area-name truncate-1 text-14 font-medium text-strong no-underline hover:underline",
                    )
                    .attr("href", href(areaRoute(area.id)))
                    .children(area.name),
                  h.span
                    .class("plan-area-why truncate-1 text-13 text-muted")
                    .children(area.health.reason),
                  h.span
                    .class("plan-area-size truncate-1 text-12 text-muted")
                    .children(areaSize(plan, area)),
                  Spark(h, area.closedWeeks, "plan-area-spark"),
                  h.span.class("flex justify-end").children(BotName(h, area.lead)),
                ),
              projects.length > 0 &&
                h.ul
                  .class("flex flex-col pb-1")
                  .children(projects.map((project) => SubProject(ctx, project, key))),
              !peeked &&
                trouble.shown.length > 0 &&
                trouble.rest > 0 &&
                h.button
                  .class(
                    "plan-more plan-more-sub cursor-pointer py-1 text-left text-12 text-muted hover:text-strong",
                  )
                  .attr("type", "button")
                  .on("click", PlanViewMessage.ToggledPeek({ key }))
                  .children(`${trouble.rest} more, on track`),
            )
        }),
      ),
    toRoute.length > 0 && ToRoute(ctx, toRoute),
  )
}

/** A project under its area on Plan: mark, name, why, target; → peeks its next tasks. */
const SubProject = (ctx: Ctx, project: ProjectView, parent: string) => {
  const { h, plan, model } = ctx
  const key = `project:${project.id}`
  const peeked = model.peeked.includes(key)
  return h.li
    .key(project.id)
    .class("flex flex-col")
    .children(
      h.div
        .class("plan-sub-row min-h-row cursor-pointer rounded-control pr-3", rowClass(ctx, key))
        .attr("data-row", key)
        .attr("data-parent", parent)
        .on("click", PlanViewMessage.ToggledPeek({ key }))
        .on("pointermove", () => focusOn(ctx, key))
        .children(
          HealthMarkOf(h, project.health.mark),
          h.a
            .class("truncate-1 text-13 text-ink no-underline hover:underline")
            .attr("href", href(projectRoute(project.id)))
            .children(projectName(project)),
          h.span
            .class("plan-sub-why truncate-1 text-13 text-muted")
            .children(project.health.reason),
          h.span
            .class("text-right font-mono text-11 text-muted")
            .children(project.target ? shortDate(project.target) : ""),
        ),
      peeked &&
        h.ul
          .class("flex flex-col pl-8")
          .children(
            projectPeek(plan, model, project.id).map((task) => TaskRow(ctx, task, { parent: key })),
          ),
    )
}

/** The tasks no bot carries, at the foot of a lens: why, and the list in place. */
const ToRoute = (ctx: Ctx, tasks: ReadonlyArray<TaskView>) => {
  const { h, plan, model } = ctx
  const open = model.more.includes("route")
  return h.section
    .class("plan-route flex flex-col pt-2")
    .attr("aria-label", "To route")
    .children(
      h.div.class("flex min-h-row items-center gap-3 px-3").children(
        Kicker(h, "To route", tasks.length),
        h.span
          .class("min-w-0 flex-1 truncate-1 text-12 text-muted")
          .children(toRouteWhy(plan, tasks)),
        h.button
          .class("plan-route-open", buttonClass("quiet"))
          .attr("type", "button")
          .attr("aria-expanded", open ? "true" : "false")
          .on("click", PlanViewMessage.ToggledMore({ key: "route" }))
          .children(open ? "Hide" : "Route them"),
      ),
      open &&
        h.ul
          .class("flex flex-col")
          .children(tasks.map((task) => TaskRow(ctx, task, { where: true }))),
    )
}

/** Open tasks by when they are due. */
const UpcomingLens = (ctx: Ctx) => {
  const { h, plan, model } = ctx
  const { groups, undated } = upcoming(plan)
  return h.div.class("plan-upcoming flex flex-col gap-4").children(
    groups.length === 0 &&
      h.p.class("py-8 text-center text-13 text-muted").children("Nothing open has a date."),
    groups.map((group) => {
      const shown = shownOf(model, group.group, group.tasks, 12)
      return h.section
        .key(group.group)
        .class("flex flex-col")
        .attr("aria-label", upcomingTitles[group.group])
        .children(
          h.h2
            .class("flex min-h-control items-center border-b border-line px-3")
            .children(Kicker(h, upcomingTitles[group.group], group.tasks.length)),
          h.ul
            .class("flex flex-col pt-1")
            .children(shown.map((task) => TaskRow(ctx, task, { where: true }))),
          shown.length < group.tasks.length &&
            MoreLine(h, group.group, group.tasks.length - shown.length, "more"),
        )
    }),
    undated > 0 &&
      h.p
        .class("px-3 text-12 text-muted")
        .children(`${undated} open with no date: on their areas' and projects' pages.`),
  )
}

/** What the folded rest holds: "more, 1 blocked" so nothing blocked hides; else "more, todo". */
export const moreWords = (hidden: ReadonlyArray<TaskView>): string => {
  const blocked = hidden.filter((task) => task.blocks.length > 0).length
  return blocked > 0 ? `more, ${blocked} blocked` : "more, todo"
}

const MoreLine = (h: H, key: string, n: number, words: string) =>
  h.button
    .class(
      "plan-more cursor-pointer self-start px-3 py-1 text-left text-12 text-muted hover:text-strong",
    )
    .attr("type", "button")
    .on("click", PlanViewMessage.ToggledMore({ key }))
    .children(`${n} ${words}`)

/** What cannot move, in three columns, and what no bot carries. */
const BlockedLens = (ctx: Ctx) => {
  const { h, plan } = ctx
  const lens = blockedLens(plan)
  const nowMs = ctx.props.now
  const card = (task: TaskView, second: View.Input<PlanViewMessage, never>) =>
    h.li
      .key(task.id)
      .class("flex min-w-0 flex-col")
      .children(
        h.button
          .class(
            "plan-card flex min-w-0 cursor-pointer flex-col items-start gap-1 rounded-control px-3 py-2 text-left",
            rowClass(ctx, `task:${task.id}`),
          )
          .attr("type", "button")
          .on("click", PlanViewMessage.ClickedTask({ id: task.id }))
          .on("pointermove", () => focusOn(ctx, `task:${task.id}`))
          .children(
            h.span.class("w-full truncate-1 text-13 font-medium text-strong").children(task.title),
            h.span.class("w-full truncate-1 text-12 text-muted").children(second),
          ),
      )
  const areaOf = (task: TaskView) =>
    plan.areas.find((one) => one.id === task.areaId)?.name ?? "No area"
  const column = (
    title: string,
    sub: string,
    items: ReadonlyArray<View.Input<PlanViewMessage, never>>,
    n: number,
  ) =>
    h.section
      .class(
        "plan-column flex min-w-0 flex-col border-line not-first:border-l max-md:not-first:border-l-0",
      )
      .attr("aria-label", title)
      .children(
        h.div
          .class("flex flex-col gap-1 px-3 pb-2")
          .children(Kicker(h, title, n), h.span.class("text-12 text-muted").children(sub)),
        h.ul
          .class("flex flex-col")
          .children(
            ...(items.length === 0
              ? [h.li.class("px-3 py-2 text-12 text-muted").children("Nothing.")]
              : items),
          ),
      )
  const since = (at: number) => {
    const days = Math.floor((nowMs - at) / 86400000)
    return days > 0 ? `${days}d` : `${Math.max(1, Math.floor((nowMs - at) / 3600000))}h`
  }
  return h.div.class("plan-blocked flex flex-col").children(
    h.div.class("plan-columns border-b border-line pb-3").children(
      column(
        "On you",
        "who asks, where, how long",
        lens.onYou.map(({ task, block }) =>
          card(task, `${block.by} · ${areaOf(task)} · ${since(block.since)}`),
        ),
        lens.onYou.length,
      ),
      column(
        "Outside",
        "each with its nudge day",
        lens.outside.map(({ task, block }) =>
          card(
            task,
            `${block.who} · ${areaOf(task)} · ${since(block.since)}${
              block.nudgeOn ? ` · nudge ${dayLabel(block.nudgeOn, plan.today)}` : ""
            }`,
          ),
        ),
        lens.outside.length,
      ),
      column(
        "By another task",
        "and how that task stands",
        lens.byTask.map(({ task, block }) => {
          const before = plan.tasks.find((one) => one.id === block.taskId)
          const how = before ? standsOf(before, nowMs) : { kind: "none" as const }
          const words =
            how.kind === "none"
              ? statusWords[block.status].toLowerCase()
              : how.kind === "agent"
                ? (ctx.props.agents.find((one) => one.address === how.agent)?.title ?? how.agent)
                : how.text
          return card(task, `after ${block.title} · ${words}`)
        }),
        lens.byTask.length,
      ),
    ),
    lens.toRoute.length > 0 && ToRoute(ctx, lens.toRoute),
  )
}

/**
 * A task as a row: its box, its star, its title, its day and how it stands.
 * `where` adds its place (on Plan's lenses, where rows come from everywhere).
 */
const TaskRow = (
  ctx: Ctx,
  task: TaskView,
  options: { readonly where?: boolean; readonly parent?: string } = {},
) => {
  const { h, plan } = ctx
  const key = `task:${task.id}`
  const done = task.status === "done"
  const closed = !isOpen(task)
  return h.li
    .key(task.id)
    .class("min-w-0")
    .children(
      h.div
        .class(
          "plan-task-row min-h-row cursor-pointer rounded-control px-3",
          rowClass(ctx, key),
          closed && "opacity-60",
        )
        .attr("data-row", key)
        .attr("data-where", options.where ? "" : undefined)
        .attr("data-parent", options.parent)
        .on("click", PlanViewMessage.ClickedTask({ id: task.id }))
        .on("pointermove", () => focusOn(ctx, key))
        .children(
          h.input
            .class("plan-check size-glyph cursor-pointer accent-current")
            .attr("type", "checkbox")
            .attr("aria-label", done ? `Mark ${task.title} not done` : `Mark ${task.title} done`)
            .checked(done)
            .on("change", PlanViewMessage.CheckedTask({ id: task.id, done: !done })),
          StarButton(h, task),
          h.span
            .class("flex min-w-0 items-baseline gap-2")
            .children(
              h.span
                .class(
                  "plan-task-title truncate-1 text-13",
                  closed ? "text-muted line-through" : "text-strong",
                )
                .children(task.title),
              task.me &&
                h.span
                  .class("flex-none text-11 font-medium text-accent")
                  .attr("title", "Only you can do it")
                  .children("you"),
            ),
          options.where === true &&
            h.span.class("plan-task-where truncate-1 text-12 text-muted").children(task.where),
          h.span
            .class(
              "plan-task-day text-right font-mono text-11",
              task.overdue ? "text-bad" : "text-muted",
            )
            .children(task.due ? dayLabel(task.due, plan.today) : ""),
          h.span.class("plan-task-stands flex min-w-0 justify-end").children(StandsCell(ctx, task)),
        ),
    )
}

const StarButton = (h: H, task: TaskView) =>
  h.button
    .class(
      "plan-star grid size-glyph cursor-pointer place-items-center text-11 leading-none",
      task.starred ? "text-accent" : "text-faint hover:text-muted",
    )
    .attr("type", "button")
    .attr("aria-pressed", task.starred ? "true" : "false")
    .attr("aria-label", task.starred ? `Unstar ${task.title}` : `Star ${task.title}`)
    .on("click", PlanViewMessage.StarredTask({ id: task.id, starred: !task.starred }))
    .children(task.starred ? "★" : "☆")

/** How a task stands, in its row's last column: a live mark for whoever is on it, or why it waits. */
export const StandsCell = (ctx: { readonly h: H; readonly props: Props }, task: TaskView) => {
  const { h, props } = ctx
  const stands = standsOf(task, props.now)
  const line = (mark: View.Input<PlanViewMessage, never>, text: string, tone = "text-muted") =>
    h.span
      .class("plan-stands flex min-w-0 items-center gap-2 text-12", tone)
      .children(mark, h.span.class("truncate-1").children(text))
  switch (stands.kind) {
    case "you":
      return line(Mark(h, "needs-you"), stands.text, "text-ink")
    case "outside":
    case "task":
      return line(false, stands.text)
    case "me":
      return line(false, "you")
    case "agent": {
      const agent = props.agents.find(
        (one) => one.address === stands.agent || one.id === stands.agent,
      )
      return agent
        ? h.a
            .class(
              "plan-stands flex min-w-0 items-center gap-2 text-12 text-muted no-underline hover:text-strong",
            )
            .attr("href", href(agentRoute(agent.id)))
            .children(
              Mark(h, agent.mark as MarkKind),
              h.span.class("truncate-1").children(agent.title),
              h.span.class("flex-none font-mono text-11").children(agent.time),
            )
        : line(false, `agent ${stands.agent}`)
    }
    case "working": {
      const bot = props.bots.find((one) => one.name === stands.bot)
      const live = bot?.state === "working" || bot?.state === "running"
      return line(live ? Mark(h, "working") : false, live ? stands.text : stands.bot)
    }
    case "none":
      return false
  }
}

/** The crumbs over an area's or a project's title: each rung a link. */
const Crumbs = (h: H, rungs: ReadonlyArray<{ readonly label: string; readonly to: AppRoute }>) =>
  h.nav
    .class("plan-crumbs flex min-w-0 items-center gap-2 pt-6 text-13 text-muted max-md:pt-4")
    .attr("aria-label", "Where")
    .children(
      rungs.flatMap((rung, index) => [
        index > 0 && h.span.attr("aria-hidden", "true").children("›"),
        h.a
          .class("truncate-1 text-muted no-underline hover:text-strong")
          .attr("href", href(rung.to))
          .children(rung.label),
      ]),
    )

/** An area's or a project's head: crumbs, title, where it stands in a line, List | Board and + New. */
const Head = (
  ctx: Ctx,
  options: {
    readonly crumbs: ReadonlyArray<{ readonly label: string; readonly to: AppRoute }>
    readonly title: string
    readonly mark: HealthMark
    readonly line: ReadonlyArray<string | false>
  },
) => {
  const { h, model } = ctx
  return h.header.class("plan-head flex flex-col gap-2 border-b border-line pb-3").children(
    Crumbs(h, options.crumbs),
    h.div.class("flex min-w-0 flex-wrap items-center gap-3").children(
      // On a phone the title takes its own line, whole, and the buttons wrap under it.
      h.h1
        .class("plan-title min-w-0 flex-1 wrap-anywhere max-md:basis-full md:truncate-1")
        .children(options.title),
      Segmented(h, {
        label: "Layout",
        hook: "plan-layout",
        items: [
          {
            label: "List",
            on: model.layout === "list",
            message:
              model.layout === "list"
                ? PlanViewMessage.Focused({ index: focusOf(ctx.props, model) })
                : PlanViewMessage.ToggledLayout(),
            key: "list",
          },
          {
            label: "Board",
            on: model.layout === "board",
            message:
              model.layout === "board"
                ? PlanViewMessage.Focused({ index: focusOf(ctx.props, model) })
                : PlanViewMessage.ToggledLayout(),
            key: "board",
          },
        ],
      }),
      h.button
        .class("plan-blocked-only", buttonClass("secondary", model.blockedOnly))
        .attr("type", "button")
        .attr("aria-pressed", model.blockedOnly ? "true" : "false")
        .attr("title", "Only what is blocked · b")
        .on("click", PlanViewMessage.ToggledBlocked())
        .children("Blocked"),
      h.button
        .class("plan-new-task", buttonClass("secondary"))
        .attr("type", "button")
        .attr("title", "New task · ⌘E")
        .on("click", PlanViewMessage.ClickedNew())
        .children(Icon(h, "plus"), "Task"),
    ),
    h.p
      .class("plan-line flex min-w-0 items-center gap-2 text-13 text-muted")
      .children(
        HealthMarkOf(h, options.mark),
        h.span.class("truncate-1").children(options.line.filter(Boolean).join(" · ")),
      ),
  )
}

/** A two-column page: the list or board, and the panel at its right (under it, narrower). */
const TwoColumns = (
  h: H,
  main: View.Input<PlanViewMessage, never>,
  side: View.Input<PlanViewMessage, never>,
) =>
  h.div
    .class("plan-body flex min-w-0 items-start gap-8 pt-4 max-lg:flex-col max-lg:gap-6")
    .children(
      h.div.class("plan-main flex min-w-0 flex-1 flex-col max-lg:w-full").children(main),
      h.aside.class("plan-side flex flex-none flex-col gap-6").children(side),
    )

const SideSection = (
  h: H,
  title: string,
  count: number | undefined,
  rows: ReadonlyArray<View.Input<PlanViewMessage, never>>,
) =>
  h.section
    .class("plan-side-section flex flex-col")
    .attr("aria-label", title)
    .children(
      h.div
        .class("flex min-h-control items-center border-b border-line")
        .children(Kicker(h, title, count)),
      h.div.class("flex flex-col pt-1").children(...rows),
    )

const SideLine = (
  h: H,
  left: View.Input<PlanViewMessage, never>,
  right: View.Input<PlanViewMessage, never> = false,
) =>
  h.div
    .class("flex min-h-row items-center justify-between gap-3 text-13")
    .children(h.span.class("flex min-w-0 items-center gap-2 truncate-1").children(left), right)

/** The lead: its state, how much it carries, its open asks, its chat. */
const LeadPanel = (ctx: Ctx, lead: string | null, tasks: ReadonlyArray<TaskView>) => {
  const { h } = ctx
  if (lead === null)
    return SideSection(h, "Lead", undefined, [
      h.p.class("py-1 text-13 text-muted").children("No bot covers it, so its tasks are to route."),
    ])
  const bot = ctx.props.bots.find((one) => one.name === lead)
  const carried = tasks.filter((task) => isOpen(task) && task.carriedBy === lead)
  const inProgress = carried.filter((task) => task.status === "in_progress")
  const asks = bot?.asks ?? 0
  return SideSection(h, "Lead", undefined, [
    SideLine(h, [
      bot ? Mark(h, bot.state as MarkKind) : false,
      h.a
        .class("font-medium text-strong no-underline hover:underline")
        .attr("href", href(botRoute(lead)))
        .children(lead),
      bot && h.span.class("text-12 text-muted").children(bot.state.replace("-", " ")),
    ]),
    h.p
      .class("text-12 text-muted")
      .children(`carries ${carried.length} · ${inProgress.length} in progress`),
    inProgress[0] &&
      h.p.class("truncate-1 text-12 text-muted").children(`on: ${inProgress[0].title}`),
    ctx.model.botDay !== null &&
      h.p
        .class("plan-lead-today truncate-1 text-12 text-ink")
        .children(todayWords(ctx.model.botDay)),
    SideLine(
      h,
      h.span
        .class("text-12 text-muted")
        .children(asks === 0 ? "no asks open" : `${asks} ${asks === 1 ? "ask" : "asks"} open`),
      h.a
        .class("text-12 text-muted no-underline hover:text-strong")
        .attr("href", href(botRoute(lead, "chat")))
        .children("Open chat"),
    ),
  ])
}

/** What the lead did today, in a line: "today: closed 2, started 1, asked you 1". */
const todayWords = (day: { closed: number; started: number; added: number; asks: number }) => {
  const parts = [
    day.closed > 0 && `closed ${day.closed}`,
    day.started > 0 && `started ${day.started}`,
    day.added > 0 && `added ${day.added}`,
    day.asks > 0 && `asked you ${day.asks}`,
  ].filter(Boolean)
  return parts.length === 0 ? "today: nothing yet" : `today: ${parts.join(", ")}`
}

/** The agents working in the place's repos, live. */
const AgentsPanel = (ctx: Ctx, repos: ReadonlyArray<string>) => {
  const { h } = ctx
  const agents = ctx.props.agents.filter((agent) => repos.includes(agent.repo))
  if (agents.length === 0 && repos.length === 0) return false
  return SideSection(
    h,
    "Agents",
    agents.length,
    agents.length === 0
      ? [h.p.class("py-1 text-12 text-muted").children("None working in its repos.")]
      : agents.map((agent) =>
          h.a
            .key(agent.address)
            .class(
              "flex min-h-row items-center gap-2 rounded-control text-13 text-ink no-underline hover:text-strong",
            )
            .attr("href", href(agentRoute(agent.id)))
            .children(
              Mark(h, agent.mark as MarkKind),
              h.span.class("min-w-0 flex-1 truncate-1").children(agent.title),
              h.span.class("flex-none font-mono text-11 text-muted").children(agent.time),
            ),
        ),
  )
}

const ReposPanel = (h: H, repos: ReadonlyArray<string>) =>
  repos.length > 0 &&
  SideSection(
    h,
    "Repos",
    repos.length,
    repos.map((repo) =>
      h.div
        .key(repo)
        .class("flex min-h-row items-center font-mono text-12 text-ink")
        .children(repo),
    ),
  )

/** Where it stands: the open tasks by status, then how many wait, and on what. */
const StandingPanel = (h: H, tasks: ReadonlyArray<TaskView>, nowMs: number) => {
  const s = standing(tasks)
  const count = (n: number) =>
    h.span.class("font-mono text-12 tabular text-strong").children(String(n))
  const indent = (text: string) => h.span.class("pl-4 text-muted").children(text)
  return SideSection(h, "Where it stands", s.open, [
    SideLine(h, "in progress", count(s.inProgress)),
    SideLine(h, "todo", count(s.todo)),
    SideLine(h, "blocked", count(s.blocked)),
    s.onYou > 0 && SideLine(h, indent("on you"), count(s.onYou)),
    ...s.outside.map((one) =>
      SideLine(
        h,
        indent(`on ${one.who}`),
        h.span
          .class("font-mono text-12 tabular text-strong")
          .children(`${one.n} · ${Math.max(0, Math.floor((nowMs - one.since) / 86400000))}d`),
      ),
    ),
    s.byTask > 0 && SideLine(h, indent("by a task"), count(s.byTask)),
  ])
}

const AddLine = (h: H, label: string) =>
  h.button
    .class(
      "plan-add cursor-pointer self-start px-3 py-2 text-left text-13 text-muted hover:text-strong",
    )
    .attr("type", "button")
    .on("click", PlanViewMessage.ClickedNew())
    .children(`+ ${label}`)

/** An area: its projects, two lines each, then its loose tasks; the lead, agents and repos at the right. */
const AreaPage = (ctx: Ctx, area: AreaView) => {
  const { h, plan, model } = ctx
  const tasks = tasksAt(plan, { kind: "area", id: area.id })
  const open = projectsOf(plan, area.id)
  const closed = projectsOf(plan, area.id, "closed")
  const troubledN = open.filter((one) => troubled(one.health.mark)).length
  const loose = looseTasks(plan, area.id).filter(onlyBlocked(model))
  const shownLoose = shownOf(model, "loose", loose)
  const projects = model.projectsDone ? closed : open
  const main =
    model.layout === "board"
      ? Board(ctx, tasks)
      : h.div.class("flex flex-col gap-6").children(
          h.section
            .class("flex flex-col")
            .attr("aria-label", "Projects")
            .children(
              h.div
                .class("flex min-h-control items-center justify-between gap-3 border-b border-line")
                .children(
                  Kicker(h, "Projects", projects.length),
                  closed.length > 0 &&
                    Segmented(h, {
                      label: "Projects",
                      items: [
                        {
                          label: "Open",
                          on: !model.projectsDone,
                          message: model.projectsDone
                            ? PlanViewMessage.ToggledProjectsDone()
                            : PlanViewMessage.Focused({ index: focusOf(ctx.props, model) }),
                          key: "open",
                        },
                        {
                          label: `Done ${closed.length}`,
                          on: model.projectsDone,
                          message: model.projectsDone
                            ? PlanViewMessage.Focused({ index: focusOf(ctx.props, model) })
                            : PlanViewMessage.ToggledProjectsDone(),
                          key: "done",
                        },
                      ],
                    }),
                ),
              projects.length === 0
                ? h.p
                    .class("px-3 py-3 text-13 text-muted")
                    .children(model.projectsDone ? "Nothing delivered yet." : "No open projects.")
                : h.ul
                    .class("flex flex-col pt-1")
                    .children(projects.map((project) => ProjectRow(ctx, project))),
            ),
          h.section
            .class("flex flex-col")
            .attr("aria-label", "Tasks")
            .children(
              h.div
                .class("flex min-h-control items-center gap-3 border-b border-line")
                .children(
                  Kicker(h, "Tasks", loose.length),
                  h.span.class("text-12 text-muted").children(`in ${area.name}, in no project`),
                ),
              h.ul
                .class("flex flex-col pt-1")
                .children(shownLoose.map((task) => TaskRow(ctx, task))),
              shownLoose.length < loose.length &&
                MoreLine(
                  h,
                  "loose",
                  loose.length - shownLoose.length,
                  moreWords(loose.slice(shownLoose.length)),
                ),
              AddLine(h, "Add a task…"),
            ),
        )
  return Page(
    h,
    Head(ctx, {
      crumbs: [{ label: "Plan", to: planRoute() }],
      title: area.name,
      mark: area.health.mark,
      line: [
        area.health.reason,
        open.length > 0 && `${troubledN} of ${open.length} projects not on track`,
        area.lead ? `lead ${area.lead}` : "no bot covers it",
      ],
    }),
    TwoColumns(h, main, [
      LeadPanel(ctx, area.lead, tasks),
      AgentsPanel(ctx, reposOf(plan, { kind: "area", id: area.id })),
      ReposPanel(h, reposOf(plan, { kind: "area", id: area.id })),
    ]),
  )
}

/** A project on its area's page: what it is, then why it has its mark. */
const ProjectRow = (ctx: Ctx, project: ProjectView) => {
  const { h, plan, model } = ctx
  const key = `project:${project.id}`
  const peeked = model.peeked.includes(key)
  const scope = project.pace.scope
  return h.li
    .key(project.id)
    .class("flex flex-col")
    .children(
      h.div
        .class("flex cursor-pointer flex-col gap-1 rounded-control px-3 py-2", rowClass(ctx, key))
        .attr("data-row", key)
        .on("click", PlanViewMessage.ToggledPeek({ key }))
        .on("pointermove", () => focusOn(ctx, key))
        .children(
          h.div.class("plan-project-row").children(
            HealthMarkOf(h, project.health.mark),
            h.a
              .class("truncate-1 text-14 font-medium text-strong no-underline hover:underline")
              .attr("href", href(projectRoute(project.id)))
              .children(projectName(project)),
            h.span
              .class("text-right font-mono text-11 text-muted")
              .children(project.target ? shortDate(project.target) : ""),
            h.span
              .class("text-right font-mono text-11 text-muted")
              .children(`${project.doneCount} of ${scope}`),
          ),
          h.div
            .class("plan-project-row")
            .children(
              h.span,
              h.span.class("truncate-1 text-12 text-muted").children(project.health.reason),
              h.span,
              Spark(h, project.pace.closedWeeks, "text-right"),
            ),
        ),
      peeked &&
        h.ul
          .class("flex flex-col pl-6")
          .children(
            projectPeek(plan, model, project.id).map((task) => TaskRow(ctx, task, { parent: key })),
          ),
    )
}

/** A project: its tasks by milestone (or as a board), and where it stands at the right. */
const ProjectPage = (ctx: Ctx, project: ProjectView) => {
  const { h, plan, model } = ctx
  const area = plan.areas.find((one) => one.id === project.areaId)
  const tasks = tasksAt(plan, { kind: "project", id: project.id })
  const sections = byMilestone(plan, project.id)
  const left = project.pace.scope - project.pace.done
  const main =
    model.layout === "board"
      ? Board(ctx, tasks)
      : h.div.class("flex flex-col gap-4").children(
          sections.map((section) => {
            const key = `ms:${section.milestone?.id ?? "none"}`
            const fold = folded(model, section, plan.today)
            const visible = section.tasks.filter(onlyBlocked(model))
            const shown = shownOf(model, key, visible)
            const late = section.milestone?.due
              ? section.milestone.due < plan.today && section.done < section.total
              : false
            return h.section
              .key(key)
              .class("flex flex-col")
              .attr("aria-label", section.milestone?.name ?? "No milestone")
              .children(
                h.button
                  .class(
                    "plan-ms flex min-h-control w-full cursor-pointer items-center gap-3 border-b border-line px-1 text-left hover:text-strong",
                  )
                  .attr("type", "button")
                  .attr("aria-expanded", fold ? "false" : "true")
                  .on("click", PlanViewMessage.ToggledPeek({ key }))
                  .children(
                    h.span
                      .class(
                        "caret grid w-gutter flex-none scale-75 place-items-center text-muted transition-transform",
                        !fold && "rotate-90",
                      )
                      .attr("aria-hidden", "true")
                      .children(Icon(h, "chevron")),
                    h.span
                      .class("min-w-0 flex-1 truncate-1 text-13 font-medium text-strong")
                      .children(section.milestone?.name ?? "No milestone"),
                    h.span
                      .class("font-mono text-11 text-muted")
                      .children(section.milestone?.due ? shortDate(section.milestone.due) : ""),
                    h.span
                      .class("plan-ms-count text-right font-mono text-11 text-muted")
                      .children(`${section.done} of ${section.total}`),
                    h.span
                      .class(
                        "plan-ms-state truncate-1 text-right text-12",
                        late ? "text-bad" : "text-muted",
                      )
                      .children(milestoneState(section, plan.today)),
                  ),
                !fold &&
                  h.ul
                    .class("flex flex-col pt-1")
                    .children(
                      shown.length === 0 && visible.length === 0
                        ? h.li
                            .class("px-3 py-1 text-12 text-muted")
                            .children(model.blockedOnly ? "Nothing blocked." : "Nothing open.")
                        : shown.map((task) => TaskRow(ctx, task)),
                    ),
                !fold &&
                  shown.length < visible.length &&
                  MoreLine(
                    h,
                    key,
                    visible.length - shown.length,
                    moreWords(visible.slice(shown.length)),
                  ),
              )
          }),
          AddLine(h, "Add a task…"),
        )
  return Page(
    h,
    Head(ctx, {
      crumbs: [
        { label: "Plan", to: planRoute() },
        ...(area ? [{ label: area.name, to: areaRoute(area.id) }] : []),
      ],
      title: projectName(project),
      mark: project.health.mark,
      line: [
        project.health.reason,
        project.client !== null && `client ${project.client}`,
        project.target !== null && `target ${shortDate(project.target)}`,
        `${project.pace.done} of ${project.pace.scope} · ${left} left`,
        project.ledBy ? `lead ${project.ledBy}` : "to route",
      ],
    }),
    PaceAndUpdate(ctx, project),
    TwoColumns(h, main, [
      LeadPanel(ctx, project.ledBy, tasks),
      StandingPanel(h, tasks, ctx.props.now),
      AgentsPanel(ctx, project.repos),
      ReposPanel(h, project.repos),
    ]),
  )
}

/**
 * PACE and UPDATE, one line each under a project's head; [Open] puts the
 * burnup, the numbers under it and every written update in place.
 */
const PaceAndUpdate = (ctx: Ctx, project: ProjectView) => {
  const { h, plan, model } = ctx
  const latest = project.latestUpdate
  const label = (text: string) =>
    h.span.class(kickerClass, "plan-line-label flex-none").children(text)
  const count = model.updates?.length
  const paceRow = h.div
    .class("plan-pace-line flex min-h-row min-w-0 items-center gap-3 text-13")
    .children(
      label("Pace"),
      h.span.class("min-w-0 truncate-1 text-ink").children(paceLine(project)),
      againstTarget(project)?.includes("after") === true &&
        h.span.class("flex-none text-12 text-warn").children(againstTarget(project)),
      Spark(h, project.pace.closedWeeks, "flex-none max-md:hidden"),
      h.button
        .class("plan-pace-open ml-auto flex-none", buttonClass("quiet", model.paceOpen))
        .attr("type", "button")
        .attr("aria-expanded", model.paceOpen ? "true" : "false")
        .on("click", PlanViewMessage.ToggledPace())
        .children(model.paceOpen ? "Close" : "Open"),
    )
  const updateRow = h.div
    .class("plan-update-line-row flex min-h-row min-w-0 items-center gap-3 text-13")
    .children(
      label("Update"),
      latest === null
        ? h.span.class("min-w-0 truncate-1 text-muted").children("None written yet.")
        : h.span
            .class("min-w-0 truncate-1 text-ink")
            .children(
              h.span
                .class("text-muted")
                .children(
                  `${dayLabel(dayOf(latest.at, zoneOf(plan)), plan.today)} · ${byWords(latest.by)}: `,
                ),
              `"${[latest.moved, latest.next, latest.inTheWay].filter((one) => one !== "").join(" ")}"`,
            ),
      h.button
        .class("plan-write-update ml-auto flex-none", buttonClass("quiet"))
        .attr("type", "button")
        .on("click", PlanViewMessage.StartedUpdate())
        .children("Write one"),
      latest !== null &&
        h.button
          .class("plan-all-updates flex-none", buttonClass("quiet"))
          .attr("type", "button")
          .on("click", PlanViewMessage.ToggledPace())
          .children(count === undefined ? "All" : `All ${count}`),
    )
  return h.section
    .class("plan-pace flex flex-col border-b border-line py-2")
    .attr("aria-label", "Pace and updates")
    .children(
      paceRow,
      updateRow,
      model.paceOpen &&
        h.div
          .class("plan-pace-panel flex flex-col gap-6 pt-4 pb-2")
          .children(
            h.div
              .class("plan-pace-grid")
              .children(Burnup(h, project, plan.today), PaceStats(h, project)),
            UpdatesList(ctx, project),
          ),
    )
}

const UpdatesList = (ctx: Ctx, project: ProjectView) => {
  const { h, plan, model } = ctx
  const updates = model.updates
  const draft = model.writing
  return h.section
    .class("plan-updates flex flex-col")
    .attr("aria-label", "Updates")
    .children(
      h.div
        .class("flex min-h-control items-center gap-3 border-b border-line")
        .children(
          Kicker(h, "Updates", updates?.length),
          draft === null &&
            h.button
              .class("ml-auto", buttonClass("secondary"))
              .attr("type", "button")
              .on("click", PlanViewMessage.StartedUpdate())
              .children("Write an update"),
        ),
      draft !== null &&
        h.form
          .class("plan-update-form flex flex-col gap-2 border-b border-line py-3")
          .on("submit", PlanViewMessage.SubmittedUpdate(), { preventDefault: true })
          .children(
            h.div.class("flex flex-wrap items-center gap-3").children(
              h.span.class("text-12 text-muted").children("Mark"),
              Segmented(h, {
                label: "Mark",
                hook: "plan-update-mark",
                items: (["on_track", "at_risk", "off_track"] as const).map((mark) => ({
                  key: mark,
                  label: markWords[mark],
                  on: draft.mark === mark,
                  message: PlanViewMessage.PickedUpdateMark({ mark }),
                })),
              }),
              h.span.class("text-12 text-muted").children(`now ${markWords[project.health.mark]}`),
            ),
            ...(
              [
                ["moved", "Moved", "What shipped or moved forward"],
                ["next", "Next", "What comes next, with days"],
                ["inTheWay", "In the way", "What blocks it, and on whom"],
              ] as const
            ).map(([field, name, hint]) =>
              h.label
                .key(field)
                .class("plan-update-line items-start text-13")
                .children(
                  h.span.class("pt-1 text-12 text-muted").children(name),
                  h.textarea
                    .class(areaClass("plan-update-text"))
                    .attr("rows", "2")
                    .attr("placeholder", hint)
                    .attr("aria-label", name)
                    .value(draft[field])
                    .on("input", ({ value }) =>
                      PlanViewMessage.EditedUpdate({ field, text: value }),
                    ),
                ),
            ),
            h.div.class("flex flex-wrap items-center gap-2").children(
              h.button
                .class(buttonClass("primary"))
                .attr("type", "submit")
                .attr("aria-busy", draft.posting ? "true" : undefined)
                .children(draft.posting ? "Posting…" : "Post the update"),
              h.button
                .class(buttonClass("secondary"))
                .attr("type", "button")
                .on("click", PlanViewMessage.CancelledUpdate())
                .children("Cancel"),
              draft.problem !== null &&
                h.span.class("text-12 text-bad").attr("role", "alert").children(draft.problem),
            ),
          ),
      updates === null
        ? h.p
            .class("py-2 text-12 text-muted")
            .children(
              model.updatesError === null
                ? "Loading…"
                : `Updates did not load: ${model.updatesError}`,
            )
        : updates.length === 0
          ? h.p
              .class("py-2 text-12 text-muted")
              .children("No updates yet. Its lead writes one on Fridays.")
          : h.div
              .class("flex flex-col divide-y divide-line")
              .children(
                ...updates.map((update, index) =>
                  UpdateEntry(h, update, plan.today, index < 2, zoneOf(plan)),
                ),
              ),
    )
}

const dragType = "application/x-lasso-task"

/** The four statuses as columns; Done and Cancelled a count that opens in place. Blocked is a line on a card. */
const Board = (ctx: Ctx, tasks: ReadonlyArray<TaskView>) => {
  const { h, plan, model } = ctx
  const columns = boardColumns(tasks.filter(onlyBlocked(model)))
  const card = (task: TaskView) => {
    const key = `task:${task.id}`
    const stands = StandsCell(ctx, task)
    const blocked = task.blocks.length > 0
    return h.li
      .key(task.id)
      .class("min-w-0")
      .children(
        h.div
          .class(
            "plan-board-card flex cursor-grab flex-col gap-1 rounded-control border border-line bg-plate px-3 py-2",
            ctx.focusKey === key ? "border-outline bg-here" : "hover:border-outline",
          )
          .draggable({ [dragType]: task.id }, { effectAllowed: "move" })
          .attr("data-row", key)
          // A card is a button to its task, reached by Tab as a row is.
          .attr("role", "button")
          .attr("tabindex", "0")
          .attr(
            "aria-label",
            `${task.title}${blocked ? ", blocked" : ""}${task.due ? `, due ${dayLabel(task.due, plan.today)}` : ""}`,
          )
          .attr("aria-current", ctx.focusKey === key ? "true" : undefined)
          .on("click", PlanViewMessage.ClickedTask({ id: task.id }))
          // Enter is the page's key and opens the focused card; Space opens it as a button does.
          .on("keydown", ({ key: pressed }) =>
            pressed === " " ? PlanViewMessage.ClickedTask({ id: task.id }) : undefined,
          )
          .on("focus", () => focusOn(ctx, key))
          .on("pointermove", () => focusOn(ctx, key))
          .children(
            h.span
              .class("flex min-w-0 items-baseline gap-2")
              .children(
                task.starred && h.span.class("flex-none text-11 text-accent").children("★"),
                h.span.class("line-clamp-2 text-13 text-strong wrap-anywhere").children(task.title),
              ),
            (task.due !== null || stands !== false) &&
              h.span
                .class("flex min-w-0 items-center gap-2 text-12 text-muted")
                .children(
                  task.due &&
                    h.span
                      .class(
                        "flex-none font-mono text-11",
                        task.overdue ? "text-bad" : "text-muted",
                      )
                      .children(dayLabel(task.due, plan.today)),
                  blocked && h.span.class("flex-none text-warn").children("blocked:"),
                  stands,
                ),
          ),
      )
  }
  return h.div.class("plan-board border-t border-line").children(
    statuses.map((status) => {
      const list = columns[status]
      const closed = !isOpen({ status })
      const open = !closed || model.closedOpen.includes(status)
      return h.section
        .key(status)
        .class(
          "plan-board-col flex min-h-row min-w-0 flex-col gap-2 border-line px-2 py-2 not-first:border-l max-md:not-first:border-l-0",
        )
        .attr("aria-label", statusWords[status])
        .dropTarget({ accepts: [dragType], dropEffect: "move" })
        .on("drop", ({ data }) => {
          const id = data[dragType]
          return id ? PlanViewMessage.DroppedTask({ id, status }) : undefined
        })
        .children(
          h.div.class("flex min-h-control items-center justify-between gap-2 px-1").children(
            Kicker(h, statusWords[status], list.length),
            closed &&
              list.length > 0 &&
              h.button
                .class("plan-closed-toggle cursor-pointer text-12 text-muted hover:text-strong")
                .attr("type", "button")
                .attr("aria-expanded", open ? "true" : "false")
                .on("click", PlanViewMessage.ToggledClosed({ status }))
                .children(open ? "▾ hide" : "▸ show"),
          ),
          open
            ? h.ul.class("flex flex-col gap-2").children(list.map(card))
            : list.length > 0 &&
                h.div.class("flex flex-col gap-1 px-1").children(
                  h.span
                    .class(kickerClass)
                    .children(status === "done" ? "Last done" : "Last cancelled"),
                  list.slice(0, 2).map((task) =>
                    h.button
                      .key(task.id)
                      .class("flex min-w-0 cursor-pointer flex-col items-start text-left")
                      .attr("type", "button")
                      .on("click", PlanViewMessage.ClickedTask({ id: task.id }))
                      .children(
                        h.span.class("w-full truncate-1 text-12 text-ink").children(task.title),
                        h.span.class("text-11 text-muted").children(task.carriedBy ?? ""),
                      ),
                  ),
                ),
        )
    }),
  )
}
