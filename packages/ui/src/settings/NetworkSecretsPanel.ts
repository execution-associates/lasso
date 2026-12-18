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
  addNetworkSecret,
  loadNetworkSecrets,
  NetworkSecrets,
  removeNetworkSecret,
} from "./client.ts"
import { SettingsSectionEvents } from "./events.ts"
import { Confirm, Empty, ErrorLine, State } from "./parts.ts"

const Field = Schema.Literals(["host", "header", "template", "secret"])
type Field = typeof Field.Type

export const NetworkSecretsPanelMessage = UiSchema.TaggedEnum({
  Loaded: { loaded: NetworkSecrets },
  FailedLoad: { reason: Schema.String, absent: Schema.Boolean },
  Edited: { field: Field, value: Schema.String },
  Added: {},
  SucceededAdd: { loaded: NetworkSecrets, host: Schema.String },
  ClickedRemove: { id: Schema.String },
  ClickedKeep: {},
  ConfirmedRemove: { id: Schema.String, host: Schema.String },
  SucceededRemove: { loaded: NetworkSecrets, host: Schema.String },
  Failed: { reason: Schema.String },
})
const M = NetworkSecretsPanelMessage

export const LoadNetworkSecrets = Command.make("settings/LoadNetworkSecrets", {}, () =>
  Effect.promise(async () => {
    const answer = await loadNetworkSecrets()
    return answer.ok
      ? M.Loaded({ loaded: answer.value })
      : M.FailedLoad({ reason: answer.reason, absent: answer.absent })
  }),
)

export const AddNetworkSecret = Command.make(
  "settings/AddNetworkSecret",
  {
    args: {
      host: Schema.String,
      header: Schema.String,
      template: Schema.String,
      secret: Schema.String,
    },
    mode: "queue",
  },
  (rule) =>
    Effect.promise(async () => {
      const answer = await addNetworkSecret(rule)
      return answer.ok
        ? M.SucceededAdd({ loaded: answer.value, host: rule.host })
        : M.Failed({ reason: answer.reason })
    }),
)

export const RemoveNetworkSecret = Command.make(
  "settings/RemoveNetworkSecret",
  { args: { id: Schema.String, host: Schema.String }, mode: "queue" },
  ({ id, host }) =>
    Effect.promise(async () => {
      const answer = await removeNetworkSecret(id)
      return answer.ok
        ? M.SucceededRemove({ loaded: answer.value, host })
        : M.Failed({ reason: answer.reason })
    }),
)

const Draft = Schema.Struct({
  host: Schema.String,
  header: Schema.String,
  template: Schema.String,
  secret: Schema.String,
})
const emptyDraft = { host: "", header: "Authorization", template: "Bearer {secret}", secret: "" }

/**
 * Settings › Secrets › Network secrets: hosts whose requests lasso's tap
 * gives a credential, so an agent or bot calls an API without ever holding
 * its key. Each rule names one host, the header and its value with
 * `{secret}` where the key goes; the key is typed into a masked field (or an
 * op:// or env: reference), kept in lasso's database and never shown again.
 * A rule changes only from this machine's own lasso: through Access the
 * server refuses it, and the panel says so.
 */
export const NetworkSecretsPanel = Html.component({
  name: "NetworkSecretsPanel",
  props: Schema.Struct({}),
  model: Schema.Struct({
    loaded: Schema.NullOr(NetworkSecrets),
    draft: Draft,
    absent: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    saving: Schema.Boolean,
    confirming: Schema.NullOr(Schema.String),
  }),
  message: NetworkSecretsPanelMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loaded: null,
      draft: emptyDraft,
      absent: false,
      error: null,
      saving: false,
      confirming: null,
    }).run(LoadNetworkSecrets.make()),
  update: {
    Loaded: ($, { loaded }) => $.evolve({ loaded, error: null }),
    FailedLoad: ($, { reason, absent }) => $.evolve({ absent, error: absent ? null : reason }),
    Edited: ($, { field, value }) => $.evolve({ draft: (draft) => ({ ...draft, [field]: value }) }),
    Added: ($) => {
      if ($.model.saving) return $.model
      const { host, header, template, secret } = $.model.draft
      return $.evolve({ error: null, saving: true }).run(
        AddNetworkSecret.make({
          host: host.trim(),
          header: header.trim(),
          template: template.trim(),
          secret,
        }),
      )
    },
    SucceededAdd: ($, { loaded, host }) =>
      $.evolve({ loaded, draft: emptyDraft, saving: false }).emit(
        SettingsSectionEvents.Noticed({ text: `Saved the network secret for ${host}.` }),
      ),
    ClickedRemove: ($, { id }) => $.evolve({ confirming: id }),
    ClickedKeep: ($) => $.evolve({ confirming: null }),
    ConfirmedRemove: ($, { id, host }) =>
      $.evolve({ confirming: null, error: null }).run(RemoveNetworkSecret.make({ id, host })),
    SucceededRemove: ($, { loaded, host }) =>
      $.evolve({ loaded }).emit(
        SettingsSectionEvents.Noticed({ text: `Removed the network secret for ${host}.` }),
      ),
    Failed: ($, { reason }) => $.evolve({ error: reason, saving: false }),
  },
  view: (h, model) => {
    const panel = {
      title: "Network secrets",
      hook: "network-secrets",
      description:
        "For calling an API: agents and bots on this machine call these hosts without ever holding the key, because lasso's tap adds it to each request on its way out. Use one of these when you can. They change only from this machine's own lasso, never through Access.",
    }
    const error = model.error !== null && ErrorLine(h, model.error)
    if (model.absent) return Panel(h, panel, Empty(h, "Not available on this lasso."))
    if (model.loaded === null)
      return Panel(
        h,
        panel,
        error,
        model.error === null && Loading(h, "Loading the network secrets…"),
      )
    const loaded = model.loaded
    const draft = model.draft
    const input = (
      field: Field,
      label: string,
      options: { readonly type?: "text" | "password"; readonly placeholder: string },
      hint: string,
    ) =>
      FormRow(
        h,
        { label, for: h.id(`network-${field}`) },
        h.div.class("flex min-w-0 flex-1 flex-col gap-1").children(
          h.input
            .id(h.id(`network-${field}`))
            .class(fieldClass("max-w-field min-w-0 flex-1 font-mono"))
            .attr("type", options.type ?? "text")
            .attr("spellcheck", "false")
            .attr("autocapitalize", "off")
            .attr("autocomplete", options.type === "password" ? "new-password" : "off")
            .attr("placeholder", options.placeholder)
            .value(draft[field])
            .on("input", ({ value }) => M.Edited({ field, value })),
          h.p.class("hint text-12 text-muted").children(hint),
        ),
      )
    const ready =
      draft.host.trim() !== "" &&
      draft.header.trim() !== "" &&
      draft.template.includes("{secret}") &&
      draft.secret.trim() !== ""
    return Panel(
      h,
      panel,
      error,
      h.p
        .class("hint text-12 text-muted")
        .attr("role", "status")
        .children(
          loaded.tap.up
            ? "The tap is up. A session started before a host was added trusts it only once it is restarted."
            : "The tap is not running: agents and bots go out directly, and these hosts get no key.",
        ),
      loaded.rules.length === 0
        ? Empty(h, "No network secrets yet.")
        : Table(h, {
            hook: "network-secrets-rules",
            label: "Network secrets",
            rowHeader: true,
            stack: true,
            columns: [
              { label: "Host" },
              { label: "Header" },
              { label: "Secret" },
              { label: "Actions", hidden: true },
            ],
            rows: loaded.rules.map((rule) => ({
              key: rule.id,
              cells: [
                h.span.class("font-mono text-13 text-strong").children(rule.host),
                Trunc(h, `${rule.header}: ${rule.template}`, "font-mono text-12 text-muted"),
                rule.problem !== undefined
                  ? h.span.class("text-12 text-bad").children(rule.problem)
                  : State(
                      h,
                      rule.secretSet ? "running" : "error",
                      rule.secretSet
                        ? loaded.tap.hosts.includes(rule.host)
                          ? "In use"
                          : "Saved"
                        : "No secret",
                    ),
                model.confirming === rule.id
                  ? Confirm(h, {
                      question: `Remove ${rule.host}'s ${rule.header}?`,
                      yes: "Remove",
                      confirm: M.ConfirmedRemove({ id: rule.id, host: rule.host }),
                      no: "Keep",
                      cancel: M.ClickedKeep(),
                    })
                  : Button(h, {
                      kind: "link",
                      label: "Remove",
                      ariaLabel: `Remove ${rule.host}'s ${rule.header}`,
                    }).on("click", M.ClickedRemove({ id: rule.id })),
              ],
            })),
          }),
      Form(
        h,
        input(
          "host",
          "Host",
          { placeholder: "api.example.com" },
          "One exact host name: its HTTPS requests get the header. No wildcards.",
        ),
        input(
          "header",
          "Header",
          { placeholder: "Authorization" },
          "The header that carries the key, such as Authorization or x-api-key.",
        ),
        input(
          "template",
          "Value",
          { placeholder: "Bearer {secret}" },
          "The header's value, {secret} where the key goes.",
        ),
        input(
          "secret",
          "Secret",
          { type: "password", placeholder: "" },
          "The key, or op://vault/item/field or env:NAME. Kept in lasso's database and never shown again.",
        ),
      ),
      h.div.children(
        Button(h, {
          kind: "primary",
          label: model.saving ? "Saving…" : "Add",
          pending: model.saving,
        })
          .attr("disabled", ready && !model.saving ? undefined : "")
          .on("click", M.Added()),
      ),
    )
  },
})
