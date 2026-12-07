import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { loadNewAgentView, setNewAgentView } from "../client.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Loading } from "../ui/Loading.ts"
import { Panel } from "../ui/Panel.ts"
import { Segmented } from "../ui/Segmented.ts"
import { SettingsSectionEvents } from "./events.ts"
import { ErrorLine } from "./parts.ts"

const View = Schema.Literals(["chat", "terminal"])

export const NewAgentViewPanelMessage = UiSchema.TaggedEnum({
  SucceededLoad: { view: View },
  Picked: { view: View },
  SucceededSave: { view: View },
  Failed: { reason: Schema.String },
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

/**
 * Settings › Agents › Opens on: whether an agent's page shows its Chat or its
 * Terminal until it is switched there, the Chat until it is set. Kept in lasso, so every browser and
 * device opens agents the same way. A phone always shows the Chat.
 */
export const NewAgentViewPanel = Html.component({
  name: "NewAgentViewPanel",
  props: Schema.Struct({}),
  model: Schema.Struct({
    /** Null until read. */
    view: Schema.NullOr(View),
    error: Schema.NullOr(Schema.String),
  }),
  message: NewAgentViewPanelMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) => $.set({ view: null, error: null }).run(LoadNewAgentView.make()),
  update: {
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
  view: (h, model) =>
    Panel(
      h,
      {
        title: "Opens on",
        hook: "new-agent-view",
        description:
          "What an agent's page shows until you switch it: its Chat or its Terminal, the Chat until you set it. An agent you have switched keeps your choice; a phone always shows the Chat.",
      },
      model.error !== null && ErrorLine(h, model.error),
      model.view === null && model.error === null
        ? Loading(h, "Loading…")
        : Form(
            h,
            FormRow(
              h,
              { label: "Agents open on" },
              Segmented(h, {
                label: "What an agent opens on",
                items: [
                  {
                    label: "Chat",
                    on: model.view === "chat",
                    message: M.Picked({ view: "chat" }),
                  },
                  {
                    label: "Terminal",
                    on: model.view === "terminal",
                    message: M.Picked({ view: "terminal" }),
                  },
                ],
              }),
            ),
          ),
    ),
})
