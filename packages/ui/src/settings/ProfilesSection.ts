import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Profile, Provider } from "@throne/protocol"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import { Button } from "../ui/Button.ts"
import { Skeleton } from "../ui/Loading.ts"
import { fieldClass } from "../ui/Field.ts"
import { FormRow, Hint } from "../ui/FormRow.ts"
import { ModelPicker } from "../ui/ModelPicker.ts"
import { Segmented } from "../ui/Segmented.ts"
import { Table, Trunc } from "../ui/Table.ts"
import { SettingsSectionEvents } from "./events.ts"
import { Confirm, ErrorLine } from "./parts.ts"
import { count, OpenRow, Setting, unread } from "./Setting.ts"

/** Where a profile's sessions are sent: throne's gateway, Claude Code's own, or a URL. */
type Endpoint = "throne" | "claude" | "url"

const endpointOf = (baseUrl: string): Endpoint =>
  baseUrl === "throne" ? "throne" : baseUrl === "" ? "claude" : "url"

const Slot = Schema.Literals([
  "name",
  "url",
  "model",
  "opus",
  "sonnet",
  "haiku",
  "subagent",
  "tokenInput",
])

const Draft = Schema.Struct({
  name: Schema.String,
  endpoint: Schema.Literals(["throne", "claude", "url"]),
  url: Schema.String,
  model: Schema.String,
  opus: Schema.String,
  sonnet: Schema.String,
  haiku: Schema.String,
  subagent: Schema.String,
  authToken: Schema.String,
  authTokenSet: Schema.Boolean,
  tokenInput: Schema.String,
  /** More variables, a row each. */
  env: Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.String })),
})
type Draft = typeof Draft.Type

export const ProfilesSectionMessage = UiSchema.TaggedEnum({
  SucceededList: { profiles: Schema.Array(Profile) },
  FailedList: { reason: Schema.String },
  ClickedAdd: {},
  ClickedEdit: { name: Schema.String },
  ClickedCancel: {},
  PickedEndpoint: { endpoint: Schema.Literals(["throne", "claude", "url"]) },
  Edited: { slot: Slot, value: Schema.String },
  RemovedToken: {},
  EditedEnv: { index: Schema.Number, key: Schema.String, value: Schema.String },
  ClickedAddEnv: {},
  ClickedRemoveEnv: { index: Schema.Number },
  Submitted: {},
  SucceededSave: { name: Schema.String },
  Failed: { reason: Schema.String },
  ClickedDelete: { name: Schema.String },
  ClickedKeep: {},
  ClickedConfirmDelete: { name: Schema.String },
  SucceededDelete: { name: Schema.String },
})
const M = ProfilesSectionMessage

const decodeList = Schema.decodeUnknownSync(Schema.Struct({ profiles: Schema.Array(Profile) }))

export const ListProfiles = Command.make("settings/ListProfiles", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/profiles")
    if (!answer.ok) return M.FailedList({ reason: answer.reason })
    try {
      return M.SucceededList({ profiles: decodeList(answer.body).profiles })
    } catch {
      return M.FailedList({ reason: "throne's answer made no sense" })
    }
  }),
)

// An untouched credential never takes a round trip, even when it's a reference.
const tokenChange = (draft: Draft) => {
  const token = draft.tokenInput.trim()
  if (!token) return draft.authTokenSet || draft.authToken ? {} : { authToken: "" }
  return token.startsWith("op://") || token.startsWith("env:")
    ? { authToken: token }
    : { authTokenValue: token }
}

export const bodyOf = (draft: Draft) => ({
  baseUrl:
    draft.endpoint === "throne" ? "throne" : draft.endpoint === "claude" ? "" : draft.url.trim(),
  model: draft.model.trim(),
  opus: draft.opus.trim(),
  sonnet: draft.sonnet.trim(),
  haiku: draft.haiku.trim(),
  subagent: draft.subagent.trim(),
  ...tokenChange(draft),
  env: Object.fromEntries(
    draft.env.map((one) => [one.key.trim(), one.value] as const).filter(([key]) => key !== ""),
  ),
})

export const SaveProfile = Command.make(
  "settings/SaveProfile",
  { args: { draft: Draft } },
  ({ draft }) =>
    Effect.promise(async () => {
      const name = draft.name.trim()
      const answer = await request(
        "PUT",
        `/api/profiles/${encodeURIComponent(name)}`,
        bodyOf(draft),
      )
      return answer.ok ? M.SucceededSave({ name }) : M.Failed({ reason: answer.reason })
    }),
)

export const DeleteProfile = Command.make(
  "settings/DeleteProfile",
  { args: { name: Schema.String } },
  ({ name }) =>
    Effect.promise(async () => {
      const answer = await request("DELETE", `/api/profiles/${encodeURIComponent(name)}`)
      return answer.ok ? M.SucceededDelete({ name }) : M.Failed({ reason: answer.reason })
    }),
)

const blank: Draft = {
  name: "",
  endpoint: "throne",
  url: "",
  model: "",
  opus: "",
  sonnet: "",
  haiku: "",
  subagent: "",
  authToken: "",
  authTokenSet: false,
  tokenInput: "",
  env: [],
}

const draftOf = (profile: Profile): Draft => ({
  name: profile.name,
  endpoint: endpointOf(profile.baseUrl),
  url: endpointOf(profile.baseUrl) === "url" ? profile.baseUrl : "",
  model: profile.model,
  opus: profile.opus,
  sonnet: profile.sonnet,
  haiku: profile.haiku,
  subagent: profile.subagent,
  authToken: profile.authToken,
  authTokenSet: profile.authTokenSet === true,
  tokenInput: "",
  env: Object.entries(profile.env).map(([key, value]) => ({ key, value })),
})

/** Where a profile sends its sessions, in words. */
export const endpointText = (baseUrl: string): string =>
  baseUrl === "throne" ? "throne's gateway" : baseUrl === "" ? "Claude Code's own" : baseUrl

const ProfilesSectionModel = Schema.Struct({
  profiles: Schema.NullOr(Schema.Array(Profile)),
  error: Schema.NullOr(Schema.String),
  /** The form: "new", or the name being edited; null when closed. */
  editing: Schema.NullOr(Schema.String),
  draft: Draft,
  busy: Schema.Boolean,
  confirming: Schema.NullOr(Schema.String),
})

/**
 * Settings › Agents › Profiles: named sets of environment variables for agents and
 * bots that should not run on the person's Claude Code subscription: where
 * their sessions go (throne's gateway, Claude Code's own endpoint, or a URL),
 * the model each alias asks for, an optional token, and more variables.
 */
export const ProfilesSection = Html.component({
  name: "ProfilesSection",
  props: Schema.Struct({ open: OpenRow, providers: Schema.Array(Provider) }),
  model: ProfilesSectionModel,
  message: ProfilesSectionMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      profiles: null,
      error: null,
      editing: null,
      draft: blank,
      busy: false,
      confirming: null,
    }).run(ListProfiles.make()),
  update: {
    SucceededList: ($, { profiles }) => $.evolve({ profiles }),
    FailedList: ($, { reason }) => $.evolve({ error: reason }),
    ClickedAdd: ($) => $.evolve({ editing: "new", draft: blank, error: null }),
    ClickedEdit: ($, { name }) => {
      const profile = $.model.profiles?.find((one) => one.name === name)
      return profile ? $.evolve({ editing: name, draft: draftOf(profile), error: null }) : $.model
    },
    ClickedCancel: ($) => $.evolve({ editing: null, draft: blank }),
    RemovedToken: ($) =>
      $.evolve({
        draft: (draft) => ({ ...draft, authToken: "", authTokenSet: false, tokenInput: "" }),
      }),
    PickedEndpoint: ($, { endpoint }) => $.evolve({ draft: (draft) => ({ ...draft, endpoint }) }),
    Edited: ($, { slot, value }) => $.evolve({ draft: (draft) => ({ ...draft, [slot]: value }) }),
    EditedEnv: ($, { index, key, value }) =>
      $.evolve({
        draft: (draft) => ({
          ...draft,
          env: draft.env.map((one, at) => (at === index ? { key, value } : one)),
        }),
      }),
    ClickedAddEnv: ($) =>
      $.evolve({ draft: (draft) => ({ ...draft, env: [...draft.env, { key: "", value: "" }] }) }),
    ClickedRemoveEnv: ($, { index }) =>
      $.evolve({
        draft: (draft) => ({ ...draft, env: draft.env.filter((_, at) => at !== index) }),
      }),
    Submitted: ($) => {
      const { draft, busy, editing } = $.model
      if (busy || editing === null) return $.model
      if (draft.name.trim() === "") return $.evolve({ error: "Give the profile a name." })
      if (draft.endpoint === "throne" && draft.model.trim() === "")
        return $.evolve({ error: "On throne's gateway a profile needs its main model." })
      if (draft.endpoint === "url" && !/^https?:\/\//.test(draft.url.trim()))
        return $.evolve({ error: "The endpoint is an http:// or https:// address." })
      return $.evolve({ busy: true, error: null }).run(SaveProfile.make({ draft }))
    },
    SucceededSave: ($, { name }) =>
      $.evolve({ busy: false, editing: null, draft: blank })
        .run(ListProfiles.make())
        .emit(
          SettingsSectionEvents.Changed({ what: "models" }),
          SettingsSectionEvents.Noticed({ text: `Saved ${name}` }),
        ),
    Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
    ClickedDelete: ($, { name }) => $.evolve({ confirming: name }),
    ClickedKeep: ($) => $.evolve({ confirming: null }),
    ClickedConfirmDelete: ($, { name }) =>
      $.evolve({ confirming: null, error: null }).run(DeleteProfile.make({ name })),
    SucceededDelete: ($, { name }) =>
      $.run(ListProfiles.make()).emit(
        SettingsSectionEvents.Changed({ what: "models" }),
        SettingsSectionEvents.Noticed({ text: `Removed ${name}` }),
      ),
  },
  view: (h, model) => {
    const { draft } = model
    const gateway = draft.endpoint === "throne"
    const hasToken = draft.authTokenSet || draft.authToken !== ""
    const field = (key: "name" | "url", label: string, placeholder: string) =>
      FormRow(
        h,
        { label, for: h.id(key), key },
        h.input
          .id(h.id(key))
          .class(fieldClass("font-mono"))
          .attr("autocomplete", "off")
          .attr("spellcheck", "false")
          .attr("placeholder", placeholder)
          .value(draft[key])
          .on("input", ({ value }) => M.Edited({ slot: key, value })),
      )
    const slot = (key: "model" | "opus" | "sonnet" | "haiku" | "subagent", label: string) =>
      FormRow(
        h,
        { label, for: h.id(key), key },
        ModelPicker(h, {
          key,
          props: {
            id: h.id(key),
            label,
            value: draft[key],
            source: {
              kind: "claude",
              scope: draft.endpoint === "throne" ? "gateway" : draft.endpoint,
              providers: h.props.providers,
              description: gateway
                ? "Choose a model from throne’s gateway or enter a provider/model ID."
                : draft.endpoint === "url"
                  ? "Enter the model ID your endpoint accepts."
                  : "Choose an alias or enter a Claude model ID.",
              empty: gateway
                ? key === "model"
                  ? "Choose a model"
                  : "Use main model"
                : "Claude Code default",
            },
          },
          onEmit: { Chose: ({ value }) => M.Edited({ slot: key, value }) },
        }),
        gateway &&
          key === "model" &&
          Hint(h, "Required. Other slots use this model unless you override them."),
      )
    const form =
      model.editing !== null &&
      h.form
        .class("profile-form flex flex-col gap-3 border-t border-line pt-4")
        .attr("aria-label", model.editing === "new" ? "Add a profile" : `Edit ${draft.name}`)
        .on("submit", M.Submitted(), { preventDefault: true })
        .children(
          model.editing === "new"
            ? field("name", "Name", "cyber")
            : h.p.class("text-13 text-strong").children(`Editing ${draft.name}`),
          FormRow(
            h,
            { label: "Endpoint", key: "endpoint" },
            Segmented(h, {
              label: "Endpoint",
              items: [
                {
                  label: "throne's gateway",
                  on: gateway,
                  message: M.PickedEndpoint({ endpoint: "throne" }),
                  key: "throne",
                },
                {
                  label: "Claude Code's own",
                  on: draft.endpoint === "claude",
                  message: M.PickedEndpoint({ endpoint: "claude" }),
                  key: "claude",
                },
                {
                  label: "URL",
                  on: draft.endpoint === "url",
                  message: M.PickedEndpoint({ endpoint: "url" }),
                  key: "url",
                },
              ],
            }),
            Hint(
              h,
              gateway
                ? "Models as provider/model, served by throne's gateway (Settings › Models)."
                : draft.endpoint === "claude"
                  ? "Claude Code's own endpoint, with its models remapped."
                  : "An Anthropic-compatible endpoint.",
            ),
          ),
          draft.endpoint === "url" && field("url", "URL", "https://api.example.com"),
          slot("model", "Main model"),
          slot("opus", "Opus"),
          slot("sonnet", "Sonnet"),
          slot("haiku", "Haiku"),
          slot("subagent", "Subagent"),
          FormRow(
            h,
            { label: "Auth token", for: h.id("token"), key: "token" },
            hasToken &&
              h.div.class("flex w-full min-w-0 items-center justify-between gap-2").children(
                h.span
                  .class("min-w-0 truncate-1 text-12")
                  .attr("title", draft.authToken)
                  .children(draft.authToken || "Token saved"),
                Button(h, { kind: "link", label: "Remove token" }).on("click", M.RemovedToken()),
              ),
            h.input
              .id(h.id("token"))
              .class(fieldClass("font-mono"))
              .attr("type", "password")
              .attr("autocomplete", "new-password")
              .attr("autocapitalize", "off")
              .attr("spellcheck", "false")
              .attr(
                "placeholder",
                hasToken ? "Leave blank to keep it" : "Token or op://vault/item/field",
              )
              .value(draft.tokenInput)
              .on("input", ({ value }) => M.Edited({ slot: "tokenInput", value })),
            Hint(
              h,
              "Use a 1Password reference (op://vault/item/field) or paste a token. Throne stores pasted tokens unencrypted in its local database.",
              gateway && " The gateway doesn’t need a token.",
              draft.authToken.startsWith("env:") &&
                " This existing reference reads from the throne server’s environment.",
            ),
          ),
          FormRow(
            h,
            { label: "More variables", key: "env" },
            h.div.class("profile-env flex w-full flex-col gap-2").children(
              draft.env.map((one, index) =>
                h.div
                  .key(String(index))
                  .class("flex items-center gap-2")
                  .children(
                    h.input
                      .class(fieldClass("w-1/3 font-mono"))
                      .attr("aria-label", `Variable ${index + 1} name`)
                      .attr("placeholder", "NAME")
                      .attr("spellcheck", "false")
                      .value(one.key)
                      .on("input", ({ value }) =>
                        M.EditedEnv({ index, key: value, value: one.value }),
                      ),
                    h.input
                      .class(fieldClass("flex-1 font-mono"))
                      .attr("aria-label", `Variable ${index + 1} value`)
                      .attr("spellcheck", "false")
                      .value(one.value)
                      .on("input", ({ value }) => M.EditedEnv({ index, key: one.key, value })),
                    Button(h, {
                      kind: "link",
                      label: "Remove",
                      ariaLabel: `Remove variable ${index + 1}`,
                    }).on("click", M.ClickedRemoveEnv({ index })),
                  ),
              ),
              h.div.children(
                Button(h, { kind: "quiet", label: "Add a variable" }).on(
                  "click",
                  M.ClickedAddEnv(),
                ),
              ),
            ),
          ),
          h.div.class("flex flex-wrap gap-2").children(
            Button(h, {
              kind: "primary",
              type: "submit",
              pending: model.busy,
              label: model.busy ? "Saving…" : model.editing === "new" ? "Add profile" : "Save",
            }),
            Button(h, { kind: "quiet", label: "Cancel" }).on("click", M.ClickedCancel()),
          ),
        )
    const profiles = model.profiles ?? []
    return Setting(
      h,
      {
        section: "agents",
        row: "profiles",
        open: h.props.open,
        summary: model.profiles === null ? unread(model.error) : count(profiles.length, "profile"),
        title: "Profiles",
        hook: "profiles",
        description:
          "Save an endpoint and model choices to reuse when starting Claude Code agents or bots.",
        actions:
          model.editing === null
            ? [Button(h, { label: "Add a profile" }).on("click", M.ClickedAdd())]
            : [],
      },
      model.error !== null && ErrorLine(h, model.error),
      model.profiles === null && model.error === null
        ? Skeleton(h, { label: "Loading the profiles…", rows: 2 })
        : Table(h, {
            hook: "profiles",
            label: "Profiles",
            stack: true,
            rowHeader: true,
            columns: [
              { label: "Name" },
              { label: "Endpoint" },
              { label: "Main model" },
              { label: "Actions", hidden: true },
            ],
            rows: [
              {
                key: "none",
                cells: [
                  h.span.class("text-13 font-medium text-strong").children("None"),
                  Trunc(h, "Claude Code unless you pick a gateway model", "text-13"),
                  Trunc(h, "Claude Code's own", "text-13 text-muted"),
                  h.span
                    .class("text-12 text-muted")
                    .children("Every agent and bot, unless it names one"),
                ],
              },
              ...profiles.map((profile) => ({
                key: profile.name,
                cells: [
                  h.span.class("font-mono text-13 text-strong").children(profile.name),
                  Trunc(h, endpointText(profile.baseUrl), "text-13"),
                  Trunc(h, profile.model || "as Claude Code has it", "font-mono text-12"),
                  model.confirming === profile.name
                    ? Confirm(h, {
                        question: `Remove ${profile.name}? Bots that name it run plain claude.`,
                        yes: "Remove",
                        confirm: M.ClickedConfirmDelete({ name: profile.name }),
                        no: "Keep",
                        cancel: M.ClickedKeep(),
                      })
                    : h.span.class("flex items-center gap-3").children(
                        Button(h, {
                          kind: "link",
                          label: "Edit",
                          ariaLabel: `Edit ${profile.name}`,
                        }).on("click", M.ClickedEdit({ name: profile.name })),
                        Button(h, {
                          kind: "link",
                          label: "Remove",
                          ariaLabel: `Remove ${profile.name}`,
                        }).on("click", M.ClickedDelete({ name: profile.name })),
                      ),
                ],
              })),
            ],
          }),
      form,
    )
  },
})
