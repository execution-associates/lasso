import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Provider } from "@lasso/protocol"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import { PanelStack } from "../ui/Panel.ts"
import { SettingsPart, SettingsSectionEvents } from "./events.ts"
import { poolOf } from "./ModelsSection.ts"
import { NamingPanel } from "./NamingPanel.ts"
import { RepoRootsPanel } from "./RepoRootsPanel.ts"

const Chains = Schema.Record(Schema.String, Schema.Array(Schema.String))

export const AgentsSectionMessage = UiSchema.TaggedEnum({
  SucceededLoadChains: { chains: Chains },
  Noticed: { text: Schema.String },
  Changed: { what: SettingsPart },
})
const M = AgentsSectionMessage

export const LoadChains = Command.make("settings/LoadChains", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/fallbacks")
    try {
      if (answer.ok) {
        return M.SucceededLoadChains({
          chains: Schema.decodeUnknownSync(Schema.Struct({ chains: Chains }))(answer.body).chains,
        })
      }
    } catch {
      // Naming shows no fallbacks; nothing else depends on them here.
    }
    return M.SucceededLoadChains({ chains: {} })
  }),
)

/**
 * Settings › Agents: where agents start and how they are named. The folders
 * the new-agent dialog looks in for repositories, and the model that names
 * new agents and terminals, from the same pool as everything else.
 */
export const AgentsSection = Html.component({
  name: "AgentsSection",
  props: Schema.Struct({ providers: Schema.Array(Provider) }),
  model: Schema.Struct({ chains: Chains }),
  message: AgentsSectionMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) => $.set({ chains: {} }).run(LoadChains.make()),
  update: {
    SucceededLoadChains: ($, { chains }) => $.evolve({ chains }),
    Noticed: ($, { text }) => $.emit(SettingsSectionEvents.Noticed({ text })),
    Changed: ($, { what }) => $.emit(SettingsSectionEvents.Changed({ what })),
  },
  view: (h, model) =>
    PanelStack(
      h,
      RepoRootsPanel(h, {
        props: {},
        onEmit: {
          Noticed: ({ text }) => M.Noticed({ text }),
          Changed: ({ what }) => M.Changed({ what }),
        },
      }),
      NamingPanel(h, {
        props: { models: poolOf(h.props.providers), chains: model.chains },
        onEmit: { Noticed: ({ text }) => M.Noticed({ text }) },
      }),
    ),
})
