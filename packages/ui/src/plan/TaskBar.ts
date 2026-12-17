// What the App draws over any page of tasks: the bar of what can be done to
// every picked task, and the small dialog a task's menu opens (a message
// about it, or a due day to pick).
import type { Html } from "@effect/ui/html"
import { AppMessage } from "../messages.ts"
import type { AppModel } from "../model.ts"
import { buttonClass } from "../ui/Button.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Modal } from "../ui/Modal.ts"

type H = Html.H<AppMessage>

/** The picked tasks the Plan still has. */
const pickedTasks = (model: AppModel) =>
  (model.plan?.tasks ?? []).filter((task) => model.taskPicks.ids.includes(task.id))

/**
 * "N selected" and what can be done to all of them: Done, Move to area…,
 * Assign bot…, Due…, Star, Mark me, Cancel, and Clear. Esc clears too.
 */
export const PicksBar = (h: H, model: AppModel) => {
  const tasks = pickedTasks(model)
  if (tasks.length === 0) return false
  const ids = tasks.map((task) => task.id)
  const starred = tasks.every((task) => task.starred)
  const mine = tasks.every((task) => task.me)
  const act = (label: string, message: AppMessage, hook: string) =>
    h.button
      .key(hook)
      .class(`plan-bulk-${hook}`, buttonClass("quiet"))
      .attr("type", "button")
      .on("click", message)
      .children(label)
  const list = (label: string, page: string) =>
    h.button
      .key(page)
      .class(`plan-bulk-${page}`, buttonClass("quiet"))
      .attr("type", "button")
      .attr("aria-haspopup", "menu")
      .on("click", ({ x, y }) => AppMessage.OpenedPicksMenu({ page, x, y }))
      .children(label)
  return h.div
    .key("plan-bulk")
    .class(
      "plan-bulk pointer-events-auto flex min-w-0 max-w-full flex-wrap items-center gap-1 rounded-surface border border-faint bg-surface-deep py-1 pl-3 pr-1 text-13 shadow-float",
    )
    .attr("role", "toolbar")
    .attr("aria-label", `${ids.length} selected`)
    .children(
      h.span
        .class("plan-bulk-count mr-2 font-mono text-12 tabular text-strong")
        .children(`${ids.length} selected`),
      act("Done", AppMessage.ChangedTasks({ ids, change: { status: "done" } }), "done"),
      list("Move to area…", "area"),
      list("Assign bot…", "bot"),
      list("Due…", "due"),
      act(
        starred ? "Unstar" : "Star",
        AppMessage.ChangedTasks({ ids, change: { starred: !starred } }),
        "star",
      ),
      act(
        mine ? "Unmark me" : "Mark me",
        AppMessage.ChangedTasks({ ids, change: { me: !mine } }),
        "me",
      ),
      act("Cancel", AppMessage.ChangedTasks({ ids, change: { status: "cancelled" } }), "cancel"),
      h.span.class("mx-1 h-4 w-px bg-line").attr("aria-hidden", "true"),
      h.button
        .class("plan-bulk-clear", buttonClass("quiet"))
        .attr("type", "button")
        .attr("title", "Clear · Esc")
        .on("click", AppMessage.PickedTasks({ ids: [], anchor: null }))
        .children("Clear"),
    )
}

/** A message about a task to its bot, its agent or Duet; or a due day for one or several. */
export const TaskDialogView = (h: H, model: AppModel) => {
  const dialog = model.taskDialog
  if (dialog === null) return false
  if (dialog.kind === "due") {
    const n = dialog.ids.length
    const one = n === 1 ? model.plan?.tasks.find((task) => task.id === dialog.ids[0]) : undefined
    return Modal(h, {
      key: "task-due",
      open: true,
      onClose: AppMessage.ClosedTaskDialog(),
      popupClass: "plan-due-dialog w-field p-6",
      content: (parts) =>
        h.form
          .class("flex flex-col gap-4")
          .on("submit", AppMessage.SubmittedTaskDialog(), { preventDefault: true })
          .children(
            parts
              .title(h.h2.class("text-18 font-medium text-strong wrap-anywhere"))
              .children(one ? `Due day for ${one.title}` : `Due day for ${n} tasks`),
            parts
              .initialFocus(h.input.class(fieldClass("plan-due-input")))
              .attr("type", "date")
              .attr("aria-label", "Due day")
              .attr("value", dialog.day)
              .on("input", ({ value }) => AppMessage.EditedTaskDialog({ text: value })),
            h.div.class("flex flex-wrap gap-2").children(
              h.button.class(buttonClass("primary")).attr("type", "submit").children("Set due day"),
              parts
                .close(h.button.class(buttonClass("secondary")))
                .attr("type", "button")
                .children("Cancel"),
            ),
          ),
    })
  }
  const task = model.plan?.tasks.find((one) => one.id === dialog.task)
  return Modal(h, {
    key: `task-message-${dialog.to}`,
    open: true,
    onClose: AppMessage.ClosedTaskDialog(),
    popupClass: "plan-message-dialog p-6",
    content: (parts) =>
      h.form
        .class("flex flex-col gap-4")
        .on("submit", AppMessage.SubmittedTaskDialog(), { preventDefault: true })
        .children(
          h.div
            .class("flex flex-col gap-1")
            .children(
              parts
                .title(h.h2.class("text-18 font-medium text-strong wrap-anywhere"))
                .children(`Message ${dialog.label}`),
              (dialog.about ?? task?.title) !== undefined &&
                h.p
                  .class("truncate-1 text-12 text-muted")
                  .children(`About ${dialog.about ?? task?.title}`),
            ),
          parts
            .initialFocus(h.textarea.class(areaClass("plan-message-text")))
            .attr("rows", "6")
            .attr("aria-label", "Message")
            .value(dialog.text)
            .on("input", ({ value }) => AppMessage.EditedTaskDialog({ text: value }))
            // ⌘/Ctrl+Enter sends, as a chat's box can.
            .on("keydown", ({ key, meta, ctrl }) =>
              key === "Enter" && (meta || ctrl) ? AppMessage.SubmittedTaskDialog() : undefined,
            ),
          dialog.problem !== null &&
            h.p.class("plan-message-problem text-12 text-bad").children(dialog.problem),
          h.div.class("flex flex-wrap items-center gap-2").children(
            h.button
              .class(buttonClass("primary"))
              .attr("type", "submit")
              .disabled(dialog.sending)
              .children(dialog.sending ? "Sending…" : "Send"),
            parts
              .close(h.button.class(buttonClass("secondary")))
              .attr("type", "button")
              .children("Cancel"),
            h.span.class("ml-auto text-12 text-muted max-md:hidden").children("⌘↵ sends"),
          ),
        ),
  })
}
