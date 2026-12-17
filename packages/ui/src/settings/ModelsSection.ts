import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Provider } from "@lasso/protocol"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import { Failed as FailedRead, Skeleton } from "../ui/Loading.ts"
import { Panel, PanelStack } from "../ui/Panel.ts"
import { SettingsPart, SettingsSectionEvents } from "./events.ts"
import { Fallbacks, FallbacksPanel } from "./FallbacksPanel.ts"
import { ProfilesSection } from "./ProfilesSection.ts"
import { ClaudeApiPanel } from "./ClaudeApiPanel.ts"
import { ProvidersPanel } from "./ProvidersPanel.ts"
import { SubagentsPanel } from "./SubagentsPanel.ts"

/** Every model in the pool that is switched on, as `<provider>/<model>`. */
export const poolOf = (providers: ReadonlyArray<Provider>): ReadonlyArray<string> =>
  providers.flatMap((provider) =>
    provider.models
      .filter((model) => model.available !== false)
      .map((model) => `${provider.name}/${model.id}`),
  )

export const ModelsSectionMessage = UiSchema.TaggedEnum({
  ClickedRetry: {},
  SucceededLoadFallbacks: { fallbacks: Fallbacks },
  FailedLoadFallbacks: { reason: Schema.String },
  SavedFallbacks: { fallbacks: Fallbacks },
  Noticed: { text: Schema.String },
  Changed: { what: SettingsPart },
})
const M = ModelsSectionMessage

const decode = Schema.decodeUnknownSync(Fallbacks)

export const LoadFallbacks = Command.make("settings/LoadFallbacks", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/fallbacks")
    if (!answer.ok) return M.FailedLoadFallbacks({ reason: answer.reason })
    try {
      return M.SucceededLoadFallbacks({ fallbacks: decode(answer.body) })
    } catch {
      return M.FailedLoadFallbacks({ reason: "lasso's answer made no sense" })
    }
  }),
)

const relay = {
  Noticed: ({ text }: { readonly text: string }) => M.Noticed({ text }),
  Changed: ({ what }: { readonly what: SettingsPart }) => M.Changed({ what }),
}

/**
 * Settings › Models: where models come from (Providers), the environments
 * agents and bots run with off the subscription (Profiles), the subagent
 * types any session with the lasso mod launches (Subagents), and each
 * model's fallbacks, which go wherever the model is used (Fallbacks).
 */
export const ModelsSection = Html.component({
  name: "ModelsSection",
  props: Schema.Struct({
    providers: Schema.Array(Provider),
    /** Whether lasso has answered for the providers yet (absent: it has). */
    providersLoaded: Schema.optionalKey(Schema.Boolean),
    now: Schema.Number,
  }),
  model: Schema.Struct({
    fallbacks: Schema.NullOr(Fallbacks),
    error: Schema.NullOr(Schema.String),
  }),
  message: ModelsSectionMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) => $.set({ fallbacks: null, error: null }).run(LoadFallbacks.make()),
  update: {
    ClickedRetry: ($) => $.evolve({ error: null }).run(LoadFallbacks.make()),
    SucceededLoadFallbacks: ($, { fallbacks }) => $.evolve({ fallbacks, error: null }),
    FailedLoadFallbacks: ($, { reason }) => $.evolve({ error: reason }),
    SavedFallbacks: ($, { fallbacks }) =>
      $.evolve({ fallbacks }).emit(SettingsSectionEvents.Changed({ what: "models" })),
    Noticed: ($, { text }) => $.emit(SettingsSectionEvents.Noticed({ text })),
    // A change of providers can change every picker: the fallbacks are read again too.
    Changed: ($, { what }) =>
      $.run(LoadFallbacks.make()).emit(SettingsSectionEvents.Changed({ what })),
  },
  view: (h, model) => {
    const { providers, now } = h.props
    const models = poolOf(providers)
    const chains = model.fallbacks?.chains ?? {}
    return PanelStack(
      h,
      ProvidersPanel(h, {
        props: { providers, loaded: h.props.providersLoaded !== false },
        onEmit: relay,
      }),
      ClaudeApiPanel(h, { props: {}, onEmit: { Noticed: relay.Noticed } }),
      ProfilesSection(h, { props: { providers }, onEmit: relay }),
      SubagentsPanel(h, {
        props: {
          models,
          chains,
          providers: providers.filter((p) => p.api !== "subscription").map((p) => p.name),
        },
        onEmit: relay,
      }),
      model.fallbacks === null
        ? Panel(
            h,
            { title: "Fallbacks", hook: "fallbacks" },
            model.error !== null
              ? FailedRead(h, model.error, M.ClickedRetry())
              : Skeleton(h, { label: "Loading the fallbacks…", rows: 2 }),
          )
        : FallbacksPanel(h, {
            props: { fallbacks: model.fallbacks, models, now },
            onEmit: {
              Noticed: relay.Noticed,
              Saved: ({ fallbacks }) => M.SavedFallbacks({ fallbacks }),
            },
          }),
    )
  },
})
