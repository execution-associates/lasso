import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Machine, Provider } from "@throne/protocol"
import { Effect, Schema } from "effect"
import { ClaudeUpdatesPanel } from "./ClaudeUpdatesPanel.ts"
import { SettingsPart, SettingsSectionEvents } from "./events.ts"
import { NamingPanel } from "./NamingPanel.ts"
import { NewAgentViewPanel } from "./NewAgentViewPanel.ts"
import { poolOf, readFallbacks } from "./pool.ts"
import { ProfilesSection } from "./ProfilesSection.ts"
import { RepoRootsPanel } from "./RepoRootsPanel.ts"
import { ServerPanel } from "./ServerPanel.ts"
import { OpenRow, SettingList } from "./Setting.ts"
import { SubagentsPanel } from "./SubagentsPanel.ts"

const Chains = Schema.Record(Schema.String, Schema.Array(Schema.String))

export const AgentsSectionMessage = UiSchema.TaggedEnum({
  LoadedChains: { chains: Chains },
  Noticed: { text: Schema.String },
  Changed: { what: SettingsPart },
})
const M = AgentsSectionMessage

/** Each model's fallbacks, which Subagents shows beside its model; without them it shows none. */
export const LoadChains = Command.make("settings/LoadChains", {}, () =>
  Effect.promise(async () => {
    const answer = await readFallbacks()
    return M.LoadedChains({ chains: answer.ok ? answer.value.chains : {} })
  }),
)

const relay = {
  Noticed: ({ text }: { readonly text: string }) => M.Noticed({ text }),
  Changed: ({ what }: { readonly what: SettingsPart }) => M.Changed({ what }),
}

/**
 * Settings › Agents: where agents start and what their page opens on, where
 * their repositories are, how they are named, the environments they run with
 * off the subscription (Profiles), the types they can launch (Subagents), and
 * the daily restart of bots onto a newer Claude Code.
 */
export const AgentsSection = Html.component({
  name: "AgentsSection",
  props: Schema.Struct({
    open: OpenRow,
    core: Schema.String,
    machines: Schema.Array(Machine),
    providers: Schema.Array(Provider),
  }),
  model: Schema.Struct({ chains: Chains }),
  message: AgentsSectionMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) => $.set({ chains: {} }).run(LoadChains.make()),
  update: {
    LoadedChains: ($, { chains }) => $.evolve({ chains }),
    Noticed: ($, { text }) => $.emit(SettingsSectionEvents.Noticed({ text })),
    Changed: ($, { what }) => $.emit(SettingsSectionEvents.Changed({ what })),
  },
  view: (h, model) => {
    const { open, core, machines, providers } = h.props
    return SettingList(
      h,
      NewAgentViewPanel(h, { props: { open, core, machines }, onEmit: relay }),
      RepoRootsPanel(h, { props: { open }, onEmit: relay }),
      NamingPanel(h, { props: { open }, onEmit: { Noticed: relay.Noticed } }),
      ProfilesSection(h, { props: { open, providers }, onEmit: relay }),
      SubagentsPanel(h, {
        props: {
          open,
          models: poolOf(providers),
          chains: model.chains,
          providers: providers.filter((p) => p.api !== "subscription").map((p) => p.name),
        },
        onEmit: relay,
      }),
      ClaudeUpdatesPanel(h, { props: { open }, onEmit: relay }),
      ServerPanel(h, { props: { open, parts: ["agents"] }, onEmit: relay }),
    )
  },
})
