import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Machine } from "@lasso/protocol"
import { Effect, Schema, Stream } from "effect"
import { addMachine, loadMachines, removeMachine } from "../client.ts"
import { Mark } from "../ui.ts"
import { addSandbox } from "./client.ts"
import { SettingsSectionEvents } from "./events.ts"

export const MachinesSectionMessage = UiSchema.TaggedEnum({
  Ticked: {},
  SucceededListMachines: { machines: Schema.Array(Machine) },
  FailedListMachines: { reason: Schema.String },
  UpdatedTarget: { value: Schema.String },
  UpdatedName: { value: Schema.String },
  SubmittedMachine: {},
  SucceededAddMachine: { name: Schema.String },
  FailedAddMachine: { reason: Schema.String },
  UpdatedSandbox: { value: Schema.String },
  SubmittedSandbox: {},
  SucceededAddSandbox: { name: Schema.String },
  FailedAddSandbox: { reason: Schema.String, absent: Schema.Boolean },
  ClickedRemove: { name: Schema.String },
  ClickedKeep: {},
  ClickedConfirmRemove: { name: Schema.String },
  SucceededRemoveMachine: { name: Schema.String },
  FailedRemoveMachine: { reason: Schema.String },
})
export type MachinesSectionMessage = typeof MachinesSectionMessage.Type

export const ListMachines = Command.make("settings/ListMachines", {}, () =>
  Effect.promise(async () => {
    const answer = await loadMachines()
    return answer.ok
      ? MachinesSectionMessage.SucceededListMachines({ machines: answer.value })
      : MachinesSectionMessage.FailedListMachines({ reason: answer.reason })
  }),
)

export const AddMachine = Command.make(
  "settings/AddMachine",
  { args: { target: Schema.String, name: Schema.optional(Schema.String) } },
  ({ target, name }) =>
    Effect.promise(async () => {
      const answer = await addMachine(target, name)
      return answer.ok
        ? MachinesSectionMessage.SucceededAddMachine({ name: name ?? target })
        : MachinesSectionMessage.FailedAddMachine({ reason: answer.reason })
    }),
)

export const AddSandbox = Command.make(
  "settings/AddSandbox",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const answer = await addSandbox(name)
      return answer.ok
        ? MachinesSectionMessage.SucceededAddSandbox({ name })
        : MachinesSectionMessage.FailedAddSandbox({ reason: answer.reason, absent: answer.absent })
    }),
)

export const RemoveMachine = Command.make(
  "settings/RemoveMachine",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const answer = await removeMachine(name)
      return answer.ok
        ? MachinesSectionMessage.SucceededRemoveMachine({ name })
        : MachinesSectionMessage.FailedRemoveMachine({ reason: answer.reason })
    }),
)

const MachinesSectionProps = Schema.Struct({
  /** This machine's name in herdr-core. */
  core: Schema.String,
  /** What runs on each machine, by its name (this machine's under `core`): agents, and `bot <name>`. */
  runs: Schema.Record(Schema.String, Schema.Array(Schema.String)),
})

const MachinesSectionModel = Schema.Struct({
  /** Null until the first answer. */
  machines: Schema.NullOr(Schema.Array(Machine)),
  error: Schema.NullOr(Schema.String),
  target: Schema.String,
  name: Schema.String,
  adding: Schema.Boolean,
  sandbox: Schema.String,
  addingSandbox: Schema.Boolean,
  sandboxError: Schema.NullOr(Schema.String),
  /** The server has no way yet to make a sandbox. */
  sandboxAbsent: Schema.Boolean,
  /** The machine whose removal waits for a second press. */
  confirming: Schema.NullOr(Schema.String),
})

const sandboxName = /^[a-z][a-z0-9-]{1,30}$/

const stateWords = (state: string) =>
  state === "connected" ? "Connected" : state === "connecting" ? "Connecting…" : state

const markOf = (state: string) =>
  state === "connected" ? "running" : state === "connecting" ? "working" : "error"

/**
 * Settings › Machines: this machine and the others herdr-core reaches, over
 * ssh or as an isb sandbox, with what runs on each. One that runs nothing can
 * be removed. Read again every five seconds, so a connecting machine settles.
 */
export const MachinesSection = Html.component({
  name: "MachinesSection",
  props: MachinesSectionProps,
  model: MachinesSectionModel,
  message: MachinesSectionMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      machines: null,
      error: null,
      target: "",
      name: "",
      adding: false,
      sandbox: "",
      addingSandbox: false,
      sandboxError: null,
      sandboxAbsent: false,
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
    SucceededAddMachine: ($, { name }) =>
      $.evolve({ adding: false, target: "", name: "" })
        .run(ListMachines.make())
        .emit(
          SettingsSectionEvents.Changed({ what: "machines" }),
          SettingsSectionEvents.Noticed({ text: `Added ${name}` }),
        ),
    FailedAddMachine: ($, { reason }) => $.evolve({ adding: false, error: reason }),
    UpdatedSandbox: ($, { value }) => $.evolve({ sandbox: value, sandboxError: null }),
    SubmittedSandbox: ($) => {
      const name = $.model.sandbox.trim()
      return $.model.addingSandbox || !sandboxName.test(name)
        ? $.model
        : $.evolve({ addingSandbox: true, sandboxError: null }).run(AddSandbox.make({ name }))
    },
    SucceededAddSandbox: ($, { name }) =>
      $.evolve({ addingSandbox: false, sandbox: "" })
        .run(ListMachines.make())
        .emit(
          SettingsSectionEvents.Changed({ what: "machines" }),
          SettingsSectionEvents.Noticed({ text: `Made the sandbox ${name}` }),
        ),
    FailedAddSandbox: ($, { reason, absent }) =>
      absent
        ? $.evolve({ addingSandbox: false, sandboxAbsent: true })
        : $.evolve({ addingSandbox: false, sandboxError: reason }),
    ClickedRemove: ($, { name }) => $.evolve({ confirming: name }),
    ClickedKeep: ($) => $.evolve({ confirming: null }),
    ClickedConfirmRemove: ($, { name }) =>
      $.evolve({ confirming: null, error: null }).run(RemoveMachine.make({ name })),
    SucceededRemoveMachine: ($, { name }) =>
      $.run(ListMachines.make()).emit(
        SettingsSectionEvents.Changed({ what: "machines" }),
        SettingsSectionEvents.Noticed({ text: `Removed ${name}` }),
      ),
    FailedRemoveMachine: ($, { reason }) => $.evolve({ error: reason }).run(ListMachines.make()),
  },
  subscriptions: () => [
    Subscription.make("refresh", "5 seconds", (every) =>
      Stream.tick(every).pipe(
        Stream.drop(1),
        Stream.map(() => MachinesSectionMessage.Ticked()),
      ),
    ),
  ],
  view: (h, model) => {
    const { core, runs } = h.props
    const rows = [
      {
        name: core || "This machine",
        state: "connected",
        kind: "This machine",
        target: "where lasso runs",
        runs: runs[core] ?? [],
        removable: false,
      },
      ...(model.machines ?? []).map((machine) => ({
        name: machine.name,
        state: machine.state,
        kind: machine.via ? "isb sandbox" : "ssh",
        target: machine.target,
        runs: runs[machine.name] ?? [],
        removable: true,
      })),
    ]
    const sandboxDraft = model.sandbox.trim()
    return h.div.class("settings-body").children(
      h.section.class("setup-section").children(
        h.div
          .class("section-head")
          .children(
            h.h2.class("section-label").children("Machines"),
            h.span.class("muted small").children("A machine that runs nothing can be removed."),
          ),
        model.error !== null &&
          h.p.class("hint text-error").attr("role", "alert").children(model.error),
        model.machines === null && model.error === null
          ? h.p.class("empty").children("Reading the machines…")
          : h.div.class("table-wrap").children(
              h.table
                .class("table machines")
                .attr("aria-label", "Machines")
                .children(
                  h.thead.children(
                    h.tr.children(
                      h.th.attr("scope", "col").children("Name"),
                      h.th.attr("scope", "col").children("State"),
                      h.th.attr("scope", "col").children("Kind"),
                      h.th.attr("scope", "col").children("Runs"),
                      h.th
                        .attr("scope", "col")
                        .children(h.span.class("visually-hidden").children("Actions")),
                    ),
                  ),
                  h.tbody.children(
                    rows.map((row) =>
                      h.tr.key(row.name).children(
                        h.th
                          .attr("scope", "row")
                          .children(
                            h.div.class("mono").children(row.name),
                            h.div.class("muted small mono").children(row.target),
                          ),
                        h.td.children(
                          h.span
                            .class("state")
                            .attr("data-state", row.state)
                            .children(Mark(h, markOf(row.state)), stateWords(row.state)),
                        ),
                        h.td.children(row.kind),
                        h.td
                          .class("runs")
                          .children(
                            row.runs.length === 0
                              ? h.span.class("muted").children("Nothing")
                              : row.runs.join(", "),
                          ),
                        h.td.class("cell-action").children(
                          row.removable &&
                            row.runs.length === 0 &&
                            (model.confirming === row.name
                              ? h.span.class("inline-confirm").children(
                                  `Remove ${row.name}?`,
                                  h.button
                                    .class("button button-small button-primary")
                                    .attr("type", "button")
                                    .on(
                                      "click",
                                      MachinesSectionMessage.ClickedConfirmRemove({
                                        name: row.name,
                                      }),
                                    )
                                    .children("Remove"),
                                  h.button
                                    .class("button button-small button-quiet")
                                    .attr("type", "button")
                                    .on("click", MachinesSectionMessage.ClickedKeep())
                                    .children("Keep"),
                                )
                              : h.button
                                  .class("link-button")
                                  .attr("type", "button")
                                  .attr("aria-label", `Remove ${row.name}`)
                                  .on(
                                    "click",
                                    MachinesSectionMessage.ClickedRemove({ name: row.name }),
                                  )
                                  .children("Remove")),
                        ),
                      ),
                    ),
                  ),
                ),
            ),
        h.form
          .class("inline-form")
          .attr("novalidate", "")
          .attr("aria-label", "Add a sandbox")
          .on("submit", MachinesSectionMessage.SubmittedSandbox(), { preventDefault: true })
          .children(
            h.label.class("field-label").attr("for", h.id("sandbox")).children("Add a sandbox"),
            h.div.class("inline-form-row").children(
              h.input
                .id(h.id("sandbox"))
                .class("field mono")
                .attr("placeholder", "lasso-scratch")
                .attr("autocomplete", "off")
                .attr("autocapitalize", "none")
                .attr("spellcheck", "false")
                .value(model.sandbox)
                .on("input", ({ value }) => MachinesSectionMessage.UpdatedSandbox({ value })),
              h.button
                .class("button")
                .attr("type", "submit")
                .disabled(model.sandboxAbsent || !sandboxName.test(sandboxDraft))
                .children(model.addingSandbox ? "Adding…" : "Add sandbox"),
            ),
            model.sandboxAbsent
              ? h.p
                  .class("hint")
                  .attr("role", "status")
                  .children("Not available yet: this lasso cannot make a sandbox from here.")
              : model.sandboxError !== null
                ? h.p.class("hint text-error").attr("role", "alert").children(model.sandboxError)
                : h.p
                    .class("hint")
                    .children(
                      "An isb container with only its own folder mounted. Agents and bots can then be started on it.",
                    ),
          ),
        h.form
          .class("inline-form")
          .attr("novalidate", "")
          .attr("aria-label", "Add a machine")
          .on("submit", MachinesSectionMessage.SubmittedMachine(), { preventDefault: true })
          .children(
            h.label.class("field-label").attr("for", h.id("target")).children("ssh target"),
            h.div.class("inline-form-row").children(
              h.input
                .id(h.id("target"))
                .class("field mono")
                .attr("placeholder", "Host or user@host")
                .attr("autocomplete", "off")
                .attr("autocapitalize", "none")
                .attr("spellcheck", "false")
                .value(model.target)
                .on("input", ({ value }) => MachinesSectionMessage.UpdatedTarget({ value })),
              h.input
                .id(h.id("name"))
                .class("field field-small mono")
                .attr("aria-label", "Name")
                .attr("placeholder", "Name (optional)")
                .attr("autocomplete", "off")
                .attr("autocapitalize", "none")
                .attr("spellcheck", "false")
                .value(model.name)
                .on("input", ({ value }) => MachinesSectionMessage.UpdatedName({ value })),
              h.button
                .class("button")
                .attr("type", "submit")
                .children(model.adding ? "Adding…" : "Add machine"),
            ),
            h.p
              .class("hint")
              .children("A Host from ~/.ssh/config, or user@host. Its terminals join the fleet."),
          ),
      ),
    )
  },
})
