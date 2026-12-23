import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow, Hint } from "../ui/FormRow.ts"
import { Loading } from "../ui/Loading.ts"
import { send } from "./client.ts"
import { SettingsSectionEvents } from "./events.ts"
import { Empty, ErrorLine } from "./parts.ts"
import { count, OpenRow, Setting, unread } from "./Setting.ts"

const Provider = Schema.Literals(["typesafe", "cloudflare", "google", "systemone"])
const Model = Schema.Struct({
  name: Schema.String,
  provider: Provider,
  model: Schema.String,
  key: Schema.String,
  account: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  timeout_ms: Schema.optionalKey(Schema.Number),
})
const Models = Schema.Struct({
  models: Schema.Array(Model),
  default: Schema.NullOr(Schema.String),
})
type Models = typeof Models.Type
const Tested = Schema.Struct({ name: Schema.String, ok: Schema.Boolean, text: Schema.String })
const Field = Schema.Literals(["name", "provider", "model", "key", "account", "url"])
const Draft = Schema.Struct({
  name: Schema.String,
  provider: Provider,
  model: Schema.String,
  key: Schema.String,
  account: Schema.String,
  url: Schema.String,
})

/** Each provider as it is offered: its name, a model of its to start from, and the key it takes. */
const offered = {
  typesafe: { label: "Typesafe (Jev)", name: "jev", model: "jev-latest", key: "TYPESAFE_API_KEY" },
  cloudflare: {
    label: "Cloudflare (Clef)",
    name: "clef",
    model: "clef-2",
    key: "CLOUDFLARE_API_TOKEN",
  },
  google: {
    label: "Google (Gemini Decision)",
    name: "gemini",
    model: "gemini-decision-2",
    key: "GEMINI_API_KEY",
  },
  systemone: {
    label: "Another System One server",
    name: "own",
    model: "",
    key: "DECISION_API_KEY",
  },
} as const
const draftOf = (provider: typeof Provider.Type): typeof Draft.Type => ({
  provider,
  name: offered[provider].name,
  model: offered[provider].model,
  key: `secret:${offered[provider].key}`,
  account: "",
  url: "",
})

export const DecisionModelsMessage = UiSchema.TaggedEnum({
  Loaded: { models: Models },
  Saved: { models: Models },
  Failed: { reason: Schema.String },
  ToggledForm: {},
  Edited: { field: Field, value: Schema.String },
  Added: {},
  Removed: { name: Schema.String },
  MadeDefault: { name: Schema.String },
  ClickedTest: { name: Schema.String },
  TestedModel: { tested: Tested },
})
const M = DecisionModelsMessage
const path = "/api/decision-models"
const models = send(Schema.decodeUnknownSync(Models))
const test = send(
  Schema.decodeUnknownSync(Schema.Struct({ model: Schema.String, ms: Schema.Number })),
)

export const LoadDecisionModels = Command.make("settings/LoadDecisionModels", {}, () =>
  Effect.promise(async () => {
    const got = await models("GET", path)
    return got.ok ? M.Loaded({ models: got.value }) : M.Failed({ reason: got.reason })
  }),
)
export const SaveDecisionModels = Command.make(
  "settings/SaveDecisionModels",
  { args: { models: Models }, mode: "queue" },
  (given) =>
    Effect.promise(async () => {
      const got = await models("PUT", path, given.models)
      return got.ok ? M.Saved({ models: got.value }) : M.Failed({ reason: got.reason })
    }),
)
export const TestDecisionModel = Command.make(
  "settings/TestDecisionModel",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const got = await test("POST", `${path}/${encodeURIComponent(name)}/test`, {})
      return M.TestedModel({
        tested: got.ok
          ? { name, ok: true, text: `${got.value.model} answered in ${got.value.ms} ms` }
          : { name, ok: false, text: got.reason },
      })
    }),
)

/**
 * Settings › Models › Decision models: what sorts pushes, and answers jobs and
 * agents that ask. A key is named, never typed here: one of Settings ›
 * Connections › Secrets, or a 1Password reference.
 */
export const DecisionModelsPanel = Html.component({
  name: "DecisionModelsPanel",
  props: Schema.Struct({ open: OpenRow }),
  model: Schema.Struct({
    models: Schema.NullOr(Models),
    error: Schema.NullOr(Schema.String),
    adding: Schema.Boolean,
    saving: Schema.Boolean,
    draft: Draft,
    testing: Schema.NullOr(Schema.String),
    tested: Schema.NullOr(Tested),
  }),
  message: DecisionModelsMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      models: null,
      error: null,
      adding: false,
      saving: false,
      draft: draftOf("typesafe"),
      testing: null,
      tested: null,
    }).run(LoadDecisionModels.make()),
  update: {
    Loaded: ($, given) => $.evolve({ models: given.models, error: null }),
    Saved: ($, given) =>
      $.evolve({ models: given.models, saving: false, adding: false, error: null }).emit(
        SettingsSectionEvents.Noticed({ text: "Saved the decision models." }),
      ),
    Failed: ($, { reason }) => $.evolve({ error: reason, saving: false }),
    ToggledForm: ($) => $.evolve({ adding: !$.model.adding, error: null }),
    Edited: ($, { field, value }) =>
      $.evolve({
        draft: (draft) =>
          field === "provider"
            ? draftOf(value as typeof Provider.Type)
            : { ...draft, [field]: value.trim() },
      }),
    Added: ($) => {
      const { models: had, draft, saving } = $.model
      if (had === null || saving) return $.model
      const { account, url, ...rest } = draft
      const made = {
        ...rest,
        ...(draft.provider === "cloudflare" ? { account } : {}),
        ...(draft.provider === "systemone" ? { url } : {}),
      }
      return $.evolve({ saving: true, error: null }).run(
        SaveDecisionModels.make({
          models: {
            models: [...had.models.filter((one) => one.name !== made.name), made],
            default: had.default ?? made.name,
          },
        }),
      )
    },
    Removed: ($, { name }) => {
      const had = $.model.models
      if (had === null) return $.model
      return $.evolve({ error: null }).run(
        SaveDecisionModels.make({
          models: {
            models: had.models.filter((one) => one.name !== name),
            default: had.default === name ? null : had.default,
          },
        }),
      )
    },
    MadeDefault: ($, { name }) =>
      $.model.models === null
        ? $.model
        : $.run(SaveDecisionModels.make({ models: { ...$.model.models, default: name } })),
    ClickedTest: ($, { name }) =>
      $.evolve({ testing: name, tested: null }).run(TestDecisionModel.make({ name })),
    TestedModel: ($, { tested }) => $.evolve({ testing: null, tested }),
  },
  view: (h, model) => {
    const had = model.models
    const { draft } = model
    const field = (
      name: "name" | "model" | "key" | "account" | "url",
      label: string,
      hint?: string,
    ) =>
      FormRow(
        h,
        { label, for: h.id(`decision-${name}`) },
        h.input
          .id(h.id(`decision-${name}`))
          .class(fieldClass("max-w-field font-mono"))
          .attr("type", "text")
          .attr("autocomplete", "off")
          .attr("spellcheck", "false")
          .value(draft[name])
          .on("input", ({ value }) => M.Edited({ field: name, value })),
        hint !== undefined && Hint(h, hint),
      )
    return Setting(
      h,
      {
        section: "models",
        row: "decisions",
        open: h.props.open,
        hook: "decision-models",
        title: "Decision models",
        summary:
          had === null
            ? unread(model.error)
            : had.models.length === 0
              ? "None"
              : `${count(had.models.length, "model")}, ${had.default} by default`,
        description:
          "Quick, cheap models that answer typed questions with probabilities. They sort what is pushed in, and jobs and agents can ask them.",
      },
      model.error !== null && ErrorLine(h, model.error),
      had === null
        ? model.error === null && Loading(h, "Loading the decision models…")
        : had.models.length === 0
          ? !model.adding && Empty(h, "None yet: pushes are sent by their conditions alone.")
          : h.ul.class("flex flex-col").children(
              ...had.models.map((one) =>
                h.li
                  .key(one.name)
                  .class(
                    "flex min-w-0 flex-wrap items-center gap-3 border-b border-line py-2 last:border-b-0",
                  )
                  .children(
                    h.span.class("flex min-w-0 flex-1 flex-col").children(
                      h.span
                        .class("truncate-1 text-13 text-strong")
                        .children(one.name === had.default ? `${one.name} · default` : one.name),
                      h.span
                        .class(
                          "truncate-1 text-12",
                          model.tested?.name === one.name && !model.tested.ok
                            ? "text-bad"
                            : "text-muted",
                        )
                        .attr("role", model.tested?.name === one.name ? "status" : undefined)
                        .children(
                          model.tested?.name === one.name
                            ? model.tested.text
                            : `${offered[one.provider].label} · ${one.model}`,
                        ),
                    ),
                    Button(h, {
                      kind: "link",
                      label: "Test",
                      pending: model.testing === one.name,
                    }).on("click", M.ClickedTest({ name: one.name })),
                    one.name !== had.default &&
                      Button(h, { kind: "link", label: "Make default" }).on(
                        "click",
                        M.MadeDefault({ name: one.name }),
                      ),
                    Button(h, { kind: "link", label: "Remove" })
                      .attr("aria-label", `Remove ${one.name}`)
                      .on("click", M.Removed({ name: one.name })),
                  ),
              ),
            ),
      model.adding
        ? h.form
            .class("flex flex-col gap-3 border-t border-line pt-3")
            .attr("aria-label", "Add a decision model")
            .on("submit", M.Added(), { preventDefault: true })
            .children(
              Form(
                h,
                FormRow(
                  h,
                  { label: "Provider", for: h.id("decision-provider") },
                  h.select
                    .id(h.id("decision-provider"))
                    .class(fieldClass("max-w-field"))
                    .value(draft.provider)
                    .on("change", ({ value }) => M.Edited({ field: "provider", value }))
                    .children(
                      ...Provider.literals.map((one) =>
                        h.option.key(one).attr("value", one).children(offered[one].label),
                      ),
                    ),
                ),
                field("name", "Name", "What routes and jobs call it."),
                field("model", "Model"),
                draft.provider === "cloudflare" && field("account", "Account id"),
                draft.provider === "systemone" && field("url", "Address"),
                field(
                  "key",
                  "Key",
                  "Where it is, not the key: secret:NAME from Connections › Secrets, or op://vault/item/field.",
                ),
              ),
              h.div
                .class("flex items-center gap-2")
                .children(
                  Button(h, { kind: "primary", label: "Add", pending: model.saving }).attr(
                    "type",
                    "submit",
                  ),
                  Button(h, { kind: "quiet", label: "Cancel" })
                    .attr("type", "button")
                    .on("click", M.ToggledForm()),
                ),
            )
        : had !== null &&
            h.div.children(
              Button(h, { label: "Add a decision model", hook: "decision-add" }).on(
                "click",
                M.ToggledForm(),
              ),
            ),
    )
  },
})
