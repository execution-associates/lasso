import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Machine } from "@throne/protocol"
import { Effect, Schema } from "effect"
import {
  loadAgentDefaults,
  loadNewAgentView,
  saveAgentDefaults,
  setNewAgentView,
} from "../client.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow, Hint } from "../ui/FormRow.ts"
import { Loading } from "../ui/Loading.ts"
import { Segmented } from "../ui/Segmented.ts"
import { SettingsSectionEvents } from "./events.ts"
import { ErrorLine } from "./parts.ts"
import { OpenRow, Setting, unread } from "./Setting.ts"

const View = Schema.Literals(["chat", "terminal"])

export const NewAgentViewPanelMessage = UiSchema.TaggedEnum({
  SucceededLoad: { view: View },
  Picked: { view: View },
  SucceededSave: { view: View },
  Failed: { reason: Schema.String },
  ReceivedMachine: { machine: Schema.String },
  PickedMachine: { machine: Schema.String },
  MachineFailed: { reason: Schema.String },
})
const M = NewAgentViewPanelMessage

export const LoadNewAgentView = Command.make("settings/LoadNewAgentView", {}, () =>
  Effect.promise(async () => {
    const answer = await loadNewAgentView()
    return answer.ok ? M.SucceededLoad({ view: answer.value }) : M.Failed({ reason: answer.reason })
  }),
)

export const SaveNewAgentView = Command.make(
  "settings/SaveNewAgentView",
  { args: { view: View } },
  ({ view }) =>
    Effect.promise(async () => {
      const answer = await setNewAgentView(view)
      return answer.ok
        ? M.SucceededSave({ view: answer.value })
        : M.Failed({ reason: answer.reason })
    }),
)

// The local machine is stored by omission, so it follows the server's name.
const machineResult = (answer: Awaited<ReturnType<typeof loadAgentDefaults>>) =>
  answer.ok
    ? M.ReceivedMachine({ machine: answer.value.machine ?? "" })
    : M.MachineFailed({ reason: answer.reason })

export const LoadDefaultMachine = Command.make("settings/LoadDefaultMachine", {}, () =>
  Effect.promise(async () => machineResult(await loadAgentDefaults())),
)

export const SaveDefaultMachine = Command.make(
  "settings/SaveDefaultMachine",
  {
    args: { machine: Schema.NullOr(Schema.String) },
  },
  ({ machine }) => Effect.promise(async () => machineResult(await saveAgentDefaults({ machine }))),
)

export const NewAgentViewPanel = Html.component({
  name: "NewAgentViewPanel",
  props: Schema.Struct({ open: OpenRow, core: Schema.String, machines: Schema.Array(Machine) }),
  model: Schema.Struct({
    view: Schema.NullOr(View),
    error: Schema.NullOr(Schema.String),
    machine: Schema.NullOr(Schema.String),
    saving: Schema.NullOr(Schema.String),
    machineError: Schema.NullOr(Schema.String),
  }),
  message: NewAgentViewPanelMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({ view: null, error: null, machine: null, saving: null, machineError: null })
      .run(LoadNewAgentView.make())
      .run(LoadDefaultMachine.make()),
  update: {
    ReceivedMachine: ($, { machine }) => $.evolve({ machine, saving: null, machineError: null }),
    PickedMachine: ($, { machine }) =>
      $.model.saving !== null
        ? $.model
        : $.evolve({ saving: machine, machineError: null }).run(
            SaveDefaultMachine.make({ machine: machine || null }),
          ),
    MachineFailed: ($, { reason }) => $.evolve({ saving: null, machineError: reason }),
    SucceededLoad: ($, { view }) => $.evolve({ view, error: null }),
    Picked: ($, { view }) =>
      view === $.model.view
        ? $.model
        : $.evolve({ view, error: null }).run(SaveNewAgentView.make({ view })),
    SucceededSave: ($, { view }) =>
      $.evolve({ view, error: null }).emit(
        SettingsSectionEvents.Noticed({
          text: view === "chat" ? "Agents open on their Chat" : "Agents open on their Terminal",
        }),
      ),
    Failed: ($, { reason }) => $.evolve({ error: reason }),
  },
  view: (h, model) => {
    const { core, machines } = h.props
    const picked = model.saving ?? model.machine
    const selected = picked === core ? "" : picked
    const missing = selected && !machines.some((one) => one.name === selected)
    return Setting(
      h,
      {
        section: "agents",
        row: "new",
        open: h.props.open,
        summary:
          model.machine === null || model.view === null
            ? unread(model.machineError ?? model.error)
            : `${selected || core || "This machine"}, opens on ${model.view === "chat" ? "Chat" : "Terminal"}`,
        title: "New agent defaults",
        hook: "new-agent-view",
      },
      Form(
        h,
        FormRow(
          h,
          { label: "Default machine", for: h.id("machine") },
          model.machine === null
            ? model.machineError === null && Loading(h, "Loading…")
            : h.select
                .id(h.id("machine"))
                .class(fieldClass("max-w-field"))
                .disabled(model.saving !== null)
                .value(selected ?? "")
                .on("change", ({ value }) => M.PickedMachine({ machine: value }))
                .children(
                  h.option
                    .key("")
                    .attr("value", "")
                    .selected(selected === "")
                    .children(core ? `${core} (this machine)` : "This machine"),
                  missing &&
                    h.option
                      .key(selected)
                      .attr("value", selected)
                      .selected(true)
                      .disabled(true)
                      .children(`${selected} (unavailable)`),
                  machines.map((one) =>
                    h.option
                      .key(one.name)
                      .attr("value", one.name)
                      .selected(selected === one.name)
                      .children(one.state === "connected" ? one.name : `${one.name} (offline)`),
                  ),
                ),
          model.machineError !== null && ErrorLine(h, model.machineError),
          Hint(
            h,
            "New agents start here. Choose another machine under Advanced for a single launch.",
          ),
        ),
        FormRow(
          h,
          { label: "Default view" },
          model.error !== null && ErrorLine(h, model.error),
          model.view === null
            ? model.error === null && Loading(h, "Loading…")
            : Segmented(h, {
                label: "What an agent opens on",
                items: [
                  { label: "Chat", on: model.view === "chat", message: M.Picked({ view: "chat" }) },
                  {
                    label: "Terminal",
                    on: model.view === "terminal",
                    message: M.Picked({ view: "terminal" }),
                  },
                ],
              }),
          Hint(h, "Existing agents keep their view. Phones always open Chat."),
        ),
      ),
    )
  },
})
