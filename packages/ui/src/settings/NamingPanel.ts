import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { Button } from "../ui/Button.ts"
import { Picker } from "../ui/Picker.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Switch } from "../ui/Switch.ts"
import { listNamingModels, loadNaming, NamingSettings, saveNaming, testNaming } from "./client.ts"
import { ServerPanel } from "./ServerPanel.ts"
import { OpenRow, Setting, unread } from "./Setting.ts"

const EndpointField = Schema.Literals(["baseUrl", "model", "key"])
const Endpoint = Schema.Struct({ baseUrl: Schema.String, model: Schema.String, key: Schema.String })
type Endpoint = typeof Endpoint.Type

export const NamingPanelMessage = UiSchema.TaggedEnum({
  SucceededLoadNaming: { naming: NamingSettings },
  FailedLoadNaming: { reason: Schema.String, absent: Schema.Boolean },
  EditedEndpoint: { field: EndpointField, value: Schema.String },
  /** A field lost focus: saved when it changed, as today's lasso does. */
  LeftEndpoint: { field: EndpointField },
  PickedModel: { value: Schema.String },
  ClickedListModels: {},
  SucceededListModels: { models: Schema.Array(Schema.String) },
  FailedListModels: { reason: Schema.String },
  ToggledNaming: {},
  SucceededSaveNaming: { naming: NamingSettings },
  FailedSaveNaming: { reason: Schema.String, absent: Schema.Boolean },
  ClickedTestNaming: {},
  SucceededTestNaming: { title: Schema.String, ms: Schema.Number, source: Schema.String },
  FailedTestNaming: { reason: Schema.String, absent: Schema.Boolean },
  Noticed: { text: Schema.String },
})
export type NamingPanelMessage = typeof NamingPanelMessage.Type
const M = NamingPanelMessage

/** What the panel tells its section: a line for the notice at the foot. */
export const NamingPanelEvents = UiSchema.TaggedEnum({
  Noticed: { text: Schema.String },
})
export type NamingPanelEvents = typeof NamingPanelEvents.Type

export const LoadNaming = Command.make("settings/LoadNaming", {}, () =>
  Effect.promise(async () => {
    const answer = await loadNaming()
    return answer.ok
      ? M.SucceededLoadNaming({ naming: answer.value })
      : M.FailedLoadNaming({ reason: answer.reason, absent: answer.absent })
  }),
)

/** Sends the whole of the settings; saves run one after another, so the last one sent stays. */
export const SaveNaming = Command.make(
  "settings/SaveNaming",
  { args: { naming: NamingSettings }, mode: "queue" },
  ({ naming }) =>
    Effect.promise(async () => {
      const answer = await saveNaming(naming)
      return answer.ok
        ? M.SucceededSaveNaming({ naming: answer.value })
        : M.FailedSaveNaming({ reason: answer.reason, absent: answer.absent })
    }),
)

export const ListNamingModels = Command.make(
  "settings/ListNamingModels",
  { args: { baseUrl: Schema.String, key: Schema.String } },
  ({ baseUrl, key }) =>
    Effect.promise(async () => {
      const answer = await listNamingModels(baseUrl, key)
      return answer.ok
        ? M.SucceededListModels({ models: answer.value })
        : M.FailedListModels({ reason: answer.reason })
    }),
)

export const TestNaming = Command.make(
  "settings/TestNaming",
  { args: { prompt: Schema.String } },
  ({ prompt }) =>
    Effect.promise(async () => {
      const answer = await testNaming(prompt)
      return answer.ok
        ? M.SucceededTestNaming({
            title: answer.value.title,
            ms: answer.value.ms,
            source: answer.value.source ?? "",
          })
        : M.FailedTestNaming({ reason: answer.reason, absent: answer.absent })
    }),
)

/** The sample a Test names: a new agent's first prompt. */
export const namingSample =
  "The file viewer still follows a process-wide host. Make it per tab, like the terminal, and drop the global if nothing needs it."

const NamingPanelModel = Schema.Struct({
  /** Null until the server has answered. */
  naming: Schema.NullOr(NamingSettings),
  /** The endpoint as typed: each field saved when it loses focus. */
  endpoint: Endpoint,
  /** The endpoint's models, once listed: suggestions, since any id may be typed. */
  models: Schema.Array(Schema.String),
  listing: Schema.Boolean,
  /** Why the endpoint's models could not be listed. */
  modelsError: Schema.NullOr(Schema.String),
  /** The server has no naming settings yet. */
  absent: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  /** Saves sent and not yet answered. */
  saves: Schema.Number,
  /** The last Test: running, then its answer. */
  test: Schema.NullOr(
    Schema.Struct({
      running: Schema.Boolean,
      title: Schema.String,
      ms: Schema.Number,
      source: Schema.String,
    }),
  ),
})

const endpointOf = (naming: NamingSettings): Endpoint => ({
  baseUrl: naming.baseUrl,
  model: naming.model,
  key: naming.key,
})

const duration = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`)

/** The endpoint's state in a word, as today's lasso shows it. */
const stateOf = (naming: NamingSettings): string =>
  naming.baseUrl === "" ? "off" : naming.model === "" ? "choose a model" : "ready"

/** Who answered a Test, in words. */
const sourceWords = (source: string, naming: NamingSettings): string =>
  source === "model" ? naming.model : source === "" ? "" : source

/**
 * Settings › Agents › Naming, as today's lasso's Internal AI: the
 * OpenAI-compatible endpoint lasso asks first to name new agents (from their
 * prompt) and terminals (from their command and folder), then the local agent
 * CLIs (claude, codex, opencode, omp, pi), whichever answers first. Each field
 * is saved when it loses focus; the model list is a hint, since any id can be
 * typed in.
 */
export const NamingPanel = Html.component({
  name: "NamingPanel",
  props: Schema.Struct({ open: OpenRow }),
  model: NamingPanelModel,
  message: NamingPanelMessage,
  events: NamingPanelEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      naming: null,
      endpoint: { baseUrl: "", model: "", key: "" },
      models: [],
      listing: false,
      modelsError: null,
      absent: false,
      error: null,
      saves: 0,
      test: null,
    }).run(LoadNaming.make()),
  update: {
    SucceededLoadNaming: ($, { naming }) => {
      const loaded = $.evolve({ naming, endpoint: endpointOf(naming), absent: false, error: null })
      // The endpoint's models are listed as the panel opens, as today's lasso does.
      return naming.baseUrl === ""
        ? loaded
        : loaded
            .evolve({ listing: true })
            .run(ListNamingModels.make({ baseUrl: naming.baseUrl, key: naming.key }))
    },
    FailedLoadNaming: ($, { reason, absent }) =>
      $.evolve({ absent, error: absent ? null : reason }),
    EditedEndpoint: ($, { field, value }) =>
      $.evolve({ endpoint: (endpoint) => ({ ...endpoint, [field]: value }) }),
    LeftEndpoint: ($, { field }) => {
      const naming = $.model.naming
      if (naming === null) return $.model
      const value = $.model.endpoint[field].trim()
      if (value === naming[field]) return $.model
      const next = { ...naming, [field]: value }
      const saved = $.evolve({ naming: next, test: null, error: null, saves: (n) => n + 1 }).run(
        SaveNaming.make({ naming: next }),
      )
      // A new endpoint or key lists its models again.
      return field !== "model" && next.baseUrl !== ""
        ? saved
            .evolve({ listing: true, modelsError: null })
            .run(ListNamingModels.make({ baseUrl: next.baseUrl, key: next.key }))
        : saved
    },
    // The model picker: every model the endpoint lists, or an id typed in. Saved at once.
    PickedModel: ($, { value }) => {
      const naming = $.model.naming
      const model = value.trim()
      if (naming === null) return $.model
      const picked = $.evolve({ endpoint: (endpoint) => ({ ...endpoint, model }) })
      if (model === naming.model) return picked
      const next = { ...naming, model }
      return picked
        .evolve({ naming: next, test: null, error: null, saves: (n) => n + 1 })
        .run(SaveNaming.make({ naming: next }))
    },
    ClickedListModels: ($) => {
      const naming = $.model.naming
      if (naming === null || naming.baseUrl === "" || $.model.listing) return $.model
      return $.evolve({ listing: true, modelsError: null }).run(
        ListNamingModels.make({ baseUrl: naming.baseUrl, key: naming.key }),
      )
    },
    SucceededListModels: ($, { models }) => $.evolve({ models, listing: false, modelsError: null }),
    FailedListModels: ($, { reason }) => $.evolve({ listing: false, modelsError: reason }),
    Noticed: ($, { text }) => $.emit(NamingPanelEvents.Noticed({ text })),
    ToggledNaming: ($) => {
      const naming = $.model.naming
      if (naming === null) return $.model
      // One switch, as today's lasso has: agents and terminals together.
      const on = !(naming.agents || naming.terminals)
      const next = { ...naming, agents: on, terminals: on }
      return $.evolve({ naming: next, error: null, saves: (n) => n + 1 }).run(
        SaveNaming.make({ naming: next }),
      )
    },
    // While later saves are on their way, the screen keeps what the person made.
    SucceededSaveNaming: ($, { naming }) =>
      $.model.saves > 1
        ? $.evolve({ saves: (n) => n - 1 })
        : $.evolve({ naming, endpoint: endpointOf(naming), saves: 0, error: null }).emit(
            NamingPanelEvents.Noticed({ text: "Saved naming." }),
          ),
    FailedSaveNaming: ($, { reason, absent }) =>
      $.evolve({
        saves: (n) => Math.max(0, n - 1),
        absent: $.model.absent || absent,
        error: absent ? null : reason,
      }),
    ClickedTestNaming: ($) => {
      if ($.model.naming === null || $.model.test?.running === true) return $.model
      return $.evolve({ test: { running: true, title: "", ms: 0, source: "" }, error: null }).run(
        TestNaming.make({ prompt: namingSample }),
      )
    },
    SucceededTestNaming: ($, { title, ms, source }) =>
      $.evolve({ test: { running: false, title, ms, source } }),
    FailedTestNaming: ($, { reason, absent }) =>
      $.evolve({ test: null, absent: $.model.absent || absent, error: absent ? null : reason }),
  },
  view: (h, model) => {
    const naming = model.naming
    const on = model.naming !== null && (model.naming.agents || model.naming.terminals)
    const panel = {
      section: "agents" as const,
      row: "naming",
      open: h.props.open,
      summary: model.absent
        ? "Not available"
        : model.naming === null
          ? unread(model.error)
          : !on
            ? "Off"
            : model.naming.baseUrl === ""
              ? "On, by this machine's agent CLIs"
              : `On, by ${model.naming.model || "an endpoint with no model chosen"}`,
      warn: on && model.naming?.baseUrl !== "" && model.naming?.model === "",
      title: "Naming",
      hook: "naming",
      description:
        "Names each new agent from its prompt and each terminal from its command, so the sidebar shows a title instead of the prompt's clipped first line.",
    }
    const error =
      model.error !== null &&
      h.p.class("hint text-12 text-bad").attr("role", "alert").children(model.error)
    if (model.absent) {
      return Setting(
        h,
        panel,
        h.p
          .class("empty text-13 text-muted")
          .attr("role", "status")
          .children("Not available yet: this lasso names agents and terminals its own way."),
      )
    }
    if (naming === null) {
      return Setting(
        h,
        panel,
        error,
        model.error === null &&
          h.p.class("empty text-13 text-muted").children("Reading the naming settings…"),
      )
    }
    const test = model.test
    const endpoint = model.endpoint
    const field = (which: "baseUrl" | "key", placeholder: string) =>
      h.input
        .id(h.id(`naming-${which}`))
        .class(fieldClass("naming-field font-mono"))
        .attr("type", "text")
        .attr("spellcheck", "false")
        .attr("autocomplete", "off")
        .attr("placeholder", placeholder)
        .value(endpoint[which])
        .on("input", ({ value }) => M.EditedEndpoint({ field: which, value }))
        .on("blur", M.LeftEndpoint({ field: which }))
    const hint = (text: string) => h.p.class("hint text-12 text-muted").children(text)
    return Setting(
      h,
      panel,
      error,
      Form(
        h,
        FormRow(
          h,
          { label: "Auto-title" },
          Switch(h, {
            on: naming.agents || naming.terminals,
            label: "Auto-title new agents and terminals",
            message: M.ToggledNaming(),
          }),
          hint(
            "Asks the endpoint below first when one is set, then the first local CLI that answers (claude, codex, opencode, omp, pi).",
          ),
        ),
        FormRow(
          h,
          { label: "Endpoint", for: h.id("naming-baseUrl") },
          field("baseUrl", "http://127.0.0.1:8080/v1"),
          hint(
            "The OpenAI-compatible API root, e.g. http://127.0.0.1:8080/v1. Empty turns internal AI off.",
          ),
        ),
        FormRow(
          h,
          { label: "API key", for: h.id("naming-key") },
          field("key", "INTERNAL_AI_KEY"),
          hint(
            "Where the key comes from, never the key itself: the name of a variable in lasso's environment, or a 1Password reference (op://vault/item/field). Empty sends no Authorization header.",
          ),
        ),
        FormRow(
          h,
          { label: "Model", for: h.id("naming-model") },
          // A picker, not a datalist: a browser filters a datalist by the field's own
          // text, so with a model set it offered only the ids that contain it.
          Picker(h, {
            key: "naming-model",
            props: {
              label: "Model",
              id: h.id("naming-model"),
              value: endpoint.model,
              placeholder: "Choose or type a model id",
              items: model.models.map((id) => ({ value: id, label: id })),
              custom: true,
              disabled: false,
            },
            onEmit: { Chose: ({ value }) => M.PickedModel({ value }) },
          }),
          hint("Chosen from the endpoint's models, or typed in when it hides one."),
          model.modelsError !== null &&
            h.p.class("hint text-12 text-bad").attr("role", "alert").children(model.modelsError),
        ),
        FormRow(
          h,
          { label: "", hook: "naming-test" },
          h.div.class("flex flex-wrap items-center gap-2").children(
            Button(h, {
              label: model.listing
                ? "Listing…"
                : model.models.length > 0
                  ? `${model.models.length} model${model.models.length === 1 ? "" : "s"}`
                  : "Fetch models",
              hook: "naming-fetch",
            })
              .attr("title", "Fetch the endpoint's models again")
              .disabled(model.listing || naming.baseUrl === "")
              .on("click", M.ClickedListModels()),
            Button(h, { label: test?.running ? "Testing…" : "Test", hook: "naming-run-test" })
              .attr("title", "Name a sample prompt as a new agent would be named")
              .disabled(test?.running === true)
              .on("click", M.ClickedTestNaming()),
            h.span.class("naming-state text-12 text-muted").children(stateOf(naming)),
            model.saves > 0 && h.span.class("text-12 text-muted").children("Saving…"),
          ),
          h.p
            .class("naming-result flex min-w-0 flex-wrap items-baseline gap-x-2")
            .attr("role", "status")
            .children(
              test === null || test.running
                ? false
                : [
                    h.span.class("naming-title text-13 text-strong").children(`"${test.title}"`),
                    h.span
                      .class("naming-took font-mono text-12 text-muted")
                      .children(
                        [sourceWords(test.source, naming), duration(test.ms)]
                          .filter((one) => one !== "")
                          .join(" · "),
                      ),
                  ],
            ),
        ),
        naming.baseUrl === "" &&
          ServerPanel(h, {
            props: { parts: ["naming"] },
            onEmit: { Noticed: ({ text }) => M.Noticed({ text }), Changed: () => undefined },
          }),
        hint(
          "Used to name new agents and terminal tabs: this endpoint is asked first, then the local CLIs (claude, codex, opencode, omp, pi). Only the prompt excerpt the titler already summarises is sent. The key is read from this machine's environment or with op read; lasso never stores it.",
        ),
      ),
    )
  },
})
