import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Machine } from "@lasso/protocol"
import { Effect, Schema, Stream } from "effect"
import { addMachine, loadMachines, removeMachine } from "../client.ts"
import type { MarkKind } from "../ui.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Hint } from "../ui/FormRow.ts"
import { Panel, PanelStack } from "../ui/Panel.ts"
import { Table, Trunc } from "../ui/Table.ts"
import { addSandbox } from "./client.ts"
import { SettingsSectionEvents } from "./events.ts"
import { AddForm, Confirm, Empty, ErrorLine, State } from "./parts.ts"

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

const markOf = (state: string): MarkKind =>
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
    const quietInput = (id: string, extra?: string) =>
      h.input
        .id(id)
        .class(fieldClass(`font-mono ${extra ?? "flex-1"}`))
        .attr("autocomplete", "off")
        .attr("autocapitalize", "none")
        .attr("spellcheck", "false")
    return PanelStack(
      h,
      Panel(
        h,
        { title: "Machines", description: "A machine that runs nothing can be removed." },
        model.error !== null && ErrorLine(h, model.error),
        model.machines === null && model.error === null
          ? Empty(h, "Reading the machines…")
          : Table(h, {
              hook: "machines",
              label: "Machines",
              rowHeader: true,
              columns: [
                { label: "Name" },
                { label: "State" },
                { label: "Kind" },
                { label: "Runs", wrap: true },
                { label: "Actions", hidden: true },
              ],
              rows: rows.map((row) => ({
                key: row.name,
                cells: [
                  h.div
                    .class("flex flex-col")
                    .children(
                      h.span.class("font-mono text-13 text-strong").children(row.name),
                      Trunc(h, row.target, "font-mono text-12 text-muted"),
                    ),
                  h.span
                    .attr("data-state", row.state)
                    .children(State(h, markOf(row.state), stateWords(row.state))),
                  row.kind,
                  h.span
                    .class("runs")
                    .children(
                      row.runs.length === 0
                        ? h.span.class("text-muted").children("Nothing")
                        : row.runs.join(", "),
                    ),
                  row.removable &&
                    row.runs.length === 0 &&
                    (model.confirming === row.name
                      ? Confirm(h, {
                          question: `Remove ${row.name}?`,
                          yes: "Remove",
                          confirm: MachinesSectionMessage.ClickedConfirmRemove({ name: row.name }),
                          no: "Keep",
                          cancel: MachinesSectionMessage.ClickedKeep(),
                        })
                      : Button(h, {
                          kind: "link",
                          label: "Remove",
                          ariaLabel: `Remove ${row.name}`,
                        }).on("click", MachinesSectionMessage.ClickedRemove({ name: row.name }))),
                ],
              })),
            }),
        AddForm(
          h,
          {
            label: "Add a sandbox",
            for: h.id("sandbox"),
            name: "Add a sandbox",
            submit: MachinesSectionMessage.SubmittedSandbox(),
            hint: model.sandboxAbsent
              ? h.span
                  .class("hint basis-full text-12 text-muted")
                  .attr("role", "status")
                  .children("Not available yet: this lasso cannot make a sandbox from here.")
              : model.sandboxError !== null
                ? h.span
                    .class("hint basis-full text-12 text-bad")
                    .attr("role", "alert")
                    .children(model.sandboxError)
                : Hint(
                    h,
                    "An isb container with only its own folder mounted. Agents and bots can then be started on it.",
                  ),
          },
          quietInput(h.id("sandbox"))
            .attr("placeholder", "lasso-scratch")
            .value(model.sandbox)
            .on("input", ({ value }) => MachinesSectionMessage.UpdatedSandbox({ value })),
          Button(h, {
            label: model.addingSandbox ? "Adding…" : "Add sandbox",
            type: "submit",
          }).disabled(model.sandboxAbsent || !sandboxName.test(sandboxDraft)),
        ),
        AddForm(
          h,
          {
            label: "ssh target",
            for: h.id("target"),
            name: "Add a machine",
            submit: MachinesSectionMessage.SubmittedMachine(),
            hint: Hint(h, "A Host from ~/.ssh/config, or user@host. Its terminals join the fleet."),
          },
          quietInput(h.id("target"))
            .attr("placeholder", "Host or user@host")
            .value(model.target)
            .on("input", ({ value }) => MachinesSectionMessage.UpdatedTarget({ value })),
          quietInput(h.id("name"), "w-1/3")
            .attr("aria-label", "Name")
            .attr("placeholder", "Name (optional)")
            .value(model.name)
            .on("input", ({ value }) => MachinesSectionMessage.UpdatedName({ value })),
          Button(h, { label: model.adding ? "Adding…" : "Add machine", type: "submit" }),
        ),
      ),
    )
  },
})
