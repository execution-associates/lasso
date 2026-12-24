import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Provider } from "@throne/protocol"
import { Effect, Schema } from "effect"
import { Failed as FailedRead, Skeleton } from "../ui/Loading.ts"
import { SettingsPart, SettingsSectionEvents } from "./events.ts"
import { Fallbacks, FallbacksPanel } from "./FallbacksPanel.ts"
import { poolOf, readFallbacks } from "./pool.ts"
import { ClaudeApiPanel } from "./ClaudeApiPanel.ts"
import { ProvidersPanel } from "./ProvidersPanel.ts"
import { OpenRow, Setting, SettingRows, unread } from "./Setting.ts"

export const ModelsSectionMessage = UiSchema.TaggedEnum({
  ClickedRetry: {},
  SucceededLoadFallbacks: { fallbacks: Fallbacks },
  FailedLoadFallbacks: { reason: Schema.String },
  SavedFallbacks: { fallbacks: Fallbacks },
  Noticed: { text: Schema.String },
  Changed: { what: SettingsPart },
})
const M = ModelsSectionMessage

export const LoadFallbacks = Command.make("settings/LoadFallbacks", {}, () =>
  Effect.promise(async () => {
    const answer = await readFallbacks()
    return answer.ok
      ? M.SucceededLoadFallbacks({ fallbacks: answer.value })
      : M.FailedLoadFallbacks({ reason: answer.reason })
  }),
)

const relay = {
  Noticed: ({ text }: { readonly text: string }) => M.Noticed({ text }),
  Changed: ({ what }: { readonly what: SettingsPart }) => M.Changed({ what }),
}

/**
 * Settings › Models: where models come from (Providers), the key that bills
 * the plan's API credits (Claude API), and each model's fallbacks, which go
 * wherever the model is used (Fallbacks).
 */
export const ModelsSection = Html.component({
  name: "ModelsSection",
  props: Schema.Struct({
    open: OpenRow,
    providers: Schema.Array(Provider),
    /** Whether throne has answered for the providers yet (absent: it has). */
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
    const { open, providers, now } = h.props
    return SettingRows(
      h,
      ProvidersPanel(h, {
        props: { open, providers, loaded: h.props.providersLoaded !== false },
        onEmit: relay,
      }),
      ClaudeApiPanel(h, { props: { open }, onEmit: { Noticed: relay.Noticed } }),
      model.fallbacks === null
        ? Setting(
            h,
            {
              section: "models",
              row: "fallbacks",
              open,
              summary: unread(model.error),
              title: "Fallbacks",
              hook: "fallbacks",
            },
            model.error !== null
              ? FailedRead(h, model.error, M.ClickedRetry())
              : Skeleton(h, { label: "Loading the fallbacks…", rows: 2 }),
          )
        : FallbacksPanel(h, {
            props: { open, fallbacks: model.fallbacks, models: poolOf(providers), now },
            onEmit: {
              Noticed: relay.Noticed,
              Saved: ({ fallbacks }) => M.SavedFallbacks({ fallbacks }),
            },
          }),
    )
  },
})
