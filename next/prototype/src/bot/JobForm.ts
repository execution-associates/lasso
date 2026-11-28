import { UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Schema } from "effect"
import { cronOfWords, describeCron, nextFire, when } from "../domain/time.ts"
import { Button } from "../ui/Button.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Panel } from "../ui/Panel.ts"
import { Switch } from "../ui/Switch.ts"

const JobFormMessage = UiSchema.TaggedEnum({
  Opened: {},
  Cancelled: {},
  Updated: {
    field: Schema.Literals(["name", "schedule", "message", "command"]),
    value: Schema.String,
  },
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
    $.set({
      open: false,
      name: "",
      schedule: "every weekday at 8:30",
      message: "",
      watch: false,
      command: "",
    }),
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
      return h.div
        .class("jobform-closed")
        .children(
          Button(h, { label: "Add a job", hook: "button bg-plate" }).on(
            "click",
            JobFormMessage.Opened(),
          ),
        )
    }
    const cron = cronOfWords(model.schedule)
    const next = cron === null ? null : nextFire(cron, h.props.now)
    const ready = cron !== null && model.name.trim() !== "" && model.message.trim() !== ""
    return Panel(
      h,
      { title: "Add a job", hook: "jobform-panel" },
      h.form
        .class("jobform flex flex-col gap-3")
        .attr("aria-label", "Add a job")
        .on("submit", JobFormMessage.Submitted(), { preventDefault: true })
        .children(
          Form(
            h,
            FormRow(
              h,
              { label: "Name", for: h.id("name"), key: "name" },
              h.input
                .id(h.id("name"))
                .class(fieldClass("max-w-field"))
                .attr("placeholder", "Morning brief")
                .value(model.name)
                .on("input", ({ value }) => JobFormMessage.Updated({ field: "name", value })),
            ),
            FormRow(
              h,
              { label: "When", for: h.id("schedule"), key: "schedule" },
              h.input
                .id(h.id("schedule"))
                .class(fieldClass("max-w-field font-mono"))
                .attr("placeholder", "every weekday at 8:30, or 30 8 * * 1-5")
                .attr("aria-describedby", h.id("preview"))
                .value(model.schedule)
                .on("input", ({ value }) => JobFormMessage.Updated({ field: "schedule", value })),
              h.p
                .id(h.id("preview"))
                .class(
                  "jobform-preview basis-full text-12",
                  cron === null ? "jobform-preview-bad text-muted" : "text-ink",
                )
                .attr("role", "status")
                .children(
                  cron === null
                    ? "Try “every 15 minutes”, “fridays at 4pm”, or five cron fields."
                    : [
                        h.span.class("font-mono text-accent").children(cron),
                        h.span
                          .class("sep mx-2 text-muted")
                          .attr("aria-hidden", "true")
                          .children("·"),
                        describeCron(cron),
                        next === null ? "" : `, next ${when(h.props.now, next)}`,
                      ],
                ),
            ),
            FormRow(
              h,
              { label: "Tell the bot", for: h.id("message"), key: "message" },
              h.textarea
                .id(h.id("message"))
                .class(areaClass())
                .attr("rows", "2")
                .attr("placeholder", "Read my inboxes and send me a brief in Week of.")
                .value(model.message)
                .on("input", ({ value }) => JobFormMessage.Updated({ field: "message", value })),
            ),
            FormRow(
              h,
              { label: "Watch", key: "watch" },
              Switch(h, {
                on: model.watch,
                label:
                  "A watch: run a command first, and tell the bot only when it prints something",
                message: JobFormMessage.ToggledWatch({ on: !model.watch }),
              }),
            ),
            model.watch &&
              FormRow(
                h,
                { label: "Command, in the bot's folder", for: h.id("command"), key: "command" },
                h.input
                  .id(h.id("command"))
                  .class(fieldClass("max-w-field font-mono"))
                  .attr("placeholder", "bin/invoices --new --since 1h")
                  .value(model.command)
                  .on("input", ({ value }) => JobFormMessage.Updated({ field: "command", value })),
              ),
          ),
          h.div
            .class("form-actions flex gap-2")
            .children(
              Button(h, {
                kind: "primary",
                type: "submit",
                label: "Add job",
                hook: "button button-primary",
              }).disabled(!ready),
              Button(h, { kind: "quiet", label: "Cancel", hook: "button" }).on(
                "click",
                JobFormMessage.Cancelled(),
              ),
            ),
        ),
    )
  },
})
