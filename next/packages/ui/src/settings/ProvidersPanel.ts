import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Provider } from "@lasso/protocol"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { FormRow, Hint } from "../ui/FormRow.ts"
import { Panel } from "../ui/Panel.ts"
import { Segmented } from "../ui/Segmented.ts"
import { Table, Trunc } from "../ui/Table.ts"
import { SettingsSectionEvents } from "./events.ts"
import { Confirm, ErrorLine } from "./parts.ts"

const Slot = Schema.Literals(["name", "baseUrl", "key", "models"])

const Draft = Schema.Struct({
  name: Schema.String,
  api: Schema.Literals(["openai-chat", "anthropic"]),
  baseUrl: Schema.String,
  key: Schema.String,
  /** Model ids, separated by commas or lines. */
  models: Schema.String,
})
type Draft = typeof Draft.Type

export const ProvidersPanelMessage = UiSchema.TaggedEnum({
  ToggledModels: { name: Schema.String },
  ToggledAvailable: { model: Schema.String, available: Schema.Boolean },
  SucceededAvailable: { model: Schema.String, available: Schema.Boolean },
  ClickedAdd: {},
  ClickedEdit: { name: Schema.String },
  ClickedCancel: {},
  PickedApi: { api: Schema.Literals(["openai-chat", "anthropic"]) },
  Edited: { slot: Slot, value: Schema.String },
  Submitted: {},
  SucceededSave: { text: Schema.String },
  Failed: { reason: Schema.String },
  ClickedRemove: { name: Schema.String },
  ClickedKeep: {},
  ClickedConfirmRemove: { name: Schema.String },
})
const M = ProvidersPanelMessage

export const SetAvailable = Command.make(
  "settings/SetModelAvailable",
  { args: { model: Schema.String, available: Schema.Boolean } },
  ({ model, available }) =>
    Effect.promise(async () => {
      const answer = await request("POST", "/api/providers/available", { model, available })
      return answer.ok
        ? M.SucceededAvailable({ model, available })
        : M.Failed({ reason: answer.reason })
    }),
)

/** Sends the saved providers whole: the detected ones never go, the server keeps them out. */
export const SaveProviders = Command.make(
  "settings/SaveProviders",
  { args: { providers: Schema.Array(Provider), text: Schema.String } },
  ({ providers, text }) =>
    Effect.promise(async () => {
      const answer = await request("PUT", "/api/providers", { providers })
      return answer.ok ? M.SucceededSave({ text }) : M.Failed({ reason: answer.reason })
    }),
)

const blank: Draft = { name: "", api: "openai-chat", baseUrl: "", key: "", models: "" }

const saved = (providers: ReadonlyArray<Provider>): Array<Provider> =>
  providers
    .filter((one) => one.detected !== true)
    .map(({ detected: _detected, ...one }) => ({
      ...one,
      models: one.models.map(({ available: _available, ...model }) => model),
    }))

/** Where a provider's models come from, in words. */
const sourceOf = (provider: Provider): string =>
  provider.api === "subscription"
    ? "this machine's Claude Code sign-in"
    : provider.api === "codex"
      ? "the ChatGPT login in ~/.codex/auth.json"
      : `${provider.baseUrl} · ${provider.key}`

/**
 * Settings › Models › Providers: where models come from. The Claude Code
 * subscription and a ChatGPT login for Codex are found on this machine with
 * nothing to set up; endpoints are added with a key reference. Each model can
 * be switched off, and is then offered nowhere and served to no one.
 */
export const ProvidersPanel = Html.component({
  name: "ProvidersPanel",
  props: Schema.Struct({ providers: Schema.Array(Provider) }),
  model: Schema.Struct({
    /** The provider whose models are open. */
    open: Schema.NullOr(Schema.String),
    /** The form: "new", or the name being edited; null when closed. */
    editing: Schema.NullOr(Schema.String),
    draft: Draft,
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    confirming: Schema.NullOr(Schema.String),
  }),
  message: ProvidersPanelMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({ open: null, editing: null, draft: blank, busy: false, error: null, confirming: null }),
  update: {
    ToggledModels: ($, { name }) => $.evolve({ open: (open) => (open === name ? null : name) }),
    ToggledAvailable: ($, { model, available }) =>
      $.evolve({ error: null }).run(SetAvailable.make({ model, available })),
    SucceededAvailable: ($, { model, available }) =>
      $.emit(
        SettingsSectionEvents.Changed({ what: "providers" }),
        SettingsSectionEvents.Noticed({ text: `${model} is ${available ? "on" : "off"}` }),
      ),
    ClickedAdd: ($) => $.evolve({ editing: "new", draft: blank, error: null }),
    ClickedEdit: ($, { name }) => {
      const provider = $.props.providers.find((one) => one.name === name)
      if (!provider || provider.api === "codex" || provider.api === "subscription") return $.model
      return $.evolve({
        editing: name,
        error: null,
        draft: {
          name: provider.name,
          api: provider.api,
          baseUrl: provider.baseUrl,
          key: provider.key,
          models: provider.models.map((one) => one.id).join(", "),
        },
      })
    },
    ClickedCancel: ($) => $.evolve({ editing: null }),
    PickedApi: ($, { api }) => $.evolve({ draft: (draft) => ({ ...draft, api }) }),
    Edited: ($, { slot, value }) => $.evolve({ draft: (draft) => ({ ...draft, [slot]: value }) }),
    Submitted: ($) => {
      const { draft, editing, busy } = $.model
      if (busy || editing === null) return $.model
      const name = draft.name.trim()
      const ids = draft.models
        .split(/[\s,]+/)
        .map((one) => one.trim())
        .filter((one) => one !== "")
      if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name))
        return $.evolve({ error: "A name is lowercase letters, digits and hyphens." })
      if (!/^https?:\/\//.test(draft.baseUrl.trim()))
        return $.evolve({ error: "The endpoint is an http:// or https:// address." })
      if (ids.length === 0) return $.evolve({ error: "Name at least one of its models." })
      const before = saved($.props.providers)
      const kept = before.find((one) => one.name === editing)
      const provider: Provider = {
        name,
        api: draft.api,
        baseUrl: draft.baseUrl.trim().replace(/\/+$/, ""),
        key: draft.key.trim(),
        ...(kept?.headers ? { headers: kept.headers } : {}),
        // A model kept keeps what lasso knew of it (its window, its reasoning).
        models: ids.map((id) => kept?.models.find((one) => one.id === id) ?? { id }),
      }
      const providers =
        editing === "new"
          ? [...before, provider]
          : before.map((one) => (one.name === editing ? provider : one))
      return $.evolve({ busy: true, error: null }).run(
        SaveProviders.make({ providers, text: `Saved ${name}` }),
      )
    },
    SucceededSave: ($, { text }) =>
      $.evolve({ busy: false, editing: null }).emit(
        SettingsSectionEvents.Changed({ what: "providers" }),
        SettingsSectionEvents.Noticed({ text }),
      ),
    Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    ClickedRemove: ($, { name }) => $.evolve({ confirming: name }),
    ClickedKeep: ($) => $.evolve({ confirming: null }),
    ClickedConfirmRemove: ($, { name }) =>
      $.evolve({ confirming: null, busy: true }).run(
        SaveProviders.make({
          providers: saved($.props.providers).filter((one) => one.name !== name),
          text: `Removed ${name}`,
        }),
      ),
  },
  view: (h, model) => {
    const providers = h.props.providers
    const open = providers.find((one) => one.name === model.open)
    const { draft } = model
    const field = (
      id: string,
      label: string,
      slot: typeof Slot.Type,
      placeholder: string,
      hint?: string,
    ) =>
      FormRow(
        h,
        { label, for: h.id(id), key: id },
        h.input
          .id(h.id(id))
          .class(fieldClass("font-mono"))
          .attr("autocomplete", "off")
          .attr("spellcheck", "false")
          .attr("placeholder", placeholder)
          .value(draft[slot])
          .on("input", ({ value }) => M.Edited({ slot, value })),
        hint !== undefined && Hint(h, hint),
      )
    return Panel(
      h,
      {
        title: "Providers",
        hook: "providers",
        description:
          "Where models come from: sign-ins found on this machine, and endpoints you add. Every model but the subscription's is served through lasso's gateway.",
        actions:
          model.editing === null
            ? [Button(h, { label: "Add a provider" }).on("click", M.ClickedAdd())]
            : [],
      },
      model.error !== null && ErrorLine(h, model.error),
      Table(h, {
        hook: "providers-table",
        label: "Providers",
        stack: true,
        rowHeader: true,
        columns: [
          { label: "Provider" },
          { label: "Source" },
          { label: "Models" },
          { label: "Actions", hidden: true },
        ],
        rows: providers.map((provider) => {
          const on = provider.models.filter((one) => one.available !== false).length
          const found = provider.api === "subscription" || provider.api === "codex"
          return {
            key: provider.name,
            cells: [
              h.span
                .class("text-13 font-medium text-strong")
                .children(
                  provider.api === "subscription"
                    ? "Claude Code subscription"
                    : provider.api === "codex"
                      ? "ChatGPT / Codex"
                      : provider.name,
                ),
              h.span
                .class("flex min-w-0 flex-col")
                .children(
                  h.span.class("text-13").children(found ? "Detected on this machine" : "Added"),
                  Trunc(h, sourceOf(provider), "font-mono text-12 text-muted"),
                ),
              h.span
                .class("text-13 whitespace-nowrap")
                .children(`${on} of ${provider.models.length} on`),
              model.confirming === provider.name
                ? Confirm(h, {
                    question: `Remove ${provider.name}? Its models leave every chain and picker.`,
                    yes: "Remove",
                    confirm: M.ClickedConfirmRemove({ name: provider.name }),
                    no: "Keep",
                    cancel: M.ClickedKeep(),
                  })
                : h.span.class("flex items-center gap-3 whitespace-nowrap").children(
                    Button(h, {
                      kind: "link",
                      label: model.open === provider.name ? "Hide models" : "Models",
                      ariaLabel: `${model.open === provider.name ? "Hide" : "Show"} ${provider.name}'s models`,
                    }).on("click", M.ToggledModels({ name: provider.name })),
                    !found &&
                      Button(h, {
                        kind: "link",
                        label: "Edit",
                        ariaLabel: `Edit ${provider.name}`,
                      }).on("click", M.ClickedEdit({ name: provider.name })),
                    !found &&
                      Button(h, {
                        kind: "link",
                        label: "Remove",
                        ariaLabel: `Remove ${provider.name}`,
                      }).on("click", M.ClickedRemove({ name: provider.name })),
                  ),
            ],
          }
        }),
      }),
      open !== undefined &&
        h.div.class("provider-models flex flex-col gap-2 border-t border-line pt-3").children(
          h.h3.class("text-13 font-medium text-strong").children(`${open.name}'s models`),
          Table(h, {
            hook: "provider-models-table",
            label: `${open.name}'s models`,
            stack: true,
            columns: [{ label: "Model" }, { label: "Named as" }, { label: "Available" }],
            rows: open.models.map((one) => {
              const id = `${open.name}/${one.id}`
              const available = one.available !== false
              return {
                key: one.id,
                ...(available ? {} : { muted: true }),
                cells: [
                  h.span.class("font-mono text-12").children(one.id),
                  h.span.class("font-mono text-12").children(id),
                  h.input
                    .attr("type", "checkbox")
                    .attr("aria-label", `${id} available`)
                    .checked(available)
                    .on("change", M.ToggledAvailable({ model: id, available: !available })),
                ],
              }
            }),
          }),
        ),
      model.editing !== null &&
        h.form
          .class("provider-form flex flex-col gap-3 border-t border-line pt-4")
          .attr("aria-label", model.editing === "new" ? "Add a provider" : `Edit ${draft.name}`)
          .on("submit", M.Submitted(), { preventDefault: true })
          .children(
            field("name", "Name", "name", "refuseless", "Its models are named <name>/<model>."),
            FormRow(
              h,
              { label: "Speaks", key: "api" },
              Segmented(h, {
                label: "Speaks",
                items: [
                  {
                    label: "OpenAI chat",
                    on: draft.api === "openai-chat",
                    message: M.PickedApi({ api: "openai-chat" }),
                    key: "openai-chat",
                  },
                  {
                    label: "Anthropic Messages",
                    on: draft.api === "anthropic",
                    message: M.PickedApi({ api: "anthropic" }),
                    key: "anthropic",
                  },
                ],
              }),
            ),
            field("base", "Endpoint", "baseUrl", "https://api.example.com/v1"),
            field(
              "key",
              "API key",
              "key",
              "op://vault/item/credential or env:NAME",
              "A reference, never the key itself.",
            ),
            field(
              "models",
              "Models",
              "models",
              "deepseek-v4.1-flash, glm-5.3",
              "Their ids, separated by commas.",
            ),
            h.div.class("flex flex-wrap gap-2").children(
              Button(h, {
                kind: "primary",
                type: "submit",
                label: model.busy ? "Saving…" : model.editing === "new" ? "Add provider" : "Save",
              }),
              Button(h, { kind: "quiet", label: "Cancel" }).on("click", M.ClickedCancel()),
            ),
          ),
    )
  },
})
