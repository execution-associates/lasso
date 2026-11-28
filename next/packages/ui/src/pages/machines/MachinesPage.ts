import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Machine } from "@lasso/protocol"
import { Effect, Schema, Stream } from "effect"
import { request } from "../../api.ts"

export const MachinesPageMessage = UiSchema.TaggedEnum({
  Ticked: {},
  SucceededListMachines: { machines: Schema.Array(Machine) },
  FailedListMachines: { reason: Schema.String },
  UpdatedTarget: { value: Schema.String },
  UpdatedName: { value: Schema.String },
  SubmittedMachine: {},
  SucceededAddMachine: {},
  FailedAddMachine: { reason: Schema.String },
  ClickedRemove: { name: Schema.String },
  ClickedKeep: {},
  ClickedConfirmRemove: { name: Schema.String },
  CompletedRemoveMachine: { reason: Schema.NullOr(Schema.String) },
})

const decodeMachines = Schema.decodeUnknownSync(Schema.Struct({ machines: Schema.Array(Machine) }))

export const ListMachines = Command.make("machines/ListMachines", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/machines")
    if (!answer.ok) return MachinesPageMessage.FailedListMachines({ reason: answer.reason })
    try {
      return MachinesPageMessage.SucceededListMachines(decodeMachines(answer.body))
    } catch {
      return MachinesPageMessage.FailedListMachines({ reason: "lasso's answer made no sense" })
    }
  }),
)

export const AddMachine = Command.make(
  "machines/AddMachine",
  { args: { target: Schema.String, name: Schema.optional(Schema.String) } },
  (body) =>
    Effect.promise(async () => {
      const answer = await request("POST", "/api/machines", body)
      return answer.ok
        ? MachinesPageMessage.SucceededAddMachine()
        : MachinesPageMessage.FailedAddMachine({ reason: answer.reason })
    }),
)

export const RemoveMachine = Command.make(
  "machines/RemoveMachine",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const answer = await request("DELETE", `/api/machines/${encodeURIComponent(name)}`)
      return MachinesPageMessage.CompletedRemoveMachine({
        reason: answer.ok ? null : answer.reason,
      })
    }),
)

const MachinesPageModel = Schema.Struct({
  /** Null until the first answer. */
  machines: Schema.NullOr(Schema.Array(Machine)),
  error: Schema.NullOr(Schema.String),
  target: Schema.String,
  name: Schema.String,
  adding: Schema.Boolean,
  /** The machine whose removal waits for a second press. */
  confirming: Schema.NullOr(Schema.String),
})

/** What a machine's state means for its dot. */
const attentionOf = (state: string) =>
  state === "connected" ? "done" : state === "connecting" ? "working" : "error"

/**
 * The other machines herdr-core reaches. One reached over ssh is added and
 * removed here; a sandbox is listed apart, because the bot it belongs to
 * makes and removes it.
 */
export const MachinesPage = Html.component({
  name: "MachinesPage",
  model: MachinesPageModel,
  message: MachinesPageMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      machines: null,
      error: null,
      target: "",
      name: "",
      adding: false,
      confirming: null,
    }).run(ListMachines.make()),
  update: {
    Ticked: ($) => $.run(ListMachines.make()),
    SucceededListMachines: ($, { machines }) => $.evolve({ machines }),
    FailedListMachines: ($, { reason }) => $.evolve({ error: reason }),
    UpdatedTarget: ($, { value }) => $.evolve({ target: value }),
    UpdatedName: ($, { value }) => $.evolve({ name: value }),
    SubmittedMachine: ($) => {
      const target = $.model.target.trim()
      const name = $.model.name.trim()
      return $.model.adding || target === ""
        ? $.model
        : $.evolve({ adding: true, error: null }).run(
            AddMachine.make(name === "" ? { target } : { target, name }),
          )
    },
    SucceededAddMachine: ($) =>
      $.evolve({ adding: false, target: "", name: "" }).run(ListMachines.make()),
    FailedAddMachine: ($, { reason }) => $.evolve({ adding: false, error: reason }),
    ClickedRemove: ($, { name }) => $.evolve({ confirming: name }),
    ClickedKeep: ($) => $.evolve({ confirming: null }),
    ClickedConfirmRemove: ($, { name }) =>
      $.evolve({ confirming: null, error: null }).run(RemoveMachine.make({ name })),
    CompletedRemoveMachine: ($, { reason }) => $.evolve({ error: reason }).run(ListMachines.make()),
  },
  subscriptions: () => [
    Subscription.make("refresh", "5 seconds", (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => MachinesPageMessage.Ticked()),
      ),
    ),
  ],
  view: (h, model) => {
    const machines = model.machines ?? []
    const reached = machines.filter((machine) => !machine.via)
    const sandboxes = machines.filter((machine) => machine.via)
    const row = (machine: Machine, removable: boolean) =>
      h.li
        .key(machine.name)
        .class("list-row")
        .attr("data-attention", attentionOf(machine.state))
        .children(
          h.div
            .class("list-open")
            .children(
              h.span.class("dot"),
              h.span.class("list-name").children(machine.name),
              h.span.class("list-where").children(machine.state),
              h.span.class("list-text list-mono").children(machine.target),
            ),
          removable &&
            (model.confirming === machine.name
              ? [
                  h.span.class("bot-confirm").children(`Remove ${machine.name}?`),
                  h.button
                    .class("action action-danger")
                    .on("click", MachinesPageMessage.ClickedConfirmRemove({ name: machine.name }))
                    .children("Remove"),
                  h.button
                    .class("action")
                    .on("click", MachinesPageMessage.ClickedKeep())
                    .children("Keep"),
                ]
              : h.button
                  .class("action action-quiet")
                  .attr("aria-label", `Remove ${machine.name}`)
                  .on("click", MachinesPageMessage.ClickedRemove({ name: machine.name }))
                  .children("Remove…")),
        )
    return h.div.class("page").children(
      h.header
        .class("page-head")
        .children(
          h.h2
            .class("page-title")
            .children(model.machines === null ? "Machines" : `Machines · ${reached.length}`),
        ),
      model.error !== null && h.p.class("now-error").attr("role", "alert").children(model.error),
      model.machines !== null &&
        reached.length === 0 &&
        h.p
          .class("page-note")
          .children(
            "No other machine yet. Add one that ssh reaches, and its terminals join the fleet.",
          ),
      reached.length > 0 &&
        h.ul
          .class("list")
          .attr("aria-label", "Machines")
          .children(reached.map((machine) => row(machine, true))),
      h.form
        .class("form form-inline")
        .attr("aria-label", "Add a machine")
        .on("submit", MachinesPageMessage.SubmittedMachine(), { preventDefault: true })
        .children(
          h.div.class("field").children(
            h.label.class("field-label").attr("for", h.id("target")).children("ssh target"),
            h.input
              .class("field-input field-mono")
              .id(h.id("target"))
              .attr("name", "target")
              .attr("autocomplete", "off")
              .attr("autocapitalize", "none")
              .attr("spellcheck", "false")
              .attr("placeholder", "Host or user@host")
              .attr("aria-describedby", h.id("target-hint"))
              .value(model.target)
              .on("input", ({ value }) => MachinesPageMessage.UpdatedTarget({ value })),
            h.span
              .class("field-hint")
              .id(h.id("target-hint"))
              .children("A Host from ~/.ssh/config, or user@host."),
          ),
          h.div.class("field").children(
            h.label.class("field-label").attr("for", h.id("name")).children("Name"),
            h.input
              .class("field-input field-mono")
              .id(h.id("name"))
              .attr("name", "name")
              .attr("autocomplete", "off")
              .attr("autocapitalize", "none")
              .attr("spellcheck", "false")
              .attr("placeholder", "the target's own")
              .attr("aria-describedby", h.id("name-hint"))
              .value(model.name)
              .on("input", ({ value }) => MachinesPageMessage.UpdatedName({ value })),
            h.span.class("field-hint").id(h.id("name-hint")).children("Optional."),
          ),
          h.button
            .class("action action-primary")
            .attr("type", "submit")
            .children(model.adding ? "Adding…" : "Add machine"),
        ),
      sandboxes.length > 0 && [
        h.h3.class("now-sub").children(`Sandboxes · ${sandboxes.length}`),
        h.p
          .class("page-note")
          .children("Made for a bot, and removed with it. Nothing to manage here."),
        h.ul
          .class("list")
          .attr("aria-label", "Sandboxes")
          .children(sandboxes.map((machine) => row(machine, false))),
      ],
    )
  },
})
