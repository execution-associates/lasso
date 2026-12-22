import { Command, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow } from "../ui/FormRow.ts"
import { Loading } from "../ui/Loading.ts"
import { ClaudeApi, loadClaudeApi, saveClaudeApi } from "./client.ts"
import { OpenRow, Setting, unread } from "./Setting.ts"

export const ClaudeApiPanelMessage = UiSchema.TaggedEnum({
  Loaded: { api: ClaudeApi },
  FailedLoad: { reason: Schema.String, absent: Schema.Boolean },
  Edited: {
    field: Schema.Literals(["key", "adminKey", "grantUsd", "cycleDay"]),
    value: Schema.String,
  },
  Saved: {},
  SucceededSave: { api: ClaudeApi },
  FailedSave: { reason: Schema.String },
})
export type ClaudeApiPanelMessage = typeof ClaudeApiPanelMessage.Type
const M = ClaudeApiPanelMessage

export const ClaudeApiPanelEvents = UiSchema.TaggedEnum({
  Noticed: { text: Schema.String },
})

export const LoadClaudeApi = Command.make("settings/LoadClaudeApi", {}, () =>
  Effect.promise(async () => {
    const answer = await loadClaudeApi()
    return answer.ok
      ? M.Loaded({ api: answer.value })
      : M.FailedLoad({ reason: answer.reason, absent: answer.absent })
  }),
)

export const SaveClaudeApi = Command.make(
  "settings/SaveClaudeApi",
  {
    args: {
      key: Schema.String,
      adminKey: Schema.String,
      grantUsd: Schema.Number,
      cycleDay: Schema.Number,
    },
    mode: "queue",
  },
  (change) =>
    Effect.promise(async () => {
      const answer = await saveClaudeApi(change)
      return answer.ok
        ? M.SucceededSave({ api: answer.value })
        : M.FailedSave({ reason: answer.reason })
    }),
)

const Draft = Schema.Struct({
  key: Schema.String,
  adminKey: Schema.String,
  grantUsd: Schema.String,
  cycleDay: Schema.String,
})
const draftOf = (api: ClaudeApi) => ({
  key: api.key,
  adminKey: api.adminKey,
  grantUsd: String(api.grantUsd),
  cycleDay: String(api.cycleDay),
})

/**
 * Settings › Models › Claude API: the key agents on the Agent SDK bill, from the
 * Console organization linked to the plan (its monthly API credits), and the
 * grant the footer counts down, and the Admin key that reads the spend it counts. A reference only: lasso resolves it at launch.
 */
export const ClaudeApiPanel = Html.component({
  name: "ClaudeApiPanel",
  props: Schema.Struct({ open: OpenRow }),
  model: Schema.Struct({
    api: Schema.NullOr(ClaudeApi),
    draft: Draft,
    absent: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    /** A Save on its way. */
    saving: Schema.Boolean,
  }),
  message: ClaudeApiPanelMessage,
  events: ClaudeApiPanelEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      api: null,
      draft: { key: "", adminKey: "", grantUsd: "200", cycleDay: "3" },
      absent: false,
      error: null,
      saving: false,
    }).run(LoadClaudeApi.make()),
  update: {
    Loaded: ($, { api }) => $.evolve({ api, draft: draftOf(api), error: null }),
    FailedLoad: ($, { reason, absent }) => $.evolve({ absent, error: absent ? null : reason }),
    Edited: ($, { field, value }) => $.evolve({ draft: (draft) => ({ ...draft, [field]: value }) }),
    Saved: ($) => {
      const { key, adminKey, grantUsd, cycleDay } = $.model.draft
      const grant = Number(grantUsd)
      const day = Number(cycleDay)
      if (!Number.isFinite(grant) || grant < 0)
        return $.evolve({ error: "The grant is a dollar amount." })
      if (!Number.isInteger(day) || day < 1 || day > 28)
        return $.evolve({ error: "The renewal day is a day of the month, 1 to 28." })
      if ($.model.saving) return $.model
      return $.evolve({ error: null, saving: true }).run(
        SaveClaudeApi.make({
          key: key.trim(),
          adminKey: adminKey.trim(),
          grantUsd: grant,
          cycleDay: day,
        }),
      )
    },
    SucceededSave: ($, { api }) =>
      $.evolve({ api, draft: draftOf(api), saving: false }).emit(
        ClaudeApiPanelEvents.Noticed({ text: "Saved the Claude API settings." }),
      ),
    FailedSave: ($, { reason }) => $.evolve({ error: reason, saving: false }),
  },
  view: (h, model) => {
    const panel = {
      section: "models" as const,
      row: "claude-api",
      open: h.props.open,
      summary: model.absent
        ? "Not available"
        : model.api === null
          ? unread(model.error)
          : model.api.key === ""
            ? "Not set up"
            : `Key set, $${model.api.grantUsd} a month`,
      title: "Claude API",
      hook: "claude-api",
      description:
        "Agents on your plan's monthly API credits (AI agent: Claude (API credits)) bill this key, never your Claude Code login.",
    }
    const error =
      model.error !== null &&
      h.p.class("hint text-12 text-bad").attr("role", "alert").children(model.error)
    if (model.absent)
      return Setting(
        h,
        panel,
        h.p.class("empty text-13 text-muted").children("Not available on this lasso."),
      )
    if (model.api === null)
      return Setting(
        h,
        panel,
        error,
        model.error === null && Loading(h, "Loading the API credits…"),
      )
    const draft = model.draft
    const changed =
      draft.key !== model.api.key ||
      draft.adminKey !== model.api.adminKey ||
      draft.grantUsd !== String(model.api.grantUsd) ||
      draft.cycleDay !== String(model.api.cycleDay)
    const input = (
      field: "key" | "adminKey" | "grantUsd" | "cycleDay",
      placeholder: string,
      mono: boolean,
    ) =>
      h.input
        .id(h.id(`claude-api-${field}`))
        .class(
          fieldClass(mono ? "max-w-field min-w-0 flex-1 font-mono" : "max-w-field min-w-0 flex-1"),
        )
        .attr("type", "text")
        .attr("spellcheck", "false")
        .attr("autocomplete", "off")
        .attr("placeholder", placeholder)
        .value(draft[field])
        .on("input", ({ value }) => M.Edited({ field, value }))
    return Setting(
      h,
      panel,
      error,
      Form(
        h,
        FormRow(
          h,
          { label: "API key", for: h.id("claude-api-key") },
          h.div
            .class("flex min-w-0 flex-1 flex-col gap-1")
            .children(
              input("key", "op://vault/item/field", true),
              h.p
                .class("hint text-12 text-muted")
                .children(
                  "A 1Password reference (op://vault/item/field) or an environment variable's name, to a key of the Console organization linked on claude.ai (Settings › Billing › API credits). The key itself is never stored.",
                ),
            ),
        ),
        FormRow(
          h,
          { label: "Admin API key", for: h.id("claude-api-adminKey") },
          h.div
            .class("flex min-w-0 flex-1 flex-col gap-1")
            .children(
              input("adminKey", "op://vault/item/field", true),
              h.p
                .class("hint text-12 text-muted")
                .children(
                  "A reference, like the API key's, to an Admin API key (sk-ant-admin…) of the same organization. Lasso reads the organization's spend with it, so the footer counts every key's use, not only its own agents'. Optional.",
                ),
            ),
        ),
        FormRow(
          h,
          { label: "Monthly grant", for: h.id("claude-api-grantUsd") },
          h.div
            .class("flex min-w-0 flex-1 flex-col gap-1")
            .children(
              input("grantUsd", "200", false),
              h.p
                .class("hint text-12 text-muted")
                .children("In dollars: Ultra 200, Max 100. The footer counts it down."),
            ),
        ),
        FormRow(
          h,
          { label: "Renews on day", for: h.id("claude-api-cycleDay") },
          h.div
            .class("flex min-w-0 flex-1 flex-col gap-1")
            .children(
              input("cycleDay", "3", false),
              h.p
                .class("hint text-12 text-muted")
                .children("The day of the month (UTC) the credits renew and the unspent expire."),
            ),
        ),
      ),
      h.div.class("flex gap-2").children(
        Button(h, {
          kind: "primary",
          label: model.saving ? "Saving…" : "Save",
          pending: model.saving,
        })
          .attr("disabled", changed && !model.saving ? undefined : "")
          .on("click", M.Saved()),
      ),
    )
  },
})
