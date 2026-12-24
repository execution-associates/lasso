// The weekly review (§4g): one page, seven short lists, the ten minutes a week
// that keep the dates under the marks true. j/k move through the rows that can
// be acted on, the digits act on the row as Now's cards do, `a` cancels every
// stale todo at once, and Mark reviewed says it was read through.
import { Command, Router, UiSchema, type View } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { PlanSnapshot, Review, type RhythmView, type TaskView } from "@throne/protocol"
import { Effect, Schema } from "effect"
import { AppRoute, href, planRoute, projectRoute } from "../routes.ts"
import { buttonClass } from "../ui/Button.ts"
import { Kicker } from "../ui/Kicker.ts"
import { Loading } from "../ui/Loading.ts"
import { HealthMarkOf, ShowPlanRow } from "./PlanView.ts"
import { cadenceWord, mondayOf, stripOf } from "./rhythms.ts"
import { getReview, markReviewed, TaskChange, updateTasks } from "./client.ts"
import { addDays, dayLabel, dayOf, daysBetween, longDate, shortDate, zoneOf } from "./days.ts"
import { byWords, markWords, sparkline } from "./lens.ts"

export const ReviewMessage = UiSchema.TaggedEnum({
  Loaded: { review: Review },
  Failed: { reason: Schema.String },
  MovedFocus: { by: Schema.Number },
  /** pointer: the pointer passed over it, so its focus goes when the pointer leaves; a click keeps it. */
  Focused: { index: Schema.Number, pointer: Schema.Boolean },
  LeftRow: { key: Schema.String },
  OpenedRowMenu: { id: Schema.String, x: Schema.Number, y: Schema.Number },
  /** A rhythm row's right click or long press. */
  OpenedRhythmRowMenu: { id: Schema.String, x: Schema.Number, y: Schema.Number },
  Pressed: { digit: Schema.Number },
  PressedEnter: {},
  Acted: { section: Schema.String, id: Schema.String, digit: Schema.Number },
  CancelledAllStale: {},
  Bulked: { said: Schema.String },
  FailedBulk: { reason: Schema.String },
  ClickedReviewed: {},
  Reviewed: { at: Schema.Number },
})
export type ReviewMessage = typeof ReviewMessage.Type

export const ReviewEvents = UiSchema.TaggedEnum({
  ChangedTask: { id: Schema.String, change: TaskChange },
  /** A row's right click or long press: the task's menu, drawn by the App. */
  OpenedTaskMenu: { id: Schema.String, x: Schema.Number, y: Schema.Number },
  /** A rhythm row's right click or long press: its menu, drawn by the App. */
  OpenedRhythmMenu: { id: Schema.String, x: Schema.Number, y: Schema.Number },
  OpenedTask: { id: Schema.String },
  /** A write the page made itself: its words, and the Plan to load again. */
  Wrote: { said: Schema.String },
  Failed: { reason: Schema.String },
})

const LoadReview = Command.make("plan/LoadReview", {}, () =>
  Effect.promise(async () => {
    const got = await getReview()
    return got.ok
      ? ReviewMessage.Loaded({ review: got.value })
      : ReviewMessage.Failed({ reason: got.reason })
  }),
)

const Bulk = Command.make(
  "plan/Bulk",
  { args: { ids: Schema.Array(Schema.String), change: TaskChange, keep: Schema.Boolean } },
  ({ ids, change, keep }) =>
    Effect.promise(async () => {
      const got = await updateTasks(ids, keep ? { ...change, keep: true } : change)
      return got.ok
        ? ReviewMessage.Bulked({ said: got.value.said })
        : ReviewMessage.FailedBulk({ reason: got.reason })
    }),
)

const MarkReviewed = Command.make("plan/MarkReviewed", {}, () =>
  Effect.promise(async () => {
    const got = await markReviewed()
    return got.ok
      ? ReviewMessage.Reviewed({ at: got.value.lastReviewedAt })
      : ReviewMessage.FailedBulk({ reason: got.reason })
  }),
)

/** A digit on the focused row: the same as pressing that row's button. */
const ActOn = Command.make(
  "plan/ReviewAct",
  { args: { section: Schema.String, id: Schema.String, digit: Schema.Number } },
  ({ section, id, digit }) => Effect.succeed(ReviewMessage.Acted({ section, id, digit })),
)

const ReviewModel = Schema.Struct({
  review: Schema.NullOr(Review),
  error: Schema.NullOr(Schema.String),
  focus: Schema.Number,
  /** The focus follows the pointer, not a key or a click. */
  pointed: Schema.Boolean,
  /** Rows acted on, gone from their list until the review is read again. */
  done: Schema.Array(Schema.String),
})
type ReviewModel = typeof ReviewModel.Type

type Section = "slipped" | "stalled" | "toRoute" | "prune" | "updates" | "nextWeek"

/** A row the keys can stand on. */
interface Row {
  readonly section: Section
  readonly id: string
  readonly key: string
}

/** The lists as shown: what was acted on leaves its list. */
const listsOf = (review: Review, done: ReadonlyArray<string>) => {
  const keep = (section: Section) => (task: TaskView) => !done.includes(`${section}:${task.id}`)
  return {
    slipped: review.slipped.filter(keep("slipped")),
    stalled: review.stalled.filter(keep("stalled")),
    toRoute: review.toRoute.filter(keep("toRoute")),
    prune: review.prune.filter(keep("prune")),
  }
}

export const reviewRows = (
  review: Review | null,
  done: ReadonlyArray<string>,
): ReadonlyArray<Row> => {
  if (review === null) return []
  const lists = listsOf(review, done)
  const rows = (section: Section, ids: ReadonlyArray<string>) =>
    ids.map((id) => ({ section, id, key: `${section}:${id}` }))
  return [
    ...rows(
      "slipped",
      lists.slipped.map((one) => one.id),
    ),
    ...rows(
      "stalled",
      lists.stalled.map((one) => one.id),
    ),
    ...rows(
      "toRoute",
      lists.toRoute.map((one) => one.id),
    ),
    ...rows(
      "prune",
      lists.prune.map((one) => one.id),
    ),
    ...rows(
      "updates",
      review.updates.map((one) => one.id),
    ),
    ...rows(
      "nextWeek",
      review.nextWeek.map((one) => `${one.kind}:${one.id}:${one.day}`),
    ),
  ]
}

/** Each list's keys, as its head shows them; the bots fill To route's. */
const keysOf = (section: Section, bots: ReadonlyArray<string>): ReadonlyArray<string> => {
  switch (section) {
    case "slipped":
      return ["+1d", "+1w", "move", "cancel"]
    case "stalled":
      return ["nudge today", "call it", "cancel"]
    case "toRoute":
      return [...bots.slice(0, 8), "cancel"]
    case "prune":
      return ["cancel", "keep", "date it"]
    default:
      return []
  }
}

/** What a digit on a row does: a change to the task, a sheet to open, or nothing. */
const actionOf = (
  section: Section,
  digit: number,
  task: TaskView | undefined,
  bots: ReadonlyArray<string>,
  today: string,
):
  | { readonly kind: "change"; readonly change: TaskChange }
  | { readonly kind: "keep" }
  | { readonly kind: "open" }
  | null => {
  if (task === undefined) return null
  const base = task.due !== null && task.due > today ? task.due : today
  switch (section) {
    case "slipped":
      return digit === 1
        ? { kind: "change", change: { due: addDays(base, 1) } }
        : digit === 2
          ? { kind: "change", change: { due: addDays(base, 7) } }
          : digit === 3
            ? { kind: "open" }
            : digit === 4
              ? { kind: "change", change: { status: "cancelled" } }
              : null
    case "stalled":
      return digit === 1 && task.outside
        ? { kind: "change", change: { outside: { who: task.outside.who, nudgeOn: today } } }
        : digit === 2
          ? { kind: "change", change: { outside: null } }
          : digit === 3
            ? { kind: "change", change: { status: "cancelled" } }
            : null
    case "toRoute": {
      const routed = bots.slice(0, 8)
      if (digit >= 1 && digit <= routed.length)
        return { kind: "change", change: { owner: routed[digit - 1]! } }
      return digit === routed.length + 1
        ? { kind: "change", change: { status: "cancelled" } }
        : null
    }
    case "prune":
      return digit === 1
        ? { kind: "change", change: { status: "cancelled" } }
        : digit === 2
          ? { kind: "keep" }
          : digit === 3
            ? { kind: "open" }
            : null
    default:
      return null
  }
}

const taskIn = (review: Review, section: Section, id: string): TaskView | undefined =>
  section === "slipped" || section === "stalled" || section === "toRoute" || section === "prune"
    ? review[section].find((one) => one.id === id)
    : undefined

const go = (route: AppRoute) => Router.push(AppRoute, route).pipe(Command.asNoop)

export const ReviewView = Html.component({
  name: "ReviewView",
  props: Schema.Struct({
    plan: Schema.NullOr(PlanSnapshot),
    now: Schema.Number,
    bots: Schema.Array(Schema.String),
    covered: Schema.Boolean,
  }),
  model: ReviewModel,
  message: ReviewMessage,
  events: ReviewEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({ review: null, error: null, focus: -1, pointed: false, done: [] }).run(
      LoadReview.make(),
    ),
  update: {
    Loaded: ($, { review }) => $.evolve({ review, error: null, done: [] }),
    Failed: ($, { reason }) => $.evolve({ error: reason }),
    MovedFocus: ($, { by }) => {
      const count = reviewRows($.model.review, $.model.done).length
      if (count === 0) return $.model
      const from = $.model.focus < 0 ? (by > 0 ? -1 : count) : $.model.focus
      const focus = Math.min(count - 1, Math.max(0, from + by))
      const key = reviewRows($.model.review, $.model.done)[focus]?.key
      const moved = $.evolve({ focus, pointed: false })
      return key === undefined ? moved : moved.run(ShowPlanRow.make({ key }).pipe(Command.asNoop))
    },
    Focused: ($, { index, pointer }) =>
      pointer && index === $.model.focus ? $.model : $.evolve({ focus: index, pointed: pointer }),
    OpenedRowMenu: ($, { id, x, y }) => $.emit(ReviewEvents.OpenedTaskMenu({ id, x, y })),
    OpenedRhythmRowMenu: ($, { id, x, y }) => $.emit(ReviewEvents.OpenedRhythmMenu({ id, x, y })),
    LeftRow: ($, { key }) =>
      $.model.pointed && reviewRows($.model.review, $.model.done)[$.model.focus]?.key === key
        ? $.evolve({ focus: -1, pointed: false })
        : $.model,
    Pressed: ($, { digit }) => {
      const row = reviewRows($.model.review, $.model.done)[$.model.focus]
      return row === undefined
        ? $.model
        : $.run(ActOn.make({ section: row.section, id: row.id, digit }))
    },
    PressedEnter: ($) => {
      const review = $.model.review
      const row = reviewRows(review, $.model.done)[$.model.focus]
      if (review === null || row === undefined) return $.model
      if (row.section === "updates") {
        const update = review.updates.find((one) => one.id === row.id)
        return update ? $.run(go(projectRoute(update.projectId))) : $.model
      }
      if (row.section === "nextWeek") {
        const [kind, id] = row.id.split(":")
        const milestone = $.props.plan?.milestones.find((one) => one.id === id)
        const projectId =
          kind === "milestone" ? milestone?.projectId : kind === "project" ? id : undefined
        return projectId ? $.run(go(projectRoute(projectId))) : $.model
      }
      return $.emit(ReviewEvents.OpenedTask({ id: row.id }))
    },
    Acted: ($, { section, id, digit }) => {
      const review = $.model.review
      const plan = $.props.plan
      if (review === null || plan === null) return $.model
      const task = taskIn(review, section as Section, id)
      const action = actionOf(section as Section, digit, task, $.props.bots, plan.today)
      if (action === null) return $.model
      if (action.kind === "open") return $.emit(ReviewEvents.OpenedTask({ id }))
      const done = $.evolve({ done: [...$.model.done, `${section}:${id}`] })
      return action.kind === "keep"
        ? done.run(Bulk.make({ ids: [id], change: {}, keep: true }))
        : done.emit(ReviewEvents.ChangedTask({ id, change: action.change }))
    },
    CancelledAllStale: ($) => {
      const review = $.model.review
      if (review === null) return $.model
      const ids = listsOf(review, $.model.done).prune.map((one) => one.id)
      if (ids.length === 0) return $.model
      return $.evolve({ done: [...$.model.done, ...ids.map((id) => `prune:${id}`)] }).run(
        Bulk.make({ ids, change: { status: "cancelled" }, keep: false }),
      )
    },
    Bulked: ($, { said }) => $.emit(ReviewEvents.Wrote({ said })),
    FailedBulk: ($, { reason }) => $.emit(ReviewEvents.Failed({ reason })).run(LoadReview.make()),
    ClickedReviewed: ($) => $.run(MarkReviewed.make()),
    Reviewed: ($, { at }) =>
      $.evolve({
        review: $.model.review === null ? null : { ...$.model.review, lastReviewedAt: at },
      }).emit(ReviewEvents.Wrote({ said: "Marked the week reviewed." })),
  },
  subscriptions: ({ props }) =>
    props.covered
      ? []
      : [
          HtmlSubscription.shortcuts([
            { key: "j", message: ReviewMessage.MovedFocus({ by: 1 }) },
            { key: "k", message: ReviewMessage.MovedFocus({ by: -1 }) },
            { key: "ArrowDown", message: ReviewMessage.MovedFocus({ by: 1 }) },
            { key: "ArrowUp", message: ReviewMessage.MovedFocus({ by: -1 }) },
            { key: "Enter", message: ReviewMessage.PressedEnter() },
            { key: "a", message: ReviewMessage.CancelledAllStale() },
            ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => ({
              key: String(digit),
              message: ReviewMessage.Pressed({ digit }),
            })),
          ]),
        ],
  view: (h, model) => {
    const props = h.props
    const review = model.review
    const plan = props.plan
    const frame = (...children: ReadonlyArray<View.Input<ReviewMessage, never>>) =>
      h.div
        .class("view view-review ground flex h-full min-h-0 flex-col")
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
    if (review === null || plan === null)
      return frame(
        model.error === null
          ? Loading(h, "Loading the week…")
          : h.p
              .class("py-8 text-14 text-muted")
              .children(`The review did not load: ${model.error}`),
      )
    const rows = reviewRows(review, model.done)
    const focusKey = rows[model.focus]?.key
    const ctx: Ctx = { h, review, plan, model, rows, focusKey, bots: props.bots, now: props.now }
    const lists = listsOf(review, model.done)
    const reviewedDay =
      review.lastReviewedAt === null ? null : dayOf(review.lastReviewedAt, zoneOf(plan))
    return frame(
      h.nav
        .class("plan-crumbs flex items-center gap-2 pt-6 text-13 text-muted max-md:pt-4")
        .children(
          h.a
            .class("text-muted no-underline hover:text-strong")
            .attr("href", href(planRoute()))
            .children("Plan"),
          h.span.attr("aria-hidden", "true").children("›"),
          h.span.children("Review"),
        ),
      h.header.class("flex flex-wrap items-center gap-3 border-b border-line pb-3").children(
        h.h1.class("plan-title min-w-0 flex-1").children(`Week of ${shortDate(review.weekOf)}`),
        h.span
          .class("text-12 text-muted")
          .children(
            reviewedDay === null
              ? "never reviewed"
              : `last reviewed ${dayLabel(reviewedDay, plan.today)}`,
          ),
        h.button
          .class("plan-mark-reviewed", buttonClass("primary"))
          .attr("type", "button")
          .on("click", ReviewMessage.ClickedReviewed())
          .children(
            reviewedDay !== null && daysBetween(reviewedDay, plan.today) === 0
              ? "Reviewed today"
              : "Mark reviewed",
          ),
      ),
      Delivered(ctx),
      TaskList(
        ctx,
        "slipped",
        2,
        "Slipped",
        "a new day, another bot, or cancel",
        lists.slipped,
        (task) =>
          task.due === null
            ? (task.carriedBy ?? "to route")
            : `${daysBetween(task.due, plan.today)}d overdue · ${task.carriedBy ?? "to route"}`,
      ),
      review.rhythms !== undefined && review.rhythms.length > 0 && Rhythms(ctx, review.rhythms),
      TaskList(
        ctx,
        "stalled",
        3,
        "Stalled",
        "blocked outside for over a week",
        lists.stalled,
        (task) => {
          const since = task.blocks.find((block) => block.kind === "outside")
          return since && since.kind === "outside"
            ? `${since.who} · ${Math.floor((props.now - since.since) / 86400000)}d`
            : ""
        },
      ),
      TaskList(ctx, "toRoute", 4, "To route", "no bot covers these", lists.toRoute, (task) =>
        task.due ? dayLabel(task.due, plan.today) : "",
      ),
      TaskList(
        ctx,
        "prune",
        5,
        "Prune",
        "todos nobody has touched in 30 days",
        lists.prune,
        (task) => `${Math.floor((props.now - task.touchedAt) / 86400000)}d`,
        lists.prune.length > 1 &&
          h.button
            .class("plan-cancel-all", buttonClass("quiet"))
            .attr("type", "button")
            .attr("aria-keyshortcuts", "a")
            .on("click", ReviewMessage.CancelledAllStale())
            .children(`a  cancel all ${lists.prune.length}`),
      ),
      Updates(ctx),
      NextWeek(ctx),
    )
  },
})

type H = Html.H<ReviewMessage>

interface Ctx {
  readonly h: H
  readonly review: Review
  readonly plan: PlanSnapshot
  readonly model: ReviewModel
  readonly rows: ReadonlyArray<Row>
  readonly focusKey: string | undefined
  readonly bots: ReadonlyArray<string>
  readonly now: number
}

const focusOn = (ctx: Ctx, key: string, pointer = true) => {
  const index = ctx.rows.findIndex((one) => one.key === key)
  return index < 0 ? undefined : ReviewMessage.Focused({ index, pointer })
}

/** A list's head: its number, its name and count, what it is, and its keys. */
const Head = (
  ctx: Ctx,
  n: number,
  title: string,
  count: number | undefined,
  what: string,
  keys: ReadonlyArray<string>,
  extra: View.Input<ReviewMessage, never> = false,
) => {
  const { h } = ctx
  return h.div
    .class("flex min-h-control flex-wrap items-center gap-x-3 gap-y-1 border-b border-line")
    .children(
      h.span.class("w-4 font-mono text-12 text-muted").children(String(n)),
      Kicker(h, title, count),
      h.span.class("min-w-0 flex-1 truncate-1 text-12 text-muted max-md:hidden").children(what),
      h.span.class("hidden flex-1 max-md:block"),
      ...keys.map((key, index) =>
        h.span
          .key(key)
          .class("rounded-chip border border-line px-1 font-mono text-11 text-muted")
          .children(`${index + 1} ${key}`),
      ),
      extra,
    )
}

const Delivered = (ctx: Ctx) => {
  const { h, review, plan } = ctx
  const areaName = (id: string) => plan.areas.find((one) => one.id === id)?.name ?? id
  const top = review.delivered.byArea.slice(0, 3)
  const others = review.delivered.byArea.slice(3).reduce((sum, one) => sum + one.closed, 0)
  return h.section
    .class("plan-review-section flex flex-col pt-4")
    .attr("aria-label", "Delivered")
    .children(
      h.div
        .class("flex min-h-control flex-wrap items-center gap-x-3 border-b border-line")
        .children(
          h.span.class("w-4 font-mono text-12 text-muted").children("1"),
          Kicker(h, "Delivered"),
          h.span.class("text-13 text-ink").children(`${review.delivered.closed} tasks closed`),
          h.span
            .class("plan-spark font-mono text-11 text-muted")
            .attr("aria-hidden", "true")
            .children(sparkline(plan.closedWeeks)),
          h.span
            .class("min-w-0 flex-1 truncate-1 text-right text-12 text-muted")
            .children(
              [
                ...top.map((one) => `${areaName(one.areaId)} ${one.closed}`),
                others > 0 && `others ${others}`,
              ]
                .filter(Boolean)
                .join(" · "),
            ),
        ),
      h.ul.class("flex flex-col py-1").children(
        ...review.delivered.projects.map((project) =>
          h.li
            .key(project.id)
            .class("flex min-h-row items-center gap-2 px-3 text-13 text-ink")
            .children(
              h.span.class("text-good").children("✓"),
              h.span.children(
                `${project.client ? `${project.client} · ` : ""}${project.name}, delivered`,
              ),
              project.target !== null &&
                project.closedAt !== null &&
                h.span
                  .class("text-12 text-muted")
                  .children(deliveredWords(project.target, project.closedAt, zoneOf(plan))),
            ),
        ),
        ...review.delivered.milestones.map((milestone) => {
          const project = plan.projects.find((one) => one.id === milestone.projectId)
          return h.li
            .key(milestone.id)
            .class("flex min-h-row items-center gap-2 px-3 text-13 text-ink")
            .children(
              h.span.class("text-good").children("✓"),
              h.span.children(`${project?.name ?? ""} › ${milestone.name}, milestone closed`),
            )
        }),
        review.delivered.projects.length + review.delivered.milestones.length === 0 &&
          h.li
            .class("px-3 py-1 text-12 text-muted")
            .children("No project or milestone closed this week."),
      ),
    )
}

const deliveredWords = (target: string, closedAt: number, timeZone?: string) => {
  const day = dayOf(closedAt, timeZone)
  const early = daysBetween(day, target)
  return early > 0 ? `${early} days early` : early < 0 ? `${-early} days late` : "on its target"
}

/** A list of tasks to act on: title, where, what it says about the task, and the focus. */
const TaskList = (
  ctx: Ctx,
  section: Section,
  n: number,
  title: string,
  what: string,
  tasks: ReadonlyArray<TaskView>,
  detail: (task: TaskView) => string,
  extra: View.Input<ReviewMessage, never> = false,
) => {
  const { h } = ctx
  return h.section
    .key(section)
    .class("plan-review-section flex flex-col pt-4")
    .attr("aria-label", title)
    .children(
      Head(
        ctx,
        n,
        title,
        tasks.length,
        what,
        tasks.length === 0 ? [] : keysOf(section, ctx.bots),
        extra,
      ),
      tasks.length === 0
        ? h.p.class("px-3 py-2 text-12 text-muted").children("Nothing here this week.")
        : h.ul.class("flex flex-col py-1").children(
            ...tasks.map((task) => {
              const key = `${section}:${task.id}`
              return h.li
                .key(task.id)
                .on("mouseleave", ReviewMessage.LeftRow({ key }))
                .children(
                  h.div
                    .class(
                      "plan-review-row min-h-row cursor-pointer rounded-control px-3",
                      ctx.focusKey === key ? "plan-focus bg-here text-strong" : "hover:bg-hover",
                    )
                    .attr("data-row", key)
                    .attr("data-menu", "")
                    .on("pointermove", () => focusOn(ctx, key))
                    .on("click", () => focusOn(ctx, key, false))
                    .on(
                      "contextmenu",
                      ({ x, y }) => ReviewMessage.OpenedRowMenu({ id: task.id, x, y }),
                      { preventDefault: true },
                    )
                    .children(
                      h.span.class("truncate-1 text-13 text-ink").children(task.title),
                      h.span
                        .class("plan-review-where truncate-1 text-12 text-muted")
                        .children(task.where),
                      h.span
                        .class("truncate-1 text-right text-12 text-muted")
                        .children(detail(task)),
                    ),
                  ctx.focusKey === key &&
                    h.div.class("flex flex-wrap gap-2 px-3 pb-2").children(
                      ...keysOf(section, ctx.bots).map((label, index) =>
                        h.button
                          .key(label)
                          .class(buttonClass("secondary"))
                          .attr("type", "button")
                          .on(
                            "click",
                            ReviewMessage.Acted({ section, id: task.id, digit: index + 1 }),
                          )
                          .children(`${index + 1} ${label}`),
                      ),
                    ),
                )
            }),
          ),
    )
}

/** Each rhythm's week, misses first: its mark, this week's cells, how many of what it wants. */
const Rhythms = (ctx: Ctx, rhythms: ReadonlyArray<RhythmView>) => {
  const { h, plan } = ctx
  const monday = mondayOf(plan.today)
  return h.section
    .class("plan-review-section flex flex-col pt-4")
    .attr("aria-label", "Rhythms")
    .children(
      h.div
        .class("flex min-h-control flex-wrap items-center gap-x-3 gap-y-1 border-b border-line")
        .children(
          h.span.class("w-4"),
          Kicker(h, "Rhythms", rhythms.length),
          h.span
            .class("min-w-0 flex-1 truncate-1 text-12 text-muted")
            .children("each one's week, misses first"),
        ),
      h.ul.class("flex flex-col py-1").children(
        ...rhythms.map((rhythm) => {
          const area = plan.areas.find((one) => one.id === rhythm.areaId)
          // This week's cells: its days since Monday, or this week's group of a weekly one.
          const cells = stripOf(rhythm, plan.today).flatMap((group) =>
            rhythm.cadence.kind === "weekly"
              ? group.key === monday
                ? group.cells.map((cell) => ({ ...cell, label: group.label }))
                : []
              : group.cells.filter((cell) => cell.day !== null && cell.day >= monday),
          )
          const troubled = rhythm.health.mark === "at_risk" || rhythm.health.mark === "off_track"
          return h.li
            .key(rhythm.id)
            .class(
              "plan-review-row plan-review-rhythm min-h-row rounded-control px-3 hover:bg-hover",
            )
            .attr("data-menu", "")
            .on(
              "contextmenu",
              ({ x, y }) => ReviewMessage.OpenedRhythmRowMenu({ id: rhythm.id, x, y }),
              { preventDefault: true },
            )
            .children(
              h.span.class("flex min-w-0 items-center gap-2").children(
                HealthMarkOf(h, rhythm.paused ? "quiet" : rhythm.health.mark),
                h.span.class("truncate-1 text-13 text-ink").children(rhythm.name),
                h.span
                  .class("plan-strip flex flex-none items-center font-mono text-12")
                  .attr("role", "list")
                  .attr("aria-label", "This week")
                  .children(
                    cells.map((cell, index) =>
                      h.span
                        .key(String(index))
                        .class(
                          "plan-strip-cell",
                          rhythm.cadence.kind === "weekly" && "plan-strip-bar",
                          cell.state === "hit"
                            ? "text-ink"
                            : cell.state === "miss"
                              ? "text-muted"
                              : cell.state === "open"
                                ? "text-accent"
                                : "text-faint",
                        )
                        .attr("data-state", cell.state)
                        .attr("role", "listitem")
                        .attr("aria-label", cell.label)
                        .attr("title", cell.label)
                        .children(
                          rhythm.cadence.kind === "weekly"
                            ? h.span.class("visually-hidden").children(cell.glyph)
                            : cell.glyph,
                        ),
                    ),
                  ),
                h.span
                  .class("truncate-1 text-12", troubled ? "text-ink" : "text-muted")
                  .children(
                    rhythm.paused
                      ? "paused"
                      : troubled
                        ? rhythm.health.reason
                        : `${rhythm.week.hits} of ${rhythm.week.wants} this week`,
                  ),
              ),
              h.span
                .class("plan-review-where truncate-1 text-12 text-muted")
                .children([area?.name ?? "No area", cadenceWord(rhythm.cadence)].join(" · ")),
              h.span
                .class("truncate-1 text-right text-12 text-muted")
                .children(rhythm.carriedBy ?? "to route"),
            )
        }),
      ),
    )
}

const Updates = (ctx: Ctx) => {
  const { h, review, plan } = ctx
  return h.section
    .class("plan-review-section flex flex-col pt-4")
    .attr("aria-label", "Updates")
    .children(
      Head(ctx, 6, "Updates", review.updates.length, "posted this week", []),
      review.updates.length === 0
        ? h.p
            .class("px-3 py-2 text-12 text-muted")
            .children("No updates posted since the last review.")
        : h.ul.class("flex flex-col py-1").children(
            ...review.updates.map((update) => {
              const key = `updates:${update.id}`
              const project = plan.projects.find((one) => one.id === update.projectId)
              return h.li
                .key(update.id)
                .on("mouseleave", ReviewMessage.LeftRow({ key }))
                .children(
                  h.a
                    .class(
                      "plan-review-row min-h-row rounded-control px-3 no-underline",
                      ctx.focusKey === key ? "plan-focus bg-here text-strong" : "hover:bg-hover",
                    )
                    .attr("href", href(projectRoute(update.projectId)))
                    .on("pointermove", () => focusOn(ctx, key))
                    .children(
                      h.span
                        .class("truncate-1 text-13 text-ink")
                        .children(
                          `${markWords[update.mark]} · ${[update.moved, update.next, update.inTheWay].filter(Boolean).join(" ")}`,
                        ),
                      h.span
                        .class("plan-review-where truncate-1 text-12 text-muted")
                        .children(
                          project
                            ? `${project.client ? `${project.client} · ` : ""}${project.name}`
                            : "",
                        ),
                      h.span
                        .class("truncate-1 text-right text-12 text-muted")
                        .children(byWords(update.by)),
                    ),
                )
            }),
          ),
    )
}

const NextWeek = (ctx: Ctx) => {
  const { h, review, plan } = ctx
  return h.section
    .class("plan-review-section flex flex-col pt-4")
    .attr("aria-label", "Next week")
    .children(
      Head(ctx, 7, "Next week", undefined, "what comes due", []),
      review.nextWeek.length === 0
        ? h.p.class("px-3 py-2 text-12 text-muted").children("Nothing dated next week.")
        : h.ul.class("flex flex-col py-1").children(
            ...review.nextWeek.map((one) => {
              const key = `nextWeek:${one.kind}:${one.id}:${one.day}`
              return h.li
                .key(key)
                .on("mouseleave", ReviewMessage.LeftRow({ key }))
                .children(
                  h.div
                    .class(
                      "plan-review-row min-h-row rounded-control px-3",
                      ctx.focusKey === key ? "plan-focus bg-here text-strong" : "hover:bg-hover",
                    )
                    .on("pointermove", () => focusOn(ctx, key))
                    .children(
                      h.span.class("truncate-1 text-13 text-ink").children(one.text),
                      h.span
                        .class("plan-review-where truncate-1 text-12 text-muted")
                        .children(one.kind),
                      h.span
                        .class("truncate-1 text-right font-mono text-11 text-muted")
                        .children(
                          daysBetween(plan.today, one.day) < 7
                            ? longDate(one.day)
                            : shortDate(one.day),
                        ),
                    ),
                )
            }),
          ),
    )
}
