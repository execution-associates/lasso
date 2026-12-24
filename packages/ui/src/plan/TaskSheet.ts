// A task, whole, in a sheet down the right edge: its title, where it sits,
// its status and day, who carries it and how, what it waits on and what waits
// on it, and what has happened to it. Every edit is written as it is made
// (the App sends it); there is no Save. The task drawn is the snapshot's, so a
// bot's change shows here the moment the Plan's revision moves.
import { Command, UiSchema, type View } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { leadYou, PlanSnapshot, type TaskView } from "@throne/protocol"
import { Effect, Schema } from "effect"
import { areaRoute, href, projectRoute } from "../routes.ts"
import { ago } from "../domain/time.ts"
import { Mark } from "../ui.ts"
import { buttonClass } from "../ui/Button.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Kicker } from "../ui/Kicker.ts"
import { Modal } from "../ui/Modal.ts"
import { Segmented } from "../ui/Segmented.ts"
import { getTask, TaskChange } from "./client.ts"
import { dayLabel } from "./days.ts"
import { statuses, statusWords } from "./lens.ts"

const HistoryLine = Schema.Struct({ at: Schema.Number, by: Schema.String, text: Schema.String })

export const TaskSheetMessage = UiSchema.TaggedEnum({
  LoadedHistory: { history: Schema.Array(HistoryLine) },
  FailedHistory: { reason: Schema.String },
  Closed: {},
  EditedTitle: { text: Schema.String },
  EditedNotes: { text: Schema.String },
  Changed: { change: TaskChange },
  CommittedTitle: {},
  CommittedNotes: {},
  StartedOutside: {},
  EditedWho: { text: Schema.String },
  ClickedTask: { id: Schema.String },
})
export type TaskSheetMessage = typeof TaskSheetMessage.Type

export const TaskSheetEvents = UiSchema.TaggedEnum({
  Closed: {},
  ChangedTask: { id: Schema.String, change: TaskChange },
  OpenedTask: { id: Schema.String },
})

const LoadHistory = Command.make("plan/LoadHistory", { args: { id: Schema.String } }, ({ id }) =>
  Effect.promise(async () => {
    const got = await getTask(id)
    return got.ok
      ? TaskSheetMessage.LoadedHistory({ history: got.value.history })
      : TaskSheetMessage.FailedHistory({ reason: got.reason })
  }),
)

const TaskSheetModel = Schema.Struct({
  history: Schema.NullOr(Schema.Array(HistoryLine)),
  historyError: Schema.NullOr(Schema.String),
  /** What is typed in the title and the notes, until it is written. */
  title: Schema.NullOr(Schema.String),
  notes: Schema.NullOr(Schema.String),
  /** Who the outside wait is on, while it is being named. */
  who: Schema.NullOr(Schema.String),
})

const taskOf = (plan: PlanSnapshot | null, id: string) =>
  plan?.tasks.find((one) => one.id === id) ?? null

export const TaskSheet = Html.component({
  name: "TaskSheet",
  props: Schema.Struct({
    id: Schema.String,
    plan: Schema.NullOr(PlanSnapshot),
    now: Schema.Number,
    bots: Schema.Array(Schema.String),
  }),
  model: TaskSheetModel,
  message: TaskSheetMessage,
  events: TaskSheetEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({ history: null, historyError: null, title: null, notes: null, who: null }).run(
      LoadHistory.make({ id: $.props.id }),
    ),
  update: {
    LoadedHistory: ($, { history }) => $.evolve({ history, historyError: null }),
    FailedHistory: ($, { reason }) => $.evolve({ historyError: reason }),
    Closed: ($) => $.emit(TaskSheetEvents.Closed()),
    EditedTitle: ($, { text }) => $.evolve({ title: text }),
    EditedNotes: ($, { text }) => $.evolve({ notes: text }),
    Changed: ($, { change }) =>
      $.emit(TaskSheetEvents.ChangedTask({ id: $.props.id, change })).run(
        LoadHistory.make({ id: $.props.id }),
      ),
    CommittedTitle: ($) => {
      const task = taskOf($.props.plan, $.props.id)
      const title = $.model.title?.trim()
      if (!task || title === undefined || title === "" || title === task.title)
        return $.evolve({ title: null })
      return $.evolve({ title: null }).emit(
        TaskSheetEvents.ChangedTask({ id: task.id, change: { title } }),
      )
    },
    CommittedNotes: ($) => {
      const task = taskOf($.props.plan, $.props.id)
      const notes = $.model.notes
      if (!task || notes === null || notes === task.notes) return $.evolve({ notes: null })
      return $.evolve({ notes: null }).emit(
        TaskSheetEvents.ChangedTask({ id: task.id, change: { notes } }),
      )
    },
    StartedOutside: ($) => $.evolve({ who: "" }),
    EditedWho: ($, { text }) => $.evolve({ who: text }),
    ClickedTask: ($, { id }) => $.emit(TaskSheetEvents.OpenedTask({ id })),
  },
  view: (h, model) => {
    const props = h.props
    const task = taskOf(props.plan, props.id)
    return Modal(h, {
      key: "task-sheet",
      open: true,
      onClose: TaskSheetMessage.Closed(),
      place: "side",
      initialFocus: false,
      popupClass: "plan-sheet flex flex-col",
      content: (dialog) =>
        task === null
          ? [
              dialog
                .title(h.h2.class("px-6 pt-6 text-18 font-medium text-strong"))
                .children(props.plan === null ? "Loading the task…" : "This task is gone"),
              dialog
                .close(h.button.class("m-6 self-start", buttonClass("secondary")))
                .attr("type", "button")
                .children("Close"),
            ]
          : [Body(h, props, model, task, dialog)],
    })
  },
})

type H = Html.H<TaskSheetMessage>
type Props = {
  readonly plan: PlanSnapshot | null
  readonly now: number
  readonly bots: ReadonlyArray<string>
}
type Model = typeof TaskSheetModel.Type

const change = (value: TaskChange) => TaskSheetMessage.Changed({ change: value })

const Line = (
  h: H,
  label: string,
  ...value: ReadonlyArray<View.Input<TaskSheetMessage, never>>
) => [
  h.span.class("text-12 text-muted").children(label),
  h.div
    .class("flex min-h-control min-w-0 flex-wrap items-center gap-2 text-13 text-ink")
    .children(...value),
]

const howWords = (task: TaskView) =>
  task.carriedBy === null
    ? task.areaId === null
      ? "no area yet: to file"
      : "no bot covers it: to route"
    : task.carriedBy === leadYou
      ? "you lead its area: no bot carries it"
      : task.carriedHow === "named"
        ? "named on it"
        : task.carriedHow === "project"
          ? "leads its project"
          : "leads its area"

const Body = (
  h: H,
  props: Props,
  model: Model,
  task: TaskView,
  dialog: Parameters<Parameters<typeof Modal>[1]["content"]>[0],
) => {
  const plan = props.plan
  const area = plan?.areas.find((one) => one.id === task.areaId)
  const project = plan?.projects.find((one) => one.id === task.projectId)
  const milestone = plan?.milestones.find((one) => one.id === task.milestoneId)
  const titleOf = (id: string) => plan?.tasks.find((one) => one.id === id)
  const outside = task.outside
  const crumbs = [
    area &&
      h.a
        .key("area")
        .class("text-muted no-underline hover:text-strong")
        .attr("href", href(areaRoute(area.id)))
        .children(area.name),
    project &&
      h.a
        .key("project")
        .class("text-muted no-underline hover:text-strong")
        .attr("href", href(projectRoute(project.id)))
        .children(project.client ? `${project.client} · ${project.name}` : project.name),
    milestone && h.span.key("ms").children(milestone.name),
  ].filter((one) => one !== undefined)
  return h.div.class("plan-sheet-body flex min-h-0 flex-1 flex-col").children(
    h.header.class("flex flex-col gap-2 border-b border-line px-6 pt-5 pb-4").children(
      h.div.class("flex items-center gap-2").children(
        h.nav
          .class("flex min-w-0 flex-1 flex-wrap items-center gap-x-2 text-12 text-muted")
          .attr("aria-label", "Where")
          .children(
            ...(crumbs.length === 0
              ? [h.span.children("No area: file it")]
              : crumbs.flatMap((crumb, index) => [
                  index > 0 && h.span.key(`sep${index}`).attr("aria-hidden", "true").children("›"),
                  crumb,
                ])),
          ),
        dialog
          .close(h.button.class("plan-sheet-close", buttonClass("quiet")))
          .attr("type", "button")
          .attr("title", "Close · Esc")
          .children("Close"),
      ),
      dialog.title(h.h2.class("sr-only")).children(task.title),
      h.input
        .class(
          "plan-sheet-title w-full min-w-0 bg-transparent text-18 font-medium text-strong focus:outline-none",
        )
        .attr("type", "text")
        .attr("aria-label", "Title")
        .attr("maxlength", "300")
        .value(model.title ?? task.title)
        .on("input", ({ value }) => TaskSheetMessage.EditedTitle({ text: value }))
        .on("change", TaskSheetMessage.CommittedTitle())
        .on("keydown", ({ key }) =>
          key === "Enter" ? TaskSheetMessage.CommittedTitle() : undefined,
        ),
    ),
    h.div.class("flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-4").children(
      h.div.class("plan-sheet-grid").children(
        ...Line(
          h,
          "Status",
          Segmented(h, {
            label: "Status",
            hook: "plan-sheet-status",
            items: statuses.map((status) => ({
              key: status,
              label: statusWords[status],
              on: task.status === status,
              message: change({ status }),
            })),
          }),
        ),
        ...Line(
          h,
          "Due",
          h.input
            .class(fieldClass("plan-sheet-due w-auto"))
            .attr("type", "date")
            .attr("aria-label", "Due")
            .value(task.due ?? "")
            .on("change", ({ value }) => change({ due: value === "" ? null : value })),
          task.due !== null &&
            h.span
              .class(task.overdue ? "text-12 text-bad" : "text-12 text-muted")
              .children(
                task.overdue
                  ? `overdue · ${dayLabel(task.due, plan?.today ?? task.due)}`
                  : dayLabel(task.due, plan?.today ?? task.due),
              ),
        ),
        ...Line(
          h,
          "Starred",
          h.button
            .class("plan-sheet-star", buttonClass("secondary", task.starred))
            .attr("type", "button")
            .attr("aria-pressed", task.starred ? "true" : "false")
            .on("click", change({ starred: !task.starred }))
            .children(task.starred ? "★ Starred" : "☆ Star"),
          h.label.class("flex cursor-pointer items-center gap-2 text-13").children(
            h.input
              .class("plan-sheet-me")
              .attr("type", "checkbox")
              .checked(task.me)
              .on("change", change({ me: !task.me })),
            "Only you can do it",
          ),
        ),
        ...Line(
          h,
          "Bot",
          h.select
            .class(fieldClass("plan-sheet-owner w-auto"))
            .attr("aria-label", "Bot")
            .value(task.owner ?? "")
            .on("change", ({ value }) => change({ owner: value === "" ? null : value }))
            .children(
              h.option.key("").attr("value", "").children("Its project's or area's lead"),
              ...props.bots.map((bot) => h.option.key(bot).attr("value", bot).children(bot)),
            ),
          h.span
            .class("text-12 text-muted")
            .children(
              task.carriedBy === null || task.carriedBy === leadYou
                ? howWords(task)
                : `${task.carriedBy}, ${howWords(task)}`,
            ),
        ),
        task.agent !== null &&
          Line(h, "Agent", h.span.class("font-mono text-12").children(task.agent)),
        ...Line(
          h,
          "Repeats",
          h.input
            .class(fieldClass("plan-sheet-repeat max-w-field"))
            .attr("type", "text")
            .attr("aria-label", "Repeats")
            .attr("placeholder", "every fri, monthly on the 1st…")
            .value(task.repeat ?? "")
            .on("change", ({ value }) =>
              change({ repeat: value.trim() === "" ? null : value.trim() }),
            ),
        ),
      ),
      h.section
        .class("flex flex-col gap-2")
        .attr("aria-label", "Notes")
        .children(
          Kicker(h, "Notes"),
          h.textarea
            .class(areaClass("plan-notes"))
            .attr("aria-label", "Notes")
            .attr("placeholder", "Anything the bot or you should know")
            .value(model.notes ?? task.notes)
            .on("input", ({ value }) => TaskSheetMessage.EditedNotes({ text: value }))
            .on("change", TaskSheetMessage.CommittedNotes()),
        ),
      h.section
        .class("flex flex-col gap-2")
        .attr("aria-label", "Waits on")
        .children(
          Kicker(h, "Waits on", task.blocks.length),
          ...(task.blocks.length === 0
            ? [h.p.class("text-13 text-muted").children("Nothing: it can move.")]
            : task.blocks.map((block, index) =>
                block.kind === "you"
                  ? h.p
                      .key(`b${index}`)
                      .class("flex min-w-0 items-center gap-2 text-13 text-ink")
                      .children(
                        Mark(h, "needs-you"),
                        h.span
                          .class("truncate-1")
                          .children(`${block.by} asks you: ${block.question}`),
                        h.span
                          .class("flex-none text-12 text-muted")
                          .children(ago(props.now, block.since)),
                      )
                  : block.kind === "task"
                    ? h.button
                        .key(`b${index}`)
                        .class(
                          "flex min-w-0 cursor-pointer items-center gap-2 text-left text-13 text-ink hover:text-strong",
                        )
                        .attr("type", "button")
                        .on("click", TaskSheetMessage.ClickedTask({ id: block.taskId }))
                        .children(
                          h.span.class("text-muted").children("after"),
                          h.span.class("truncate-1").children(block.title),
                          h.span
                            .class("flex-none text-12 text-muted")
                            .children(statusWords[block.status].toLowerCase()),
                        )
                    : false,
              )),
          outside === null
            ? model.who === null
              ? h.button
                  .class("plan-sheet-outside self-start", buttonClass("quiet"))
                  .attr("type", "button")
                  .on("click", TaskSheetMessage.StartedOutside())
                  .children("+ Waiting on someone outside")
              : h.form
                  .class("flex flex-wrap items-center gap-2")
                  .on(
                    "submit",
                    model.who.trim() === ""
                      ? TaskSheetMessage.EditedWho({ text: "" })
                      : change({ outside: { who: model.who.trim(), nudgeOn: null } }),
                    { preventDefault: true },
                  )
                  .children(
                    h.input
                      .class(fieldClass("max-w-field"))
                      .attr("type", "text")
                      .attr("aria-label", "Who it waits on")
                      .attr("placeholder", "Acme, the accountant…")
                      .attr("autofocus", "")
                      .value(model.who)
                      .on("input", ({ value }) => TaskSheetMessage.EditedWho({ text: value })),
                    h.button
                      .class(buttonClass("secondary"))
                      .attr("type", "submit")
                      .children("Wait on them"),
                  )
            : h.div
                .class("plan-sheet-outside flex flex-wrap items-center gap-2 text-13 text-ink")
                .children(
                  h.span.children(`→ ${outside.who}`),
                  h.span
                    .class("text-12 text-muted")
                    .children(`since ${ago(props.now, outside.since)}`),
                  h.label.class("flex items-center gap-2 text-12 text-muted").children(
                    "nudge on",
                    h.input
                      .class(fieldClass("w-auto"))
                      .attr("type", "date")
                      .attr("aria-label", "Nudge on")
                      .value(outside.nudgeOn ?? "")
                      .on("change", ({ value }) =>
                        change({
                          outside: { who: outside.who, nudgeOn: value === "" ? null : value },
                        }),
                      ),
                  ),
                  h.button
                    .class(buttonClass("quiet"))
                    .attr("type", "button")
                    .on("click", change({ outside: null }))
                    .children("They answered"),
                ),
        ),
      task.blocking.length > 0 &&
        h.section
          .class("flex flex-col gap-1")
          .attr("aria-label", "Holds up")
          .children(
            Kicker(h, "Holds up", task.blocking.length),
            ...task.blocking.map((id) =>
              h.button
                .key(id)
                .class(
                  "flex min-w-0 cursor-pointer items-center gap-2 text-left text-13 text-ink hover:text-strong",
                )
                .attr("type", "button")
                .on("click", TaskSheetMessage.ClickedTask({ id }))
                .children(h.span.class("truncate-1").children(titleOf(id)?.title ?? id)),
            ),
          ),
      h.section
        .class("flex flex-col gap-1")
        .attr("aria-label", "History")
        .children(
          Kicker(h, "History"),
          ...(model.history === null
            ? [
                h.p
                  .class("text-12 text-muted")
                  .children(
                    model.historyError === null
                      ? "Loading…"
                      : `History did not load: ${model.historyError}`,
                  ),
              ]
            : [
                ...model.history.map((line, index) =>
                  h.p
                    .key(`h${index}`)
                    .class("flex min-w-0 items-baseline gap-2 text-12")
                    .children(
                      h.span
                        .class("plan-when flex-none font-mono text-11 text-muted")
                        .children(ago(props.now, line.at)),
                      h.span
                        .class("min-w-0 text-ink wrap-anywhere")
                        .children(line.by ? `${line.by}: ${line.text}` : line.text),
                    ),
                ),
                h.p
                  .key("created")
                  .class("flex min-w-0 items-baseline gap-2 text-12")
                  .children(
                    h.span
                      .class("plan-when flex-none font-mono text-11 text-muted")
                      .children(ago(props.now, task.createdAt)),
                    h.span
                      .class("text-muted")
                      .children(
                        `written down by ${task.createdBy === "owner" ? "you" : task.createdBy}`,
                      ),
                  ),
              ]),
        ),
    ),
  )
}
