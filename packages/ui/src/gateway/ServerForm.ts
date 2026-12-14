import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { GatewayInput, GatewayView } from "@lasso/protocol"
import { Effect, Schema as S } from "effect"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow, Hint } from "../ui/FormRow.ts"
import { ErrorLine } from "../settings/parts.ts"
import { saveServer } from "./client.ts"

const Field = S.Literals([
  "id",
  "name",
  "description",
  "url",
  "clientId",
  "clientSecret",
  "authParams",
  "scopes",
  "bearer",
])
const Header = S.Struct({ name: S.String, value: S.String })
const emptyHeader = { name: "", value: "" }
const Draft = S.Struct({
  ...GatewayInput.fields,
  headers: S.Array(Header),
  clientId: S.String,
  clientSecret: S.String,
  bearer: S.String,
  authParams: S.String,
  scopes: S.String,
})
export function inputOf(d: typeof Draft.Type): GatewayInput {
  const { id, name, description, url, enabled, mode, auth } = d
  const headers = d.headers.filter((h) => h.name.trim() && h.value)
  return {
    id: id.trim(),
    name: name.trim(),
    description,
    url: url.trim(),
    enabled,
    mode,
    auth,
    ...(auth === "oauth" && d.clientId.trim()
      ? { clientId: d.clientId.trim(), ...(d.clientSecret ? { clientSecret: d.clientSecret } : {}) }
      : {}),
    ...(auth === "oauth" && d.authParams.trim()
      ? { authParams: Object.fromEntries(new URLSearchParams(d.authParams.trim())) }
      : {}),
    ...(auth === "oauth" && d.scopes.trim()
      ? {
          scopes: d.scopes
            .trim()
            .split(/[\s,]+/)
            .filter(Boolean),
        }
      : {}),
    ...(auth === "bearer" && d.bearer ? { bearer: d.bearer } : {}),
    ...(auth === "headers" && headers.length
      ? { headers: Object.fromEntries(headers.map((h) => [h.name.trim(), h.value])) }
      : {}),
  }
}
export const FormMessage = UiSchema.TaggedEnum({
  Edited: { field: Field, value: S.String },
  PickedAuth: { auth: Draft.fields.auth },
  PickedMode: { mode: Draft.fields.mode },
  ToggledEnabled: {},
  AddedHeader: {},
  RemovedHeader: { index: S.Number },
  EditedHeader: { index: S.Number, field: S.Literals(["name", "value"]), value: S.String },
  Submitted: {},
  ClickedCancel: {},
  Saved: {},
  Failed: { reason: S.String },
})
const M = FormMessage
const Events = UiSchema.TaggedEnum({ Saved: {}, Cancelled: {} })
export const SaveServer = Command.make(
  "gateway/SaveServer",
  { args: { input: GatewayInput } },
  ({ input }) =>
    Effect.promise(async () => {
      const result = await saveServer(input)
      return result.ok ? M.Saved() : M.Failed({ reason: result.reason })
    }),
)
const reference =
  "Typed values work anywhere. References like op://vault/item/field or env:NAME only work when you open lasso locally."
export const ServerForm = Html.component({
  name: "GatewayServerForm",
  props: S.Struct({ server: S.NullOr(GatewayView), ids: S.Array(S.String), callback: S.String }),
  model: S.Struct({ draft: Draft, error: S.String, saving: S.Boolean }),
  message: M,
  events: Events,
  restore: false,
}).make({
  init: ($) => {
    const s = $.props.server
    return $.set({
      draft: {
        id: s?.id ?? "",
        name: s?.name ?? "",
        description: s?.description ?? "",
        url: s?.url ?? "",
        mode: s?.mode ?? "shared",
        auth: s?.auth ?? "none",
        enabled: s?.enabled ?? true,
        clientId: s?.clientId ?? "",
        authParams: new URLSearchParams(s?.authParams ?? {}).toString(),
        scopes: s?.scopes?.join(" ") ?? "",
        clientSecret: "",
        bearer: "",
        headers: [emptyHeader],
      },
      error: "",
      saving: false,
    })
  },
  update: {
    Edited: ($, { field, value }) => $.evolve({ draft: (d) => ({ ...d, [field]: value }) }),
    PickedAuth: ($, { auth }) =>
      $.evolve({
        draft: (d) => ({ ...d, auth, bearer: "", clientSecret: "", headers: [emptyHeader] }),
      }),
    PickedMode: ($, { mode }) => $.evolve({ draft: (d) => ({ ...d, mode }) }),
    ToggledEnabled: ($) => $.evolve({ draft: (d) => ({ ...d, enabled: !d.enabled }) }),
    AddedHeader: ($) =>
      $.evolve({ draft: (d) => ({ ...d, headers: [...d.headers, emptyHeader] }) }),
    RemovedHeader: ($, { index }) =>
      $.evolve({ draft: (d) => ({ ...d, headers: d.headers.filter((_, i) => i !== index) }) }),
    EditedHeader: ($, { index, field, value }) =>
      $.evolve({
        draft: (d) => ({
          ...d,
          headers: d.headers.map((x, i) => (i === index ? { ...x, [field]: value } : x)),
        }),
      }),
    ClickedCancel: ($) => $.emit(Events.Cancelled()),
    Submitted: ($) => {
      if ($.model.saving) return $.model
      const d = $.model.draft,
        input = inputOf(d)
      if (!$.props.server && $.props.ids.includes(input.id))
        return $.evolve({ error: "That server ID is already in use." })
      if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(input.id) || !input.name || !input.url)
        return $.evolve({ error: "Enter a valid ID, name and server URL." })
      if (d.auth === "headers") {
        const names = d.headers.map((x) => x.name.trim().toLowerCase()).filter(Boolean)
        if (
          d.headers.some((x) => !!x.name.trim() !== !!x.value) ||
          new Set(names).size !== names.length
        )
          return $.evolve({ error: "Each header needs a unique name and a value." })
      }
      return $.evolve({ saving: true, error: "" }).run(SaveServer.make({ input }))
    },
    Saved: ($) => $.emit(Events.Saved()),
    Failed: ($, { reason }) => $.evolve({ error: reason, saving: false }),
  },
  view: (h, m) => {
    const d = m.draft,
      s = h.props.server
    const hasReference = [d.bearer, d.clientSecret, ...d.headers.map((x) => x.value)].some(
      (value) => /^(op:\/\/|env:)/.test(value.trim()),
    )
    const inlineError = hasReference && m.error && ErrorLine(h, m.error)
    const field = (key: typeof Field.Type, label: string, hint = "", secret = false) =>
      FormRow(
        h,
        { key, label, for: h.id(key) },
        h.input
          .id(h.id(key))
          .class(fieldClass("max-w-field"))
          .attr("type", secret ? "password" : "text")
          .attr("autocomplete", secret ? "new-password" : "off")
          .attr("autocapitalize", "off")
          .attr("spellcheck", "false")
          .disabled(key === "id" && !!s)
          .value(d[key])
          .on("input", ({ value }) => M.Edited({ field: key, value })),
        hint && Hint(h, hint),
        secret && inlineError,
      )
    const keep =
      s?.auth === d.auth && s.secretSet ? "Set. Leave blank to keep or enter a replacement. " : ""
    return h.form
      .class("flex min-w-0 flex-col gap-3")
      .attr("aria-label", s ? "Edit server" : "Add server")
      .on("submit", M.Submitted(), { preventDefault: true })
      .children(
        h.fieldset
          .class("min-w-0")
          .disabled(m.saving)
          .children(
            Form(
              h,
              field(
                "id",
                "Server ID",
                "Up to 63 lowercase letters, digits or hyphens. Start with a letter or digit.",
              ),
              field("name", "Name"),
              field("description", "Description"),
              field(
                "url",
                "Server URL",
                "Use HTTPS without credentials, query parameters or a fragment.",
              ),
              FormRow(
                h,
                { label: "Authentication", for: h.id("auth") },
                h.select
                  .class(fieldClass("max-w-field"))
                  .id(h.id("auth"))
                  .value(d.auth)
                  .on("change", ({ value }) =>
                    M.PickedAuth({ auth: S.decodeUnknownSync(Draft.fields.auth)(value) }),
                  )
                  .children(
                    Object.entries({
                      none: "None",
                      bearer: "Bearer token",
                      headers: "Headers",
                      oauth: "OAuth",
                    }).map(([key, label]) => h.option.key(key).attr("value", key).children(label)),
                  ),
              ),
              d.auth !== "none" &&
                FormRow(
                  h,
                  { label: "Credentials", for: h.id("mode") },
                  h.select
                    .class(fieldClass("max-w-field"))
                    .id(h.id("mode"))
                    .value(d.mode)
                    .on("change", ({ value }) =>
                      M.PickedMode({ mode: value === "shared" ? "shared" : "per_user" }),
                    )
                    .children(
                      h.option.attr("value", "shared").children("Shared"),
                      h.option.attr("value", "per_user").children("Per user"),
                    ),
                ),
              d.auth === "bearer" && field("bearer", "Bearer token", keep + reference, true),
              d.auth === "headers" &&
                FormRow(
                  h,
                  { label: "Headers" },
                  ...d.headers.map((item, index) =>
                    h.div
                      .key(String(index))
                      .class("flex w-full flex-wrap gap-2")
                      .children(
                        h.input
                          .class(fieldClass("flex-1 basis-32"))
                          .attr("aria-label", `Header name ${index + 1}`)
                          .attr("placeholder", "Header name")
                          .value(item.name)
                          .on("input", ({ value }) =>
                            M.EditedHeader({ index, field: "name", value }),
                          ),
                        h.input
                          .class(fieldClass("flex-1 basis-32"))
                          .attr("type", "password")
                          .attr("autocomplete", "new-password")
                          .attr("aria-label", `Header value ${index + 1}`)
                          .attr("placeholder", "Value")
                          .value(item.value)
                          .on("input", ({ value }) =>
                            M.EditedHeader({ index, field: "value", value }),
                          ),
                        d.headers.length > 1 &&
                          Button(h, {
                            kind: "link",
                            label: "Remove",
                            ariaLabel: `Remove header ${index + 1}`,
                          }).on("click", M.RemovedHeader({ index })),
                      ),
                  ),
                  Button(h, { label: "Add header" }).on("click", M.AddedHeader()),
                  Hint(h, keep + reference + " Replacing headers replaces the whole set."),
                  inlineError,
                ),
              d.auth === "oauth" &&
                field("clientId", "Client ID", "Leave blank for automatic client registration."),
              d.auth === "oauth" &&
                !!d.clientId.trim() &&
                field(
                  "clientSecret",
                  "Client secret",
                  (s?.clientSecretSet
                    ? "Set. Leave blank to keep or type a replacement."
                    : "Optional for public clients.") +
                    " " +
                    reference,
                  true,
                ),
              d.auth === "oauth" &&
                field(
                  "authParams",
                  "Extra authorization parameters",
                  "Public query parameters, e.g. access_type=offline&prompt=consent. Never enter secrets.",
                ),
              d.auth === "oauth" && field("scopes", "Scopes", "Optional, separated by spaces."),
              d.auth === "oauth" &&
                FormRow(
                  h,
                  { label: "Redirect URI" },
                  h.code.class("select-all text-12 wrap-anywhere").children(h.props.callback),
                ),
              FormRow(
                h,
                { label: "Status" },
                h.label
                  .class("flex items-center gap-2 text-13")
                  .children(
                    h.input
                      .attr("type", "checkbox")
                      .class("accent-accent")
                      .checked(d.enabled)
                      .on("change", M.ToggledEnabled()),
                    "Enabled",
                  ),
              ),
            ),
          ),
        s &&
          h.p
            .class("text-12 text-muted")
            .children(
              "Changing the URL, authentication, credential mode, OAuth client or scopes clears saved credentials for all users.",
            ),
        !hasReference && m.error && ErrorLine(h, m.error),
        h.div
          .class("flex gap-2")
          .children(
            Button(h, { kind: "primary", type: "submit", label: "Save server", pending: m.saving }),
            Button(h, { kind: "quiet", label: "Cancel" })
              .disabled(m.saving)
              .on("click", M.ClickedCancel()),
          ),
      )
  },
})
