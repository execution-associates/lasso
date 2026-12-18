import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Loading } from "../ui/Loading.ts"
import { Panel } from "../ui/Panel.ts"
import { Table, Trunc } from "../ui/Table.ts"
import {
  type AgentSecret,
  AgentSecrets,
  loadAgentSecrets,
  removeAgentSecret,
  saveAgentSecret,
} from "./client.ts"
import { SettingsSectionEvents } from "./events.ts"
import { Confirm, Empty, ErrorLine, State } from "./parts.ts"

const Field = Schema.Literals(["name", "value", "onePassword", "note"])
type Field = typeof Field.Type

export const AgentSecretsPanelMessage = UiSchema.TaggedEnum({
  Loaded: { loaded: AgentSecrets },
  FailedLoad: { reason: Schema.String, absent: Schema.Boolean },
  Edited: { field: Field, value: Schema.String },
  Saved: {},
  SucceededSave: { loaded: AgentSecrets, name: Schema.String },
  ClickedEdit: { name: Schema.String },
  ClickedNew: {},
  ClickedRemove: { name: Schema.String },
  ClickedKeep: {},
  ConfirmedRemove: { name: Schema.String },
  SucceededRemove: { loaded: AgentSecrets, name: Schema.String },
  Failed: { reason: Schema.String },
})
const M = AgentSecretsPanelMessage

export const LoadAgentSecrets = Command.make("settings/LoadAgentSecrets", {}, () =>
  Effect.promise(async () => {
    const answer = await loadAgentSecrets()
    return answer.ok
      ? M.Loaded({ loaded: answer.value })
      : M.FailedLoad({ reason: answer.reason, absent: answer.absent })
  }),
)

export const SaveAgentSecret = Command.make(
  "settings/SaveAgentSecret",
  {
    args: {
      name: Schema.String,
      value: Schema.String,
      onePassword: Schema.String,
      note: Schema.String,
    },
    mode: "queue",
  },
  ({ name, value, onePassword, note }) =>
    Effect.promise(async () => {
      // An empty value keeps the saved one; the note is sent as typed, so it can be cleared.
      const answer = await saveAgentSecret({
        name,
        note,
        ...(value === "" ? {} : { value }),
        ...(onePassword === "" ? {} : { onePassword }),
      })
      return answer.ok
        ? M.SucceededSave({ loaded: answer.value, name })
        : M.Failed({ reason: answer.reason })
    }),
)

export const RemoveAgentSecret = Command.make(
  "settings/RemoveAgentSecret",
  { args: { name: Schema.String }, mode: "queue" },
  ({ name }) =>
    Effect.promise(async () => {
      const answer = await removeAgentSecret(name)
      return answer.ok
        ? M.SucceededRemove({ loaded: answer.value, name })
        : M.Failed({ reason: answer.reason })
    }),
)

const Draft = Schema.Struct({
  name: Schema.String,
  value: Schema.String,
  onePassword: Schema.String,
  note: Schema.String,
})
const emptyDraft = { name: "", value: "", onePassword: "", note: "" }
/** A variable's name, as `lasso secret exec` sets it (the server's rule, fnox.ts). */
const nameRule = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Where a secret's value lives: in lasso, or the 1Password reference as written. */
const source = (secret: AgentSecret) =>
  secret.onePassword === undefined ? "In Lasso" : `1Password ${secret.onePassword}`

/** How it stands: why it could not be read, else how often it was served. */
const standing = <M>(h: Html.H<M>, secret: AgentSecret) => {
  if (secret.problem !== undefined) return h.span.class("text-12 text-bad").children(secret.problem)
  if (secret.served > 0)
    return State(
      h,
      "running",
      secret.served === 1 ? "Served once" : `Served ${secret.served} times`,
    )
  return State(h, null, "Not used yet")
}

/**
 * Settings › Server › Secrets for agents: the keys agents and scripts on this
 * machine read through lasso, which keeps them. Each has a name (the
 * variable `lasso secret exec` sets), a note, and a value typed into a masked
 * field and kept in lasso; optionally, instead, a 1Password reference lasso
 * reads and caches for an hour. A value is never shown again. They change only from this machine's own lasso: through Access the
 * server refuses it, and the panel says so.
 */
export const AgentSecretsPanel = Html.component({
  name: "AgentSecretsPanel",
  props: Schema.Struct({}),
  model: Schema.Struct({
    loaded: Schema.NullOr(AgentSecrets),
    draft: Draft,
    /** The secret being changed, by name; null while adding one. */
    editing: Schema.NullOr(Schema.String),
    absent: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    saving: Schema.Boolean,
    confirming: Schema.NullOr(Schema.String),
  }),
  message: AgentSecretsPanelMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loaded: null,
      draft: emptyDraft,
      editing: null,
      absent: false,
      error: null,
      saving: false,
      confirming: null,
    }).run(LoadAgentSecrets.make()),
  update: {
    Loaded: ($, { loaded }) => $.evolve({ loaded, error: null }),
    FailedLoad: ($, { reason, absent }) => $.evolve({ absent, error: absent ? null : reason }),
    Edited: ($, { field, value }) => $.evolve({ draft: (draft) => ({ ...draft, [field]: value }) }),
    Saved: ($) => {
      if ($.model.saving) return $.model
      const { name, note } = $.model.draft
      const value = $.model.draft.value.trim()
      const typed = $.model.draft.onePassword.trim()
      const current = $.model.loaded?.secrets.find((one) => one.name === $.model.editing)
      // A new value typed over one read from 1Password keeps it in lasso from now on.
      const onePassword = value !== "" && typed === (current?.onePassword ?? "") ? "" : typed
      return $.evolve({ error: null, saving: true }).run(
        SaveAgentSecret.make({ name: name.trim(), value, onePassword, note: note.trim() }),
      )
    },
    SucceededSave: ($, { loaded, name }) =>
      $.evolve({ loaded, draft: emptyDraft, editing: null, saving: false }).emit(
        SettingsSectionEvents.Noticed({ text: `Saved ${name}.` }),
      ),
    ClickedEdit: ($, { name }) => {
      const secret = $.model.loaded?.secrets.find((one) => one.name === name)
      return $.evolve({
        editing: name,
        error: null,
        draft: {
          name,
          value: "",
          onePassword: secret?.onePassword ?? "",
          note: secret?.note ?? "",
        },
      })
    },
    ClickedNew: ($) => $.evolve({ editing: null, error: null, draft: emptyDraft }),
    ClickedRemove: ($, { name }) => $.evolve({ confirming: name }),
    ClickedKeep: ($) => $.evolve({ confirming: null }),
    ConfirmedRemove: ($, { name }) =>
      $.evolve({ confirming: null, error: null }).run(RemoveAgentSecret.make({ name })),
    SucceededRemove: ($, { loaded, name }) =>
      $.evolve({
        loaded,
        editing: (editing) => (editing === name ? null : editing),
        draft: (draft) => ($.model.editing === name ? emptyDraft : draft),
      }).emit(SettingsSectionEvents.Noticed({ text: `Removed ${name}.` })),
    Failed: ($, { reason }) => $.evolve({ error: reason, saving: false }),
  },
  view: (h, model) => {
    const panel = {
      title: "Secrets for agents",
      hook: "agent-secrets",
      description:
        "Lasso keeps these for agents and scripts on this machine. They read one with lasso secret get NAME, or run a command with them set using lasso secret exec NAME -- command. A value is never shown here, and they change only from this machine's own lasso, never through Access.",
    }
    const error = model.error !== null && ErrorLine(h, model.error)
    if (model.absent) return Panel(h, panel, Empty(h, "Not available on this lasso."))
    if (model.loaded === null)
      return Panel(h, panel, error, model.error === null && Loading(h, "Loading the secrets…"))
    const secrets = model.loaded.secrets
    const draft = model.draft
    const editing = model.editing
    const input = (
      field: Field,
      label: string,
      options: {
        readonly type?: "text" | "password"
        readonly placeholder: string
        readonly readonly?: boolean
      },
      hint: string,
    ) =>
      FormRow(
        h,
        { label, for: h.id(`agent-secret-${field}`) },
        h.div.class("flex min-w-0 flex-1 flex-col gap-1").children(
          h.input
            .id(h.id(`agent-secret-${field}`))
            .class(fieldClass(`max-w-field min-w-0 flex-1${field === "note" ? "" : " font-mono"}`))
            .attr("type", options.type ?? "text")
            .attr("spellcheck", "false")
            .attr("autocapitalize", "off")
            .attr("autocomplete", options.type === "password" ? "new-password" : "off")
            .attr("placeholder", options.placeholder)
            .attr("readonly", options.readonly ? "" : undefined)
            .value(draft[field])
            .on("input", ({ value }) => M.Edited({ field, value })),
          h.p.class("hint text-12 text-muted").children(hint),
        ),
      )
    const name = draft.name.trim()
    const ready =
      nameRule.test(name) &&
      (editing !== null || draft.value.trim() !== "" || draft.onePassword.trim() !== "") &&
      !model.saving
    return Panel(
      h,
      panel,
      error,
      secrets.length === 0
        ? Empty(h, "No secrets for agents yet.")
        : Table(h, {
            hook: "agent-secrets-list",
            label: "Secrets for agents",
            rowHeader: true,
            stack: true,
            columns: [
              { label: "Name" },
              { label: "Note" },
              { label: "Value" },
              { label: "Use" },
              { label: "Actions", hidden: true },
            ],
            rows: secrets.map((secret) => ({
              key: secret.name,
              cells: [
                h.span.class("font-mono text-13 text-strong").children(secret.name),
                h.span.class("text-12 text-muted").children(secret.note ?? ""),
                Trunc(h, source(secret), "font-mono text-12 text-muted"),
                standing(h, secret),
                model.confirming === secret.name
                  ? Confirm(h, {
                      question: `Remove ${secret.name}? Agents stop getting it at once.`,
                      yes: "Remove",
                      confirm: M.ConfirmedRemove({ name: secret.name }),
                      no: "Keep",
                      cancel: M.ClickedKeep(),
                    })
                  : h.div.class("flex gap-3").children(
                      Button(h, {
                        kind: "link",
                        label: "Change",
                        ariaLabel: `Change ${secret.name}`,
                      }).on("click", M.ClickedEdit({ name: secret.name })),
                      Button(h, {
                        kind: "link",
                        label: "Remove",
                        ariaLabel: `Remove ${secret.name}`,
                      }).on("click", M.ClickedRemove({ name: secret.name })),
                    ),
              ],
            })),
          }),
      h.h3
        .class("text-13 text-strong")
        .children(editing === null ? "Add a secret" : `Change ${editing}`),
      Form(
        h,
        input(
          "name",
          "Name",
          { placeholder: "RUNPOD_API_KEY", readonly: editing !== null },
          "The variable lasso secret exec sets: letters, digits and underscores.",
        ),
        input(
          "value",
          "Value",
          { type: "password", placeholder: editing === null ? "" : "Leave empty to keep it" },
          editing === null
            ? "Kept in lasso and never shown again."
            : "A new value replaces the saved one; left empty, the saved one stays.",
        ),
        input("note", "Note", { placeholder: "What it is for" }, "Optional."),
        input(
          "onePassword",
          "From 1Password",
          { placeholder: "op://vault/item/field" },
          "Optional, instead of a value: lasso reads this 1Password item and caches it for an hour.",
        ),
      ),
      h.div.class("flex gap-3").children(
        Button(h, {
          kind: "primary",
          label: model.saving ? "Saving…" : editing === null ? "Add" : "Save",
          pending: model.saving,
        })
          .attr("disabled", ready ? undefined : "")
          .on("click", M.Saved()),
        editing !== null &&
          Button(h, { kind: "quiet", label: "Cancel" }).on("click", M.ClickedNew()),
      ),
    )
  },
})
