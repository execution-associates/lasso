import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import { Button } from "../ui/Button.ts"
import { Skeleton } from "../ui/Loading.ts"
import { fieldClass } from "../ui/Field.ts"
import { FormRow, Hint } from "../ui/FormRow.ts"
import { Switch } from "../ui/Switch.ts"
import { Table, Trunc } from "../ui/Table.ts"
import { SettingsSectionEvents } from "./events.ts"
import { Confirm, Empty, ErrorLine } from "./parts.ts"
import { count, OpenRow, Setting, unread } from "./Setting.ts"

export const Subagent = Schema.Struct({
  name: Schema.String,
  model: Schema.String,
  effort: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
})
export type Subagent = typeof Subagent.Type

const efforts = ["", "low", "medium", "high", "xhigh", "max"] as const

const Draft = Schema.Struct({
  name: Schema.String,
  model: Schema.String,
  effort: Schema.String,
  description: Schema.String,
})
type Draft = typeof Draft.Type
const Slot = Schema.Literals(["name", "model", "effort", "description"])

const list = {
  subagents: Schema.Array(Subagent),
  providers: Schema.optional(Schema.Array(Schema.String)),
}
const toggle = { provider: Schema.String, on: Schema.Boolean }

export const SubagentsPanelMessage = UiSchema.TaggedEnum({
  SucceededList: list,
  ToggledProvider: toggle,
  SucceededToggle: { ...list, ...toggle },
  FailedList: { reason: Schema.String },
  ClickedAdd: {},
  ClickedEdit: { name: Schema.String },
  ClickedCancel: {},
  Edited: { slot: Slot, value: Schema.String },
  Submitted: {},
  SucceededSave: { text: Schema.String },
  Failed: { reason: Schema.String },
  ClickedRemove: { name: Schema.String },
  ClickedKeep: {},
  ClickedConfirmRemove: { name: Schema.String },
})
const M = SubagentsPanelMessage

const decodeList = Schema.decodeUnknownSync(Schema.Struct(list))

export const ListSubagents = Command.make("settings/ListSubagents", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/subagents")
    if (!answer.ok) return M.FailedList({ reason: answer.reason })
    try {
      return M.SucceededList(decodeList(answer.body))
    } catch {
      return M.FailedList({ reason: "throne's answer made no sense" })
    }
  }),
)

export const SetSubagentProvider = Command.make(
  "settings/SetSubagentProvider",
  { args: toggle },
  ({ provider, on }) =>
    Effect.promise(async () => {
      const answer = await request("POST", "/api/subagents/providers", { provider, on })
      if (!answer.ok) return M.Failed({ reason: answer.reason })
      try {
        return M.SucceededToggle({ ...decodeList(answer.body), provider, on })
      } catch {
        return M.Failed({ reason: "throne's answer made no sense" })
      }
    }),
)

export const SaveSubagent = Command.make(
  "settings/SaveSubagent",
  { args: { draft: Draft, was: Schema.NullOr(Schema.String) } },
  ({ draft, was }) =>
    Effect.promise(async () => {
      const name = draft.name.trim()
      const answer = await request("PUT", `/api/subagents/${encodeURIComponent(name)}`, {
        model: draft.model.trim(),
        effort: draft.effort === "" ? null : draft.effort,
        description: draft.description.trim(),
      })
      if (!answer.ok) return M.Failed({ reason: answer.reason })
      // A rename is the new one saved, then the old one removed.
      if (was !== null && was !== name) {
        const gone = await request("DELETE", `/api/subagents/${encodeURIComponent(was)}`)
        if (!gone.ok) return M.Failed({ reason: gone.reason })
      }
      return M.SucceededSave({ text: `Saved throne:${name}` })
    }),
)

export const DeleteSubagent = Command.make(
  "settings/DeleteSubagent",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const answer = await request("DELETE", `/api/subagents/${encodeURIComponent(name)}`)
      return answer.ok
        ? M.SucceededSave({ text: `Removed throne:${name}` })
        : M.Failed({ reason: answer.reason })
    }),
)

const blank: Draft = { name: "", model: "", effort: "", description: "" }

/**
 * Settings › Agents › Subagents: the types the throne mod offers any Claude
 * Code session it runs in, in a terminal or in claude.ai and the desktop app,
 * as throne:<name>. Each runs on a model from the pool, with its fallbacks.
 */
export const SubagentsPanel = Html.component({
  name: "SubagentsPanel",
  props: Schema.Struct({
    open: OpenRow,
    /** The pool's model ids, for the model picker. */
    models: Schema.Array(Schema.String),
    providers: Schema.Array(Schema.String),
    /** Each model's fallbacks, to show what a subagent falls back to. */
    chains: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  }),
  model: Schema.Struct({
    subagents: Schema.NullOr(Schema.Array(Subagent)),
    enabled: Schema.Array(Schema.String),
    error: Schema.NullOr(Schema.String),
    editing: Schema.NullOr(Schema.String),
    draft: Draft,
    busy: Schema.Boolean,
    confirming: Schema.NullOr(Schema.String),
  }),
  message: SubagentsPanelMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      subagents: null,
      enabled: [],
      error: null,
      editing: null,
      draft: blank,
      busy: false,
      confirming: null,
    }).run(ListSubagents.make()),
  update: {
    SucceededList: ($, { subagents, providers }) =>
      $.evolve({ subagents, enabled: providers ?? [], busy: false }),
    ToggledProvider: ($, { provider, on }) =>
      $.evolve({ busy: true, error: null }).run(SetSubagentProvider.make({ provider, on })),
    SucceededToggle: ($, { subagents, providers, provider, on }) =>
      $.evolve({ subagents, enabled: providers ?? [], busy: false }).emit(
        SettingsSectionEvents.Noticed({
          text: on ? `Offering every ${provider} model` : `Stopped offering ${provider} models`,
        }),
      ),
    FailedList: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    ClickedAdd: ($) =>
      $.evolve({
        editing: "new",
        draft: { ...blank, model: $.props.models[0] ?? "" },
        error: null,
      }),
    ClickedEdit: ($, { name }) => {
      const one = $.model.subagents?.find((agent) => agent.name === name)
      return one
        ? $.evolve({
            editing: name,
            error: null,
            draft: {
              name: one.name,
              model: one.model,
              effort: one.effort ?? "",
              description: one.description ?? "",
            },
          })
        : $.model
    },
    ClickedCancel: ($) => $.evolve({ editing: null }),
    Edited: ($, { slot, value }) => $.evolve({ draft: (draft) => ({ ...draft, [slot]: value }) }),
    Submitted: ($) => {
      const { draft, editing, busy } = $.model
      if (busy || editing === null) return $.model
      if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(draft.name.trim()))
        return $.evolve({ error: "A name is lowercase letters, digits and hyphens." })
      if (draft.model.trim() === "") return $.evolve({ error: "Pick its model." })
      const original = $.model.subagents?.find((one) => one.name === editing)
      return $.evolve({ busy: true, error: null }).run(
        SaveSubagent.make({
          draft,
          was: editing === "new" || !original || original.provider ? null : editing,
        }),
      )
    },
    SucceededSave: ($, { text }) =>
      $.evolve({ editing: null })
        .run(ListSubagents.make())
        .emit(SettingsSectionEvents.Noticed({ text })),
    Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    ClickedRemove: ($, { name }) => $.evolve({ confirming: name }),
    ClickedKeep: ($) => $.evolve({ confirming: null }),
    ClickedConfirmRemove: ($, { name }) =>
      $.evolve({ busy: true, confirming: null }).run(DeleteSubagent.make({ name })),
  },
  view: (h, model) => {
    const { draft } = model
    const subagents = model.subagents ?? []
    const field = (id: string, label: string, slot: "name" | "description", placeholder: string) =>
      FormRow(
        h,
        { label, for: h.id(id), key: id },
        h.input
          .id(h.id(id))
          .class(fieldClass(slot === "name" ? "font-mono" : ""))
          .attr("autocomplete", "off")
          .attr("spellcheck", slot === "name" ? "false" : undefined)
          .attr("placeholder", placeholder)
          .value(draft[slot])
          .on("input", ({ value }) => M.Edited({ slot, value })),
      )
    const models =
      model.editing !== null && !h.props.models.includes(draft.model) && draft.model !== ""
        ? [draft.model, ...h.props.models]
        : h.props.models
    const form =
      model.editing !== null &&
      h.form
        .class("subagent-form flex flex-col gap-3 border-t border-line pt-4")
        .attr(
          "aria-label",
          model.editing === "new" ? "Add a subagent" : `Edit throne:${draft.name}`,
        )
        .on("submit", M.Submitted(), { preventDefault: true })
        .children(
          field("name", "Name", "name", "deepseek-flash"),
          FormRow(
            h,
            { label: "Model", for: h.id("model"), key: "model" },
            h.select
              .id(h.id("model"))
              .class(fieldClass("font-mono"))
              .value(draft.model)
              .on("change", ({ value }) => M.Edited({ slot: "model", value }))
              .children(models.map((id) => h.option.key(id).attr("value", id).children(id))),
            (h.props.chains[draft.model]?.length ?? 0) > 0 &&
              Hint(h, `Then ${h.props.chains[draft.model]?.join(" → ")}`),
          ),
          FormRow(
            h,
            { label: "Effort", for: h.id("effort"), key: "effort" },
            h.select
              .id(h.id("effort"))
              .class(fieldClass())
              .value(draft.effort)
              .on("change", ({ value }) => M.Edited({ slot: "effort", value }))
              .children(
                efforts.map((one) =>
                  h.option
                    .key(one || "default")
                    .attr("value", one)

                    .children(one === "" ? "The model's default" : one),
                ),
              ),
          ),
          field(
            "description",
            "When to use it",
            "description",
            "Cheap, fast worker for self-contained research",
          ),
          h.div.class("flex flex-wrap gap-2").children(
            Button(h, {
              kind: "primary",
              type: "submit",
              pending: model.busy,
              label: model.busy ? "Saving…" : model.editing === "new" ? "Add subagent" : "Save",
            }),
            Button(h, { kind: "quiet", label: "Cancel" }).on("click", M.ClickedCancel()),
          ),
        )
    return Setting(
      h,
      {
        section: "agents",
        row: "subagents",
        open: h.props.open,
        summary:
          model.subagents === null ? unread(model.error) : count(model.subagents.length, "type"),
        title: "Subagents",
        hook: "subagents",
        description:
          "Any Claude Code session with the throne mod can launch these, in a terminal or in claude.ai and the desktop app.",
        actions:
          model.editing === null
            ? [
                Button(h, { label: "Add a subagent" })
                  .disabled(model.busy)
                  .on("click", M.ClickedAdd()),
              ]
            : [],
      },
      model.error !== null && ErrorLine(h, model.error),
      h.props.providers.length > 0 &&
        model.subagents !== null &&
        h.div.class("flex flex-col gap-3").children(
          h.p
            .class("text-12 text-muted")
            .children(
              "New models are included automatically. Custom subagents take priority when the name or model matches.",
            ),
          h.props.providers.map((provider) => {
            const on = model.enabled.includes(provider)
            return Switch(h, {
              on,
              label: `Offer every ${provider} model`,
              hint: `Launch as throne:${provider}-<model>`,
              disabled: model.busy || model.editing !== null || model.confirming !== null,
              message: M.ToggledProvider({ provider, on: !on }),
            }).key(provider)
          }),
        ),
      model.subagents === null && model.error === null
        ? Skeleton(h, { label: "Loading the subagents…", rows: 2 })
        : subagents.length === 0
          ? Empty(h, "No subagents yet.")
          : Table(h, {
              hook: "subagents-table",
              label: "Subagents",
              stack: true,
              rowHeader: true,
              columns: [
                { label: "Launched as" },
                { label: "Model" },
                { label: "Effort" },
                { label: "When to use it", wrap: true },
                { label: "Actions", hidden: true },
              ],
              rows: subagents.map((one) => {
                const chain = h.props.chains[one.model] ?? []
                const action = one.provider ? "Customize" : "Edit"
                return {
                  key: one.name,
                  cells: [
                    h.span
                      .class("flex min-w-0 flex-col")
                      .children(
                        Trunc(h, `throne:${one.name}`, "font-mono text-13 text-strong"),
                        one.provider &&
                          h.span.class("text-12 text-muted").children(`from ${one.provider}`),
                      ),
                    h.span
                      .class("flex min-w-0 flex-col")
                      .children(
                        Trunc(h, one.model, "font-mono text-12"),
                        chain.length > 0 &&
                          Trunc(h, `then ${chain.join(" → ")}`, "font-mono text-12 text-muted"),
                      ),
                    one.effort ?? h.span.class("text-muted").children("default"),
                    one.description ?? "",
                    !one.provider && model.confirming === one.name
                      ? Confirm(h, {
                          question: `Remove throne:${one.name}?`,
                          yes: "Remove",
                          confirm: M.ClickedConfirmRemove({ name: one.name }),
                          no: "Keep",
                          cancel: M.ClickedKeep(),
                        })
                      : h.span.class("flex items-center gap-3").children(
                          Button(h, {
                            kind: "link",
                            label: action,
                            ariaLabel: `${action} throne:${one.name}`,
                          })
                            .disabled(model.busy)
                            .on("click", M.ClickedEdit({ name: one.name })),
                          !one.provider &&
                            Button(h, {
                              kind: "link",
                              label: "Remove",
                              ariaLabel: `Remove throne:${one.name}`,
                            })
                              .disabled(model.busy)
                              .on("click", M.ClickedRemove({ name: one.name })),
                        ),
                  ],
                }
              }),
            }),
      form,
    )
  },
})
