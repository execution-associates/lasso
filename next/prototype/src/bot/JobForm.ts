import { UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { cronOfWords, describeCron, nextFire, when } from "../domain/time.ts"

const JobFormMessage = UiSchema.TaggedEnum({
  Opened: {},
  Cancelled: {},
  Updated: { field: Schema.Literals(["name", "schedule", "message", "command"]), value: Schema.String },
  ToggledWatch: { on: Schema.Boolean },
  Submitted: {},
})

export const JobFormEvents = UiSchema.TaggedEnum({
  Added: {
    name: Schema.String,
    cron: Schema.String,
    message: Schema.String,
    command: Schema.String,
  },
})

const JobFormModel = Schema.Struct({
  open: Schema.Boolean,
  name: Schema.String,
  schedule: Schema.String,
  message: Schema.String,
  watch: Schema.Boolean,
  command: Schema.String,
})

/**
 * The form that adds a job: a name, when it runs in plain words or cron,
 * what the bot is told, and for a watch, the command whose output it reads.
 * The preview says back what the schedule means and when it fires next.
 */
export const JobForm = Html.component({
  name: "JobForm",
  props: Schema.Struct({ now: Schema.Number }),
  model: JobFormModel,
  message: JobFormMessage,
  events: JobFormEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({ open: false, name: "", schedule: "every weekday at 8:30", message: "", watch: false, command: "" }),
  update: {
    Opened: ($) => $.evolve({ open: true }),
    Cancelled: ($) => $.evolve({ open: false }),
    Updated: ($, { field, value }) => $.evolve({ [field]: value }),
    ToggledWatch: ($, { on }) => $.evolve({ watch: on }),
    Submitted: ($) => {
      const cron = cronOfWords($.model.schedule)
      const { name, message, watch, command } = $.model
      if (cron === null || name.trim() === "" || message.trim() === "") return $.model
      return $.evolve({ open: false, name: "", message: "", command: "", watch: false }).emit(
        JobFormEvents.Added({
          name: name.trim(),
          cron,
          message: message.trim(),
          command: watch ? command.trim() : "",
        }),
      )
    },
  },
  view: (h, model) => {
    if (!model.open) {
      return h.div.class("jobform-closed").children(
        h.button
          .class("button")
          .attr("type", "button")
          .on("click", JobFormMessage.Opened())
          .children("Add a job"),
      )
    }
    const cron = cronOfWords(model.schedule)
    const next = cron === null ? null : nextFire(cron, h.props.now)
    const ready = cron !== null && model.name.trim() !== "" && model.message.trim() !== ""
    return h.form
      .class("panel jobform")
      .attr("aria-label", "Add a job")
      .on("submit", JobFormMessage.Submitted(), { preventDefault: true })
      .children(
        h.div.class("jobform-grid").children(
          h.div.class("fieldset").children(
            h.label.class("field-label").attr("for", h.id("name")).children("Name"),
            h.input
              .id(h.id("name"))
              .class("field")
              .attr("placeholder", "Morning brief")
              .value(model.name)
              .on("input", ({ value }) => JobFormMessage.Updated({ field: "name", value })),
          ),
          h.div.class("fieldset").children(
            h.label.class("field-label").attr("for", h.id("schedule")).children("When"),
            h.input
              .id(h.id("schedule"))
              .class("field mono")
              .attr("placeholder", "every weekday at 8:30, or 30 8 * * 1-5")
              .attr("aria-describedby", h.id("preview"))
              .value(model.schedule)
              .on("input", ({ value }) => JobFormMessage.Updated({ field: "schedule", value })),
            h.p
              .id(h.id("preview"))
              .class("jobform-preview", cron === null && "jobform-preview-bad")
              .attr("role", "status")
              .children(
                cron === null
                  ? "Try “every 15 minutes”, “fridays at 4pm”, or five cron fields."
                  : [
                      h.span.class("mono").children(cron),
                      h.span.class("sep").attr("aria-hidden", "true").children("·"),
                      describeCron(cron),
                      next === null ? "" : `, next ${when(h.props.now, next)}`,
                    ],
              ),
          ),
        ),
        h.div.class("fieldset").children(
          h.label.class("field-label").attr("for", h.id("message")).children("Tell the bot"),
          h.textarea
            .id(h.id("message"))
            .class("field")
            .attr("rows", "2")
            .attr("placeholder", "Read my inboxes and send me a brief in Week of.")
            .value(model.message)
            .on("input", ({ value }) => JobFormMessage.Updated({ field: "message", value })),
        ),
        h.label.class("check").children(
          h.input
            .attr("type", "checkbox")
            .class("check-box")
            .checked(model.watch)
            .on("change", ({ checked }) => JobFormMessage.ToggledWatch({ on: checked })),
          h.span.children("A watch: run a command first, and tell the bot only when it prints something"),
        ),
        model.watch &&
          h.div.class("fieldset").children(
            h.label.class("field-label").attr("for", h.id("command")).children("Command, in the bot's folder"),
            h.input
              .id(h.id("command"))
              .class("field mono")
              .attr("placeholder", "bin/invoices --new --since 1h")
              .value(model.command)
              .on("input", ({ value }) => JobFormMessage.Updated({ field: "command", value })),
          ),
        h.div.class("form-actions").children(
          h.button.class("button button-primary").attr("type", "submit").disabled(!ready).children("Add job"),
          h.button
            .class("button button-quiet")
            .attr("type", "button")
            .on("click", JobFormMessage.Cancelled())
            .children("Cancel"),
        ),
      )
  },
})
