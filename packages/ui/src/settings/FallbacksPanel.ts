import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { FormRow, Hint } from "../ui/FormRow.ts"
import { Table, Trunc } from "../ui/Table.ts"
import { Confirm, Empty, ErrorLine } from "./parts.ts"
import { count, OpenRow, Setting } from "./Setting.ts"

export const Trigger = Schema.Literals([
  "rateLimit",
  "usageLimit",
  "overloaded",
  "stalled",
  "authRefused",
  "refusal",
])
export type Trigger = typeof Trigger.Type

export const FallbackPolicy = Schema.Struct({
  triggers: Schema.Struct({
    rateLimit: Schema.Boolean,
    usageLimit: Schema.Boolean,
    overloaded: Schema.Boolean,
    stalled: Schema.Boolean,
    authRefused: Schema.Boolean,
    refusal: Schema.Boolean,
  }),
  retries: Schema.Number,
  afterwards: Schema.Literals(["return", "stay"]),
  restMinutes: Schema.Number,
})
export type FallbackPolicy = typeof FallbackPolicy.Type

export const FallbackEvent = Schema.Struct({
  at: Schema.Number,
  requested: Schema.String,
  failed: Schema.String,
  reason: Schema.String,
  answered: Schema.NullOr(Schema.String),
})

/** `GET /api/fallbacks`: the chains, the policy, the models resting now and the recent walks. */
export const Fallbacks = Schema.Struct({
  policy: FallbackPolicy,
  chains: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  rests: Schema.Record(
    Schema.String,
    Schema.Struct({ until: Schema.Number, reason: Schema.String }),
  ),
  recent: Schema.Array(FallbackEvent),
})
export type Fallbacks = typeof Fallbacks.Type

const decode = Schema.decodeUnknownSync(Fallbacks)

export const triggerWords: Readonly<Record<Trigger, string>> = {
  rateLimit: "Rate limited",
  usageLimit: "Usage limit or quota spent",
  overloaded: "Overloaded, or a server error",
  stalled: "No answer, or a stream that stalls",
  authRefused: "Sign-in or key refused",
  refusal: "A safety filter's refusal",
}

const reasonWords: Readonly<Record<string, string>> = {
  rateLimit: "rate limited",
  usageLimit: "its usage limit",
  overloaded: "overloaded",
  stalled: "no answer",
  authRefused: "sign-in refused",
  refusal: "a refusal",
}

export const FallbacksPanelEvents = UiSchema.TaggedEnum({
  Noticed: { text: Schema.String },
  Saved: { fallbacks: Fallbacks },
})

export const FallbacksPanelMessage = UiSchema.TaggedEnum({
  ToggledTrigger: { trigger: Trigger },
  EditedRetries: { value: Schema.String },
  PickedAfterwards: { value: Schema.String },
  EditedRest: { value: Schema.String },
  ClickedAdd: {},
  PickedFrom: { value: Schema.String },
  ClickedEdit: { model: Schema.String },
  ClickedCancel: {},
  ClickedUp: { index: Schema.Number },
  ClickedDown: { index: Schema.Number },
  ClickedRemoveStep: { index: Schema.Number },
  PickedStep: { value: Schema.String },
  Submitted: {},
  ClickedRemove: { model: Schema.String },
  ClickedKeep: {},
  ClickedConfirmRemove: { model: Schema.String },
  SucceededSave: { fallbacks: Fallbacks, text: Schema.String },
  Failed: { reason: Schema.String },
})
const M = FallbacksPanelMessage

export const SaveFallbacks = Command.make(
  "settings/SaveFallbacks",
  {
    args: {
      chains: Schema.Record(Schema.String, Schema.Array(Schema.String)),
      policy: FallbackPolicy,
      text: Schema.String,
    },
    mode: "queue",
  },
  ({ chains, policy, text }) =>
    Effect.promise(async () => {
      const answer = await request("PUT", "/api/fallbacks", { chains, policy })
      if (!answer.ok) return M.Failed({ reason: answer.reason })
      const read = await request("GET", "/api/fallbacks")
      try {
        return M.SucceededSave({ fallbacks: decode(read.ok ? read.body : answer.body), text })
      } catch {
        return M.Failed({ reason: "throne's answer made no sense" })
      }
    }),
)

const ago = (now: number, at: number): string => {
  const minutes = Math.max(0, Math.round((now - at) / 60_000))
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`
}

/**
 * Settings › Models › Fallbacks: one chain per model, which goes wherever that
 * model is used (a profile, a subagent, naming), and the policy every chain
 * follows: which failures walk it, how often the same model is tried first,
 * how long a failed model rests, and whether a session returns to it.
 */
export const FallbacksPanel = Html.component({
  name: "FallbacksPanel",
  props: Schema.Struct({
    open: OpenRow,
    fallbacks: Fallbacks,
    /** The pool's model ids, the subscription's among them. */
    models: Schema.Array(Schema.String),
    now: Schema.Number,
  }),
  model: Schema.Struct({
    /** The chain being edited: "new", or its model; null when closed. */
    editing: Schema.NullOr(Schema.String),
    from: Schema.String,
    steps: Schema.Array(Schema.String),
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    confirming: Schema.NullOr(Schema.String),
  }),
  message: FallbacksPanelMessage,
  events: FallbacksPanelEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({ editing: null, from: "", steps: [], busy: false, error: null, confirming: null }),
  update: {
    ToggledTrigger: ($, { trigger }) => {
      const { policy, chains } = $.props.fallbacks
      const next = {
        ...policy,
        triggers: { ...policy.triggers, [trigger]: !policy.triggers[trigger] },
      }
      return $.run(SaveFallbacks.make({ chains, policy: next, text: "Saved the fallback policy" }))
    },
    EditedRetries: ($, { value }) => {
      const retries = Number(value)
      if (!Number.isInteger(retries) || retries < 0 || retries > 5) return $.model
      const { policy, chains } = $.props.fallbacks
      return $.run(
        SaveFallbacks.make({
          chains,
          policy: { ...policy, retries },
          text: "Saved the fallback policy",
        }),
      )
    },
    PickedAfterwards: ($, { value }) => {
      const { policy, chains } = $.props.fallbacks
      return $.run(
        SaveFallbacks.make({
          chains,
          policy: { ...policy, afterwards: value === "stay" ? "stay" : "return" },
          text: "Saved the fallback policy",
        }),
      )
    },
    EditedRest: ($, { value }) => {
      const restMinutes = Number(value)
      if (!(restMinutes > 0 && restMinutes <= 1440)) return $.model
      const { policy, chains } = $.props.fallbacks
      return $.run(
        SaveFallbacks.make({
          chains,
          policy: { ...policy, restMinutes },
          text: "Saved the fallback policy",
        }),
      )
    },
    ClickedAdd: ($) => {
      const free = $.props.models.filter((one) => $.props.fallbacks.chains[one] === undefined)
      return $.evolve({ editing: "new", from: free[0] ?? "", steps: [], error: null })
    },
    PickedFrom: ($, { value }) => $.evolve({ from: value }),
    ClickedEdit: ($, { model }) =>
      $.evolve({
        editing: model,
        from: model,
        steps: [...($.props.fallbacks.chains[model] ?? [])],
        error: null,
      }),
    ClickedCancel: ($) => $.evolve({ editing: null }),
    ClickedUp: ($, { index }) =>
      index <= 0
        ? $.model
        : $.evolve({
            steps: (steps) => {
              const next = [...steps]
              ;[next[index - 1], next[index]] = [next[index]!, next[index - 1]!]
              return next
            },
          }),
    ClickedDown: ($, { index }) =>
      $.evolve({
        steps: (steps) => {
          if (index >= steps.length - 1) return steps
          const next = [...steps]
          ;[next[index], next[index + 1]] = [next[index + 1]!, next[index]!]
          return next
        },
      }),
    ClickedRemoveStep: ($, { index }) =>
      $.evolve({ steps: (steps) => steps.filter((_, at) => at !== index) }),
    PickedStep: ($, { value }) =>
      value === "" || value === $.model.from || $.model.steps.includes(value)
        ? $.model
        : $.evolve({ steps: (steps) => [...steps, value] }),
    Submitted: ($) => {
      const { editing, from, steps, busy } = $.model
      if (busy || editing === null) return $.model
      if (from === "") return $.evolve({ error: "Pick the model these are fallbacks for." })
      if (steps.length === 0) return $.evolve({ error: "Add at least one fallback." })
      const { policy, chains } = $.props.fallbacks
      const next = { ...chains }
      if (editing !== "new" && editing !== from) delete next[editing]
      next[from] = steps
      return $.evolve({ busy: true, error: null }).run(
        SaveFallbacks.make({ chains: next, policy, text: `Saved ${from}'s fallbacks` }),
      )
    },
    ClickedRemove: ($, { model }) => $.evolve({ confirming: model }),
    ClickedKeep: ($) => $.evolve({ confirming: null }),
    ClickedConfirmRemove: ($, { model }) => {
      const { policy, chains } = $.props.fallbacks
      const next = { ...chains }
      delete next[model]
      return $.evolve({ confirming: null }).run(
        SaveFallbacks.make({ chains: next, policy, text: `Removed ${model}'s fallbacks` }),
      )
    },
    SucceededSave: ($, { fallbacks, text }) =>
      $.evolve({ busy: false, editing: null }).emit(
        FallbacksPanelEvents.Saved({ fallbacks }),
        FallbacksPanelEvents.Noticed({ text }),
      ),
    Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
  },
  view: (h, model) => {
    const { fallbacks, models, now } = h.props
    const { policy, chains } = fallbacks
    const triggers = Trigger.literals
    const recentOf = (from: string): string => {
      const events = fallbacks.recent.filter((one) => one.requested === from)
      if (events.length === 0) return ""
      const last = events[0]!
      return `${events.length === 1 ? "Once" : `${events.length} times`}, last ${ago(now, last.at)}: ${reasonWords[last.reason] ?? last.reason}${last.answered ? `, ${last.answered} answered` : ", none answered"}`
    }
    const resting = (id: string) => {
      const rest = fallbacks.rests[id]
      return rest
        ? `resting ${Math.max(1, Math.round((rest.until - now) / 60_000))}m (${reasonWords[rest.reason] ?? rest.reason})`
        : ""
    }
    const pick = (
      id: string,
      label: string,
      value: string,
      options: ReadonlyArray<string>,
      message: (value: string) => typeof M.Type,
      prompt?: string,
    ) =>
      h.select
        .id(h.id(id))
        .class(fieldClass("font-mono"))
        .attr("aria-label", label)
        .value(value)
        .on("change", ({ value }) => message(value))
        .children(
          prompt !== undefined && h.option.key("").attr("value", "").children(prompt),
          options.map((one) => h.option.key(one).attr("value", one).children(one)),
        )
    const editor =
      model.editing !== null &&
      h.form
        .class("chain-form flex flex-col gap-3 border-t border-line pt-4")
        .attr(
          "aria-label",
          model.editing === "new" ? "Add fallbacks" : `Edit ${model.from}'s fallbacks`,
        )
        .on("submit", M.Submitted(), { preventDefault: true })
        .children(
          FormRow(
            h,
            { label: "When this fails", for: h.id("from"), key: "from" },
            model.editing === "new"
              ? pick("from", "When this fails", model.from, models, (value) =>
                  M.PickedFrom({ value }),
                )
              : h.span.class("font-mono text-13 text-strong").children(model.from),
          ),
          FormRow(
            h,
            { label: "Try in order", key: "steps" },
            h.div.class("chain-steps flex w-full flex-col gap-2").children(
              model.steps.length === 0
                ? Empty(h, "No fallbacks yet: add one below.")
                : h.ol
                    .class("flex flex-col gap-1")
                    .attr("aria-label", "Fallbacks in order")
                    .children(
                      model.steps.map((step, index) =>
                        h.li
                          .key(step)
                          .class(
                            "chain-step flex items-center gap-2 rounded-control border border-line px-2 py-1",
                          )
                          .children(
                            h.span.class("w-4 text-12 text-muted").children(String(index + 1)),
                            h.span
                              .class("min-w-0 flex-1 truncate-1 font-mono text-12")
                              .children(step),
                            Button(h, { kind: "quiet", label: "↑", ariaLabel: `Move ${step} up` })
                              .disabled(index === 0)
                              .on("click", M.ClickedUp({ index })),
                            Button(h, { kind: "quiet", label: "↓", ariaLabel: `Move ${step} down` })
                              .disabled(index === model.steps.length - 1)
                              .on("click", M.ClickedDown({ index })),
                            Button(h, {
                              kind: "link",
                              label: "Remove",
                              ariaLabel: `Remove ${step}`,
                            }).on("click", M.ClickedRemoveStep({ index })),
                          ),
                      ),
                    ),
              pick(
                "step",
                "Add a fallback",
                "",
                models.filter((one) => one !== model.from && !model.steps.includes(one)),
                (value) => M.PickedStep({ value }),
                "Add a fallback…",
              ),
              Hint(h, "Any model in the pool, across providers, the subscription's included."),
            ),
          ),
          h.div.class("flex flex-wrap gap-2").children(
            Button(h, {
              kind: "primary",
              type: "submit",
              pending: model.busy,
              label: model.busy ? "Saving…" : "Save fallbacks",
            }),
            Button(h, { kind: "quiet", label: "Cancel" }).on("click", M.ClickedCancel()),
          ),
        )
    const entries = Object.entries(chains)
    return Setting(
      h,
      {
        section: "models",
        row: "fallbacks",
        open: h.props.open,
        summary: entries.length === 0 ? "None" : `${count(entries.length, "model")} with fallbacks`,
        title: "Fallbacks",
        hook: "fallbacks",
        description:
          "Set once per model. A profile, a subagent or naming that uses a model gets its fallbacks too.",
        actions:
          model.editing === null
            ? [Button(h, { label: "Add fallbacks" }).on("click", M.ClickedAdd())]
            : [],
      },
      model.error !== null && ErrorLine(h, model.error),
      h.div.class("fallback-policy grid grid-cols-2 gap-6 max-md:grid-cols-1").children(
        h.fieldset.class("flex flex-col gap-2").children(
          h.legend
            .class("mb-2 text-12 font-medium text-strong")
            .children("Fall back when a model is"),
          triggers.map((trigger) =>
            h.label
              .key(trigger)
              .class("flex items-center gap-2 text-13")
              .children(
                h.input
                  .attr("type", "checkbox")
                  .class("accent-accent")
                  .checked(policy.triggers[trigger])
                  .on("change", M.ToggledTrigger({ trigger })),
                triggerWords[trigger],
              ),
          ),
          Hint(h, "A context that is too long never falls back: Claude Code compacts instead."),
        ),
        h.div.class("flex flex-col gap-3").children(
          FormRow(
            h,
            { label: "Retries first", for: h.id("retries"), key: "retries" },
            h.input
              .id(h.id("retries"))
              .class(fieldClass("w-16"))
              .attr("type", "number")
              .attr("min", "0")
              .attr("max", "5")
              .value(String(policy.retries))
              .on("change", ({ value }) => M.EditedRetries({ value })),
            Hint(
              h,
              "Tries of the same model before its fallbacks. A spent quota is never retried.",
            ),
          ),
          FormRow(
            h,
            { label: "Rest", for: h.id("rest"), key: "rest" },
            h.input
              .id(h.id("rest"))
              .class(fieldClass("w-16"))
              .attr("type", "number")
              .attr("min", "1")
              .attr("max", "1440")
              .value(String(policy.restMinutes))
              .on("change", ({ value }) => M.EditedRest({ value })),
            Hint(
              h,
              "Minutes a failed model is skipped, unless it said how long (Retry-After, a limit's reset). A spent quota rests longer each time.",
            ),
          ),
          FormRow(
            h,
            { label: "Afterwards", for: h.id("afterwards"), key: "afterwards" },
            h.select
              .id(h.id("afterwards"))
              .class(fieldClass())
              .value(policy.afterwards)
              .on("change", ({ value }) => M.PickedAfterwards({ value }))
              .children(
                h.option
                  .key("return")
                  .attr("value", "return")
                  .children("Return to the model once its rest ends"),
                h.option.key("stay").attr("value", "stay").children("Stay on the fallback"),
              ),
          ),
        ),
      ),
      Hint(
        h,
        "An answer under way is never switched: a fallback is only tried before any of it was sent.",
      ),
      entries.length === 0
        ? Empty(h, "No fallbacks yet: a model that fails answers with its failure.")
        : Table(h, {
            hook: "chains",
            label: "Fallbacks",
            stack: true,
            rowHeader: true,
            columns: [
              { label: "When this fails" },
              { label: "Try in order", wrap: true },
              { label: "Recently", wrap: true },
              { label: "Actions", hidden: true },
            ],
            rows: entries.map(([from, steps]) => ({
              key: from,
              cells: [
                h.span
                  .class("flex min-w-0 flex-col")
                  .children(
                    Trunc(h, from, "font-mono text-13 text-strong"),
                    resting(from) !== "" &&
                      h.span.class("text-12 text-muted").children(resting(from)),
                  ),
                h.span.class("font-mono text-12").children(steps.join(" → ")),
                h.span.class("text-12 text-muted").children(recentOf(from) || "Not needed yet"),
                model.confirming === from
                  ? Confirm(h, {
                      question: `Remove ${from}'s fallbacks?`,
                      yes: "Remove",
                      confirm: M.ClickedConfirmRemove({ model: from }),
                      no: "Keep",
                      cancel: M.ClickedKeep(),
                    })
                  : h.span.class("flex items-center gap-3").children(
                      Button(h, {
                        kind: "link",
                        label: "Edit",
                        ariaLabel: `Edit ${from}'s fallbacks`,
                      }).on("click", M.ClickedEdit({ model: from })),
                      Button(h, {
                        kind: "link",
                        label: "Remove",
                        ariaLabel: `Remove ${from}'s fallbacks`,
                      }).on("click", M.ClickedRemove({ model: from })),
                    ),
              ],
            })),
          }),
      editor,
    )
  },
})
