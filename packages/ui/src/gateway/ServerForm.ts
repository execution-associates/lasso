import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { GatewayInput, GatewayView } from "@throne/protocol"
import { Effect, Schema as S } from "effect"
import { Button } from "../ui/Button.ts"
import { areaClass, fieldClass } from "../ui/Field.ts"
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
  "command",
  "args",
  "env",
  "secrets",
  "cwd",
  "host",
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
  transport: S.Literals(["http", "stdio"]),
  url: S.String,
  command: S.String,
  /** One argument a line. */
  args: S.String,
  /** NAME=value a line. */
  env: S.String,
  /** Names from Settings › Connections › Secrets, separated by spaces or commas. */
  secrets: S.String,
  cwd: S.String,
  host: S.String,
})
const lines = (text: string) => text.split("\n").filter((line) => line.trim())
export function inputOf(d: typeof Draft.Type): GatewayInput {
  const { id, name, description, url, enabled, mode, auth } = d
  if (d.transport === "stdio") {
    const args = lines(d.args)
    const env = Object.fromEntries(
      lines(d.env).map((line) => {
        const at = line.indexOf("=")
        return at < 0 ? [line.trim(), ""] : [line.slice(0, at).trim(), line.slice(at + 1)]
      }),
    )
    const secrets = d.secrets.split(/[\s,]+/).filter(Boolean)
    return {
      id: id.trim(),
      name: name.trim(),
      description,
      enabled,
      mode: "shared",
      auth: "none",
      transport: "stdio",
      command: d.command.trim(),
      ...(args.length ? { args } : {}),
      ...(Object.keys(env).length ? { env } : {}),
      ...(secrets.length ? { secrets } : {}),
      ...(d.cwd.trim() ? { cwd: d.cwd.trim() } : {}),
      ...(d.host.trim() ? { host: d.host.trim() } : {}),
    }
  }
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
  PickedTransport: { transport: Draft.fields.transport },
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
  "Typed values work anywhere. References like op://vault/item/field or env:NAME only work when you open throne locally."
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
        transport: s?.transport ?? "http",
        command: s?.command ?? "",
        args: (s?.args ?? []).join("\n"),
        env: Object.entries(s?.env ?? {})
          .map(([k, v]) => `${k}=${v}`)
          .join("\n"),
        secrets: (s?.secrets ?? []).join(" "),
        cwd: s?.cwd ?? "",
        host: s?.host ?? "",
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
    PickedTransport: ($, { transport }) =>
      $.evolve({
        draft: (d) =>
          transport === "stdio"
            ? { ...d, transport, auth: "none", mode: "shared", bearer: "", clientSecret: "" }
            : { ...d, transport },
      }),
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
      if (
        !/^[a-z0-9][a-z0-9-]{0,62}$/.test(input.id) ||
        !input.name ||
        (d.transport === "stdio" ? !input.command : !input.url)
      )
        return $.evolve({
          error:
            d.transport === "stdio"
              ? "Enter a valid ID, name and command."
              : "Enter a valid ID, name and server URL.",
        })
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
    const area = (key: "args" | "env", label: string, hint: string, placeholder: string) =>
      FormRow(
        h,
        { key, label, for: h.id(key) },
        h.textarea
          .id(h.id(key))
          .class(areaClass("max-w-field font-mono"))
          .attr("rows", "3")
          .attr("spellcheck", "false")
          .attr("placeholder", placeholder)
          .value(d[key])
          .on("input", ({ value }) => M.Edited({ field: key, value })),
        Hint(h, hint),
      )
    const stdio = d.transport === "stdio"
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
              FormRow(
                h,
                { label: "Runs as", for: h.id("transport") },
                h.select
                  .class(fieldClass("max-w-field"))
                  .id(h.id("transport"))
                  .value(d.transport)
                  .on("change", ({ value }) =>
                    M.PickedTransport({ transport: value === "stdio" ? "stdio" : "http" }),
                  )
                  .children(
                    h.option.attr("value", "http").children("A URL (HTTP)"),
                    h.option.attr("value", "stdio").children("A command (stdio)"),
                  ),
              ),
              !stdio &&
                field(
                  "url",
                  "Server URL",
                  "Use HTTPS without credentials, query parameters or a fragment.",
                ),
              stdio &&
                field(
                  "command",
                  "Command",
                  "The program to run, for example uvx or /usr/bin/python3. Throne starts it on first use and again if it exits. It writes MCP on stdout and logs on stderr.",
                ),
              stdio &&
                area("args", "Arguments", "One argument a line.", "server.py\n--transport\nstdio"),
              stdio &&
                area(
                  "env",
                  "Environment",
                  "NAME=value, one a line. Plain values only: put secrets in Secrets.",
                  "LOG_LEVEL=info",
                ),
              stdio &&
                field(
                  "secrets",
                  "Secrets",
                  "Names from Settings › Connections › Secrets, separated by spaces. Each one reaches the command as the variable of that name.",
                ),
              stdio && field("cwd", "Working folder", "An absolute path. Blank: the home folder."),
              stdio &&
                field(
                  "host",
                  "Machine",
                  "A machine throne reaches, to run the command there. Blank: this machine.",
                ),
              !stdio &&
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
                      }).map(([key, label]) =>
                        h.option.key(key).attr("value", key).children(label),
                      ),
                    ),
                ),
              !stdio &&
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
