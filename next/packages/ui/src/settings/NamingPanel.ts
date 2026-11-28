import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Panel } from "../ui/Panel.ts"
import { Switch } from "../ui/Switch.ts"
import { loadNaming, NamingSettings, saveNaming, testNaming } from "./client.ts"

const NamingWhat = Schema.Literals(["agents", "terminals"])

export const NamingPanelMessage = UiSchema.TaggedEnum({
  SucceededLoadNaming: { naming: NamingSettings },
  FailedLoadNaming: { reason: Schema.String, absent: Schema.Boolean },
  PickedNamingModel: { model: Schema.String },
  PickedNamingFallback: { fallback: Schema.String },
  ToggledNaming: { what: NamingWhat },
  SucceededSaveNaming: { naming: NamingSettings },
  FailedSaveNaming: { reason: Schema.String, absent: Schema.Boolean },
  ClickedTestNaming: {},
  SucceededTestNaming: { title: Schema.String, ms: Schema.Number },
  FailedTestNaming: { reason: Schema.String, absent: Schema.Boolean },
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

export const TestNaming = Command.make(
  "settings/TestNaming",
  { args: { prompt: Schema.String } },
  ({ prompt }) =>
    Effect.promise(async () => {
      const answer = await testNaming(prompt)
      return answer.ok
        ? M.SucceededTestNaming(answer.value)
        : M.FailedTestNaming({ reason: answer.reason, absent: answer.absent })
    }),
)

/** The sample a Test names: a new agent's first prompt. */
export const namingSample =
  "The file viewer still follows a process-wide host. Make it per tab, like the terminal, and drop the global if nothing needs it."

const NamingPanelProps = Schema.Struct({
  /** The model ids the Models section knows, as `<provider>/<model>`. */
  known: Schema.Array(Schema.String),
})

const NamingPanelModel = Schema.Struct({
  /** Null until the server has answered. */
  naming: Schema.NullOr(NamingSettings),
  /** The server has no naming settings yet. */
  absent: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  /** Saves sent and not yet answered. */
  saves: Schema.Number,
  /** The last Test: who was asked, and its answer once it came. */
  test: Schema.NullOr(
    Schema.Struct({
      by: Schema.String,
      running: Schema.Boolean,
      title: Schema.String,
      ms: Schema.Number,
    }),
  ),
})

/** Who a Test asks first, in words: the model, the first CLI, or nobody. */
const askedBy = (naming: NamingSettings) =>
  naming.model !== "" ? naming.model : naming.fallback === "clis" ? "claude -p" : ""

const duration = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`)

/**
 * Settings › Models › Naming: the model lasso asks for its own small errands
 * (a new agent's title from its prompt, a terminal's from its command and
 * folder), what serves when it cannot, which of the two are named, and a Test
 * that names a sample prompt. Every change is saved as it is made.
 */
export const NamingPanel = Html.component({
  name: "NamingPanel",
  props: NamingPanelProps,
  model: NamingPanelModel,
  message: NamingPanelMessage,
  events: NamingPanelEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({ naming: null, absent: false, error: null, saves: 0, test: null }).run(
      LoadNaming.make(),
    ),
  update: {
    SucceededLoadNaming: ($, { naming }) => $.evolve({ naming, absent: false, error: null }),
    FailedLoadNaming: ($, { reason, absent }) =>
      $.evolve({ absent, error: absent ? null : reason }),
    PickedNamingModel: ($, { model }) => {
      const naming = $.model.naming
      if (naming === null || naming.model === model) return $.model
      const next = { ...naming, model }
      return $.evolve({ naming: next, test: null, error: null, saves: (n) => n + 1 }).run(
        SaveNaming.make({ naming: next }),
      )
    },
    PickedNamingFallback: ($, { fallback }) => {
      const naming = $.model.naming
      if (naming === null || naming.fallback === fallback) return $.model
      const next = { ...naming, fallback }
      return $.evolve({ naming: next, test: null, error: null, saves: (n) => n + 1 }).run(
        SaveNaming.make({ naming: next }),
      )
    },
    ToggledNaming: ($, { what }) => {
      const naming = $.model.naming
      if (naming === null) return $.model
      const next = { ...naming, [what]: !naming[what] }
      return $.evolve({ naming: next, error: null, saves: (n) => n + 1 }).run(
        SaveNaming.make({ naming: next }),
      )
    },
    // While later saves are on their way, the screen keeps what the person made.
    SucceededSaveNaming: ($, { naming }) =>
      $.model.saves > 1
        ? $.evolve({ saves: (n) => n - 1 })
        : $.evolve({ naming, saves: 0, error: null }).emit(
            NamingPanelEvents.Noticed({ text: "Saved naming." }),
          ),
    FailedSaveNaming: ($, { reason, absent }) =>
      $.evolve({
        saves: (n) => Math.max(0, n - 1),
        absent: $.model.absent || absent,
        error: absent ? null : reason,
      }),
    ClickedTestNaming: ($) => {
      const naming = $.model.naming
      if (naming === null || $.model.test?.running === true) return $.model
      const by = askedBy(naming)
      return by === ""
        ? $.evolve({ test: { by, running: false, title: "", ms: 0 } })
        : $.evolve({ test: { by, running: true, title: "", ms: 0 }, error: null }).run(
            TestNaming.make({ prompt: namingSample }),
          )
    },
    SucceededTestNaming: ($, { title, ms }) =>
      $.evolve({
        test: (test) => ({ by: test?.by ?? "", running: false, title, ms }),
      }),
    FailedTestNaming: ($, { reason, absent }) =>
      $.evolve({ test: null, absent: $.model.absent || absent, error: absent ? null : reason }),
  },
  view: (h, model) => {
    const naming = model.naming
    const known = h.props.known
    const panel = {
      title: "Naming",
      description: "Lasso's own errands: the titles of new agents and terminals.",
    }
    const error =
      model.error !== null &&
      h.p.class("hint text-12 text-bad").attr("role", "alert").children(model.error)
    if (model.absent) {
      return Panel(
        h,
        panel,
        h.p
          .class("empty text-13 text-muted")
          .attr("role", "status")
          .children("Not available yet: this lasso names agents and terminals its own way."),
      )
    }
    if (naming === null) {
      return Panel(
        h,
        panel,
        error,
        model.error === null &&
          h.p.class("empty text-13 text-muted").children("Reading the naming settings…"),
      )
    }
    const test = model.test
    // A model the settings name stays offered even when no provider lists it.
    const choices =
      naming.model === "" || known.includes(naming.model) ? known : [naming.model, ...known]
    const fallbacks: ReadonlyArray<readonly [string, string]> = [
      ["clis", "claude -p, then codex, opencode, omp, pi"],
      ["none", "Nothing: leave the default name"],
      ...(naming.fallback === "clis" || naming.fallback === "none"
        ? []
        : [[naming.fallback, naming.fallback] as const]),
    ]
    return Panel(
      h,
      panel,
      error,
      Form(
        h,
        FormRow(
          h,
          { label: "Ask first", for: h.id("naming-model") },
          h.select
            .id(h.id("naming-model"))
            .class(fieldClass("naming-field max-w-field"))
            .value(naming.model)
            .on("change", ({ value }) => M.PickedNamingModel({ model: value }))
            .children(
              h.option.attr("value", "").children("No model: the CLIs only"),
              choices.map((id) => h.option.key(id).attr("value", id).children(id)),
            ),
        ),
        FormRow(
          h,
          { label: "Then", for: h.id("naming-fallback") },
          h.select
            .id(h.id("naming-fallback"))
            .class(fieldClass("naming-field max-w-field"))
            .value(naming.fallback)
            .on("change", ({ value }) => M.PickedNamingFallback({ fallback: value }))
            .children(
              fallbacks.map(([value, label]) =>
                h.option.key(value).attr("value", value).children(label),
              ),
            ),
        ),
        FormRow(
          h,
          { label: "Name" },
          h.div.class("naming-what flex flex-col gap-2 py-1").children(
            Switch(h, {
              on: naming.agents,
              label: "New agents, from their prompt",
              message: M.ToggledNaming({ what: "agents" }),
            }),
            Switch(h, {
              on: naming.terminals,
              label: "Terminals, from their command and folder",
              message: M.ToggledNaming({ what: "terminals" }),
            }),
          ),
        ),
        FormRow(
          h,
          { label: "Test", hook: "naming-test" },
          Button(h, { label: test?.running ? "Naming…" : "Name a sample" })
            .disabled(test?.running === true)
            .on("click", M.ClickedTestNaming()),
          h.span
            .class("naming-result flex min-w-0 flex-wrap items-baseline gap-x-2")
            .attr("role", "status")
            .children(
              test === null
                ? h.span
                    .class("text-12 text-muted")
                    .attr("title", namingSample)
                    .children("Names a sample prompt and shows how long it took.")
                : test.running
                  ? h.span.class("text-12 text-muted").children(`Asking ${test.by}…`)
                  : test.by === ""
                    ? h.span
                        .class("text-12 text-muted")
                        .children("Nothing to ask: agents keep their default names.")
                    : [
                        h.span
                          .class("naming-title text-13 text-strong")
                          .children(`"${test.title}"`),
                        h.span
                          .class("naming-took font-mono text-12 text-muted")
                          .children(`${test.by} · ${duration(test.ms)}`),
                      ],
            ),
        ),
      ),
    )
  },
})
