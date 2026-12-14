import { UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Machine } from "@lasso/protocol"
import { Schema } from "effect"
import { PanelStack } from "../ui/Panel.ts"
import { SettingsPart, SettingsSectionEvents } from "./events.ts"
import { NamingPanel } from "./NamingPanel.ts"
import { NewAgentViewPanel } from "./NewAgentViewPanel.ts"
import { RepoRootsPanel } from "./RepoRootsPanel.ts"

export const AgentsSectionMessage = UiSchema.TaggedEnum({
  Noticed: { text: Schema.String },
  Changed: { what: SettingsPart },
})
const M = AgentsSectionMessage

/**
 * Settings › Agents: where agents start, what their page opens on, and how
 * they are named. The folders the new-agent dialog looks in for repositories,
 * Chat or Terminal, and the endpoint and CLIs that name new agents and terminals.
 */
export const AgentsSection = Html.component({
  name: "AgentsSection",
  props: Schema.Struct({ core: Schema.String, machines: Schema.Array(Machine) }),
  model: Schema.Struct({}),
  message: AgentsSectionMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) => $.set({}),
  update: {
    Noticed: ($, { text }) => $.emit(SettingsSectionEvents.Noticed({ text })),
    Changed: ($, { what }) => $.emit(SettingsSectionEvents.Changed({ what })),
  },
  view: (h) =>
    PanelStack(
      h,
      NewAgentViewPanel(h, {
        props: h.props,
        onEmit: {
          Noticed: ({ text }) => M.Noticed({ text }),
          Changed: ({ what }) => M.Changed({ what }),
        },
      }),
      RepoRootsPanel(h, {
        props: {},
        onEmit: {
          Noticed: ({ text }) => M.Noticed({ text }),
          Changed: ({ what }) => M.Changed({ what }),
        },
      }),
      NamingPanel(h, {
        props: {},
        onEmit: { Noticed: ({ text }) => M.Noticed({ text }) },
      }),
    ),
})
