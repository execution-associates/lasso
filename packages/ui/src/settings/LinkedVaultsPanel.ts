import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Loading } from "../ui/Loading.ts"
import { Table } from "../ui/Table.ts"
import {
  type SecretLink,
  SecretLinks,
  linkVault,
  loadSecretLinks,
  syncSecretLinks,
  unlinkVault,
} from "./client.ts"
import { SettingsSectionEvents } from "./events.ts"
import { Confirm, Empty, ErrorLine, State } from "./parts.ts"
import { count, OpenRow, Setting, unread } from "./Setting.ts"

const Mode = Schema.Literals(["keys", "logins"])
const Field = Schema.Literals(["vault", "item", "prefix"])
type Field = typeof Field.Type

export const LinkedVaultsPanelMessage = UiSchema.TaggedEnum({
  Loaded: { loaded: SecretLinks },
  FailedLoad: { reason: Schema.String, absent: Schema.Boolean },
  Edited: { field: Field, value: Schema.String },
  PickedMode: { mode: Mode },
  Linked: {},
  SucceededLink: { loaded: SecretLinks, vault: Schema.String },
  ClickedSync: { id: Schema.String },
  SucceededSync: { loaded: SecretLinks },
  ClickedUnlink: { id: Schema.String },
  ClickedKeep: {},
  ConfirmedUnlink: { id: Schema.String },
  SucceededUnlink: { loaded: SecretLinks },
  Failed: { reason: Schema.String },
})
const M = LinkedVaultsPanelMessage

const reload = async () => {
  const answer = await loadSecretLinks()
  return answer.ok ? answer.value : undefined
}

export const LoadSecretLinks = Command.make("settings/LoadSecretLinks", {}, () =>
  Effect.promise(async () => {
    const answer = await loadSecretLinks()
    return answer.ok
      ? M.Loaded({ loaded: answer.value })
      : M.FailedLoad({ reason: answer.reason, absent: answer.absent })
  }),
)

export const LinkVault = Command.make(
  "settings/LinkVault",
  {
    args: {
      provider: Schema.String,
      vault: Schema.String,
      item: Schema.String,
      mode: Mode,
      prefix: Schema.String,
    },
    mode: "queue",
  },
  ({ provider, vault, item, mode, prefix }) =>
    Effect.promise(async () => {
      const answer = await linkVault({
        provider,
        vault,
        mode,
        ...(item === "" ? {} : { item }),
        ...(prefix === "" ? {} : { prefix }),
      })
      if (!answer.ok) return M.Failed({ reason: answer.reason })
      const loaded = await reload()
      return loaded
        ? M.SucceededLink({ loaded, vault })
        : M.Failed({ reason: "linked, but the list could not be read again" })
    }),
)

export const SyncSecretLink = Command.make(
  "settings/SyncSecretLink",
  { args: { id: Schema.String }, mode: "queue" },
  ({ id }) =>
    Effect.promise(async () => {
      const answer = await syncSecretLinks(id)
      if (!answer.ok) return M.Failed({ reason: answer.reason })
      const loaded = await reload()
      return loaded
        ? M.SucceededSync({ loaded })
        : M.Failed({ reason: "the list could not be read" })
    }),
)

export const UnlinkVault = Command.make(
  "settings/UnlinkVault",
  { args: { id: Schema.String }, mode: "queue" },
  ({ id }) =>
    Effect.promise(async () => {
      const answer = await unlinkVault(id)
      if (!answer.ok) return M.Failed({ reason: answer.reason })
      const loaded = await reload()
      return loaded
        ? M.SucceededUnlink({ loaded })
        : M.Failed({ reason: "the list could not be read" })
    }),
)

const where = (link: SecretLink) =>
  link.itemTitle === undefined ? link.vaultName : `${link.vaultName} › ${link.itemTitle}`

const serves = (link: SecretLink) =>
  link.mode === "keys"
    ? `${link.served === 1 ? "1 secret" : `${link.served} secrets`}${link.prefix ? `, named ${link.prefix}…` : ""}`
    : `${link.served === 1 ? "1 login" : `${link.served} logins`}, for read_login`

const standing = <M>(h: Html.H<M>, link: SecretLink) =>
  link.problem !== undefined
    ? h.span.class("text-12 text-bad").children(link.problem)
    : link.syncedAt !== undefined
      ? State(h, "running", `Synced ${new Date(link.syncedAt).toLocaleTimeString()}`)
      : State(h, null, "Not synced yet")

/**
 * Settings › Connections › Linked vaults: a vault outside throne (1Password's)
 * that throne serves from and keeps in step with both ways. Synced every few
 * minutes, reading only items that changed; a linked secret changed or
 * removed in throne is changed or removed in the vault. Linking is optional:
 * throne keeps its own secrets without one.
 */
export const LinkedVaultsPanel = Html.component({
  name: "LinkedVaultsPanel",
  props: Schema.Struct({ open: OpenRow }),
  model: Schema.Struct({
    loaded: Schema.NullOr(SecretLinks),
    vault: Schema.String,
    item: Schema.String,
    prefix: Schema.String,
    mode: Mode,
    absent: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    busy: Schema.Boolean,
    confirming: Schema.NullOr(Schema.String),
  }),
  message: LinkedVaultsPanelMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loaded: null,
      vault: "",
      item: "",
      prefix: "",
      mode: "keys",
      absent: false,
      error: null,
      busy: false,
      confirming: null,
    }).run(LoadSecretLinks.make()),
  update: {
    Loaded: ($, { loaded }) => $.evolve({ loaded, error: null }),
    FailedLoad: ($, { reason, absent }) => $.evolve({ absent, error: absent ? null : reason }),
    Edited: ($, { field, value }) =>
      field === "vault"
        ? $.evolve({ vault: value })
        : field === "item"
          ? $.evolve({ item: value })
          : $.evolve({ prefix: value }),
    PickedMode: ($, { mode }) => $.evolve({ mode }),
    Linked: ($) => {
      const provider = $.model.loaded?.providers[0]?.id
      if ($.model.busy || provider === undefined) return $.model
      return $.evolve({ busy: true, error: null }).run(
        LinkVault.make({
          provider,
          vault: $.model.vault.trim(),
          item: $.model.item.trim(),
          mode: $.model.mode,
          prefix: $.model.prefix.trim(),
        }),
      )
    },
    SucceededLink: ($, { loaded, vault }) =>
      $.evolve({ loaded, busy: false, vault: "", item: "", prefix: "" }).emit(
        SettingsSectionEvents.Noticed({ text: `Linked ${vault}.` }),
      ),
    ClickedSync: ($, { id }) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, error: null }).run(SyncSecretLink.make({ id })),
    SucceededSync: ($, { loaded }) =>
      $.evolve({ loaded, busy: false }).emit(SettingsSectionEvents.Noticed({ text: "Synced." })),
    ClickedUnlink: ($, { id }) => $.evolve({ confirming: id }),
    ClickedKeep: ($) => $.evolve({ confirming: null }),
    ConfirmedUnlink: ($, { id }) =>
      $.evolve({ confirming: null, error: null, busy: true }).run(UnlinkVault.make({ id })),
    SucceededUnlink: ($, { loaded }) =>
      $.evolve({ loaded, busy: false }).emit(SettingsSectionEvents.Noticed({ text: "Unlinked." })),
    Failed: ($, { reason }) => $.evolve({ error: reason, busy: false }),
  },
  view: (h, model) => {
    const panel = {
      section: "connections" as const,
      row: "vaults",
      open: h.props.open,
      summary: model.absent
        ? "Not available"
        : model.loaded === null
          ? unread(model.error)
          : model.loaded.links.length === 0
            ? "None"
            : count(model.loaded.links.length, "vault"),
      title: "Linked vaults",
      hook: "linked-vaults",
      description:
        "Optional: a 1Password vault throne serves from and keeps in step with, so a key lives in one place. Keys: every field of the vault (or of one item) is a secret named for its label. Logins: every login is one agents read with read_login, its one-time codes computed by throne. Throne lists each vault every few minutes and reads only items that changed. A linked secret changed or removed here is changed or removed in the vault; a new secret is kept in throne.",
    }
    const error = model.error !== null && ErrorLine(h, model.error)
    if (model.absent) return Setting(h, panel, Empty(h, "Not available on this throne."))
    if (model.loaded === null)
      return Setting(
        h,
        panel,
        error,
        model.error === null && Loading(h, "Loading the linked vaults…"),
      )
    const { links, providers } = model.loaded
    if (providers.length === 0) return Setting(h, panel, Empty(h, "This throne can link no vault."))
    const input = (field: Field, label: string, placeholder: string, hint: string) =>
      FormRow(
        h,
        { label, for: h.id(`linked-${field}`) },
        h.div.class("flex min-w-0 flex-1 flex-col gap-1").children(
          h.input
            .id(h.id(`linked-${field}`))
            .class(fieldClass("max-w-field min-w-0 font-mono"))
            .attr("type", "text")
            .attr("spellcheck", "false")
            .attr("autocapitalize", "off")
            .attr("autocomplete", "off")
            .attr("placeholder", placeholder)
            .value(model[field])
            .on("input", ({ value }) => M.Edited({ field, value })),
          h.p.class("hint text-12 text-muted").children(hint),
        ),
      )
    return Setting(
      h,
      panel,
      error,
      links.length === 0
        ? Empty(h, "No vault linked.")
        : Table(h, {
            hook: "linked-vaults-list",
            label: "Linked vaults",
            rowHeader: true,
            stack: true,
            columns: [
              { label: "Vault" },
              { label: "Serves" },
              { label: "Sync" },
              { label: "Actions", hidden: true },
            ],
            rows: links.map((link) => ({
              key: link.id,
              cells: [
                h.span
                  .class("text-13 text-strong")
                  .children(`${link.providerLabel} ${where(link)}`),
                h.span.class("text-12 text-muted").children(serves(link)),
                standing(h, link),
                model.confirming === link.id
                  ? Confirm(h, {
                      question:
                        link.mode === "keys"
                          ? `Unlink ${where(link)}? Its secrets stay served, as references read from 1Password; the vault is untouched.`
                          : `Unlink ${where(link)}? Agents stop getting its logins; the vault is untouched.`,
                      yes: "Unlink",
                      confirm: M.ConfirmedUnlink({ id: link.id }),
                      no: "Keep",
                      cancel: M.ClickedKeep(),
                    })
                  : h.div.class("flex gap-3").children(
                      Button(h, {
                        kind: "link",
                        label: "Sync now",
                        ariaLabel: `Sync ${where(link)}`,
                      })
                        .attr("disabled", model.busy ? "" : undefined)
                        .on("click", M.ClickedSync({ id: link.id })),
                      Button(h, {
                        kind: "link",
                        label: "Unlink",
                        ariaLabel: `Unlink ${where(link)}`,
                      }).on("click", M.ClickedUnlink({ id: link.id })),
                    ),
              ],
            })),
          }),
      h.h3.class("text-13 text-strong").children(`Link a ${providers[0]!.label} vault`),
      Form(
        h,
        input("vault", "Vault", "titan", "Its name or id, as the service account sees it."),
        FormRow(
          h,
          { label: "Serve as", for: h.id("linked-mode") },
          h.select
            .class(fieldClass("max-w-field"))
            .id(h.id("linked-mode"))
            .value(model.mode)
            .on("change", ({ value }) =>
              M.PickedMode({ mode: value === "logins" ? "logins" : "keys" }),
            )
            .children(
              h.option.attr("value", "keys").children("Keys: each field a secret"),
              h.option.attr("value", "logins").children("Logins: usernames, passwords, codes"),
            ),
        ),
        input(
          "item",
          "Item",
          "Optional",
          "One item only, by its name or id. Empty: the whole vault.",
        ),
        model.mode === "keys" &&
          input("prefix", "Prefix", "Optional", "Put before every name, as in TITAN_STRIPE_KEY."),
      ),
      h.div.class("flex gap-3").children(
        Button(h, { kind: "primary", label: model.busy ? "Linking…" : "Link", pending: model.busy })
          .attr("disabled", model.vault.trim() === "" || model.busy ? "" : undefined)
          .on("click", M.Linked()),
      ),
    )
  },
})
