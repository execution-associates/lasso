import { Command, Component, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { request } from "../../api.ts"
import {
  added,
  ChainKind,
  chainHint,
  chainKinds,
  chainLabel,
  draftOf,
  knownModels,
  ModelsDraft,
  moved,
  type ProfileDraft,
  profileNameProblem,
  settingsOf,
} from "../../domain/models.ts"

const AgentField = Schema.Literals(["name", "model", "description"])

/** Which chain of which profile, and for a row, which place in it. */
const chainFields = { profile: Schema.String, chain: ChainKind }
const rowFields = { ...chainFields, index: Schema.Number }

export const ModelsPageMessage = UiSchema.TaggedEnum({
  SucceededLoadModels: { draft: ModelsDraft },
  FailedLoadModels: { reason: Schema.String },
  PickedActive: { value: Schema.String },
  UpdatedGateway: { value: Schema.String },
  UpdatedModelToAdd: { ...chainFields, value: Schema.String },
  SubmittedModel: chainFields,
  ClickedMoveUp: rowFields,
  ClickedMoveDown: rowFields,
  PressedMoveKey: { ...rowFields, key: Schema.Literals(["ArrowUp", "ArrowDown"]) },
  ClickedRemoveModel: rowFields,
  UpdatedProfileName: { value: Schema.String },
  SubmittedProfile: {},
  ClickedDeleteProfile: { name: Schema.String },
  ClickedKeepProfile: {},
  ClickedConfirmDeleteProfile: { name: Schema.String },
  ClickedAddAgent: {},
  ClickedRemoveAgent: { index: Schema.Number },
  UpdatedAgent: { index: Schema.Number, field: AgentField, value: Schema.String },
  ClickedSave: {},
  SucceededSaveModels: { draft: ModelsDraft },
  FailedSaveModels: { reason: Schema.String },
})

export const LoadModels = Command.make("models/LoadModels", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/models")
    if (!answer.ok) return ModelsPageMessage.FailedLoadModels({ reason: answer.reason })
    try {
      return ModelsPageMessage.SucceededLoadModels({ draft: draftOf(answer.body) })
    } catch {
      return ModelsPageMessage.FailedLoadModels({ reason: "lasso's answer made no sense" })
    }
  }),
)

/** Sends the whole of the settings; the server's answer is what it kept. */
export const SaveModels = Command.make(
  "models/SaveModels",
  { args: { draft: ModelsDraft } },
  ({ draft }) =>
    Effect.promise(async () => {
      const answer = await request("PUT", "/api/models", settingsOf(draft))
      if (!answer.ok) return ModelsPageMessage.FailedSaveModels({ reason: answer.reason })
      try {
        return ModelsPageMessage.SucceededSaveModels({ draft: draftOf(answer.body) })
      } catch {
        return ModelsPageMessage.FailedSaveModels({ reason: "lasso's answer made no sense" })
      }
    }),
)

const chainKey = (profile: string, chain: ChainKind) => `${profile}/${chain}`

/**
 * Puts the keyboard back on a chain's row once it has moved, so Alt+Up can be
 * pressed again. Rows come and go with the list, so no ref can name one.
 */
export const FocusChainRow = Command.make(
  "models/FocusChainRow",
  { args: rowFields },
  ({ profile, chain, index }) =>
    Effect.sync(() => {
      requestAnimationFrame(() => {
        document
          .querySelector<HTMLElement>(
            `[data-chain="${chainKey(profile, chain)}"][data-index="${index}"]`,
          )
          ?.focus()
      })
      return Component.noop
    }),
)

const ModelsPageModel = Schema.Struct({
  /** Null until the settings have been read. */
  draft: Schema.NullOr(ModelsDraft),
  /** What is typed in each chain's "add" box, by profile and chain. */
  adding: Schema.Record(Schema.String, Schema.String),
  newProfile: Schema.String,
  /** Why the new profile's name was refused. */
  profileProblem: Schema.NullOr(Schema.String),
  /** The profile whose deletion waits for a second press. */
  deleting: Schema.NullOr(Schema.String),
  /** Whether the draft differs from what the server holds. */
  dirty: Schema.Boolean,
  saving: Schema.Boolean,
  /** Whether the last save landed and nothing has changed since. */
  saved: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
})

type Draft = typeof ModelsDraft.Type

const withProfile = (
  draft: Draft,
  name: string,
  change: (profile: ProfileDraft) => ProfileDraft,
): Draft => ({
  ...draft,
  profiles: draft.profiles.map((profile) => (profile.name === name ? change(profile) : profile)),
})

const withChain = (
  draft: Draft,
  name: string,
  chain: ChainKind,
  change: (models: ReadonlyArray<string>) => ReadonlyArray<string>,
): Draft => withProfile(draft, name, (profile) => ({ ...profile, [chain]: change(profile[chain]) }))

const chainOf = (draft: Draft | null, name: string, chain: ChainKind): ReadonlyArray<string> =>
  draft?.profiles.find((profile) => profile.name === name)?.[chain] ?? []

/**
 * The model settings the lasso Claude Code mod follows: which profile is in
 * force, each profile's three chains, the subagent types and the gateway.
 * Nothing is sent until Save, which sends all of it.
 */
export const ModelsPage = Html.component({
  name: "ModelsPage",
  model: ModelsPageModel,
  message: ModelsPageMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      draft: null,
      adding: {},
      newProfile: "",
      profileProblem: null,
      deleting: null,
      dirty: false,
      saving: false,
      saved: false,
      error: null,
    }).run(LoadModels.make()),
  update: {
    SucceededLoadModels: ($, { draft }) => $.evolve({ draft, error: null }),
    FailedLoadModels: ($, { reason }) => $.evolve({ error: reason }),
    PickedActive: ($, { value }) =>
      $.evolve({
        draft: (draft) => draft && { ...draft, active: value === "" ? null : value },
        dirty: true,
        saved: false,
      }),
    UpdatedGateway: ($, { value }) =>
      $.evolve({
        draft: (draft) => draft && { ...draft, gatewayUrl: value },
        dirty: true,
        saved: false,
      }),
    UpdatedModelToAdd: ($, { profile, chain, value }) =>
      $.evolve({ adding: (all) => ({ ...all, [chainKey(profile, chain)]: value }) }),
    SubmittedModel: ($, { profile, chain }) => {
      const key = chainKey(profile, chain)
      const model = ($.model.adding[key] ?? "").trim()
      return model === ""
        ? $.model
        : $.evolve({
            draft: (draft) =>
              draft && withChain(draft, profile, chain, (models) => added(models, model)),
            adding: (all) => ({ ...all, [key]: "" }),
            dirty: true,
            saved: false,
          })
    },
    ClickedMoveUp: ($, { profile, chain, index }) =>
      $.evolve({
        draft: (draft) =>
          draft && withChain(draft, profile, chain, (models) => moved(models, index, -1)),
        dirty: true,
        saved: false,
      }),
    ClickedMoveDown: ($, { profile, chain, index }) =>
      $.evolve({
        draft: (draft) =>
          draft && withChain(draft, profile, chain, (models) => moved(models, index, 1)),
        dirty: true,
        saved: false,
      }),
    PressedMoveKey: ($, { profile, chain, index, key }) => {
      const by = key === "ArrowUp" ? -1 : 1
      const to = index + by
      // At either end there is nowhere to go, and the row keeps the keyboard.
      return to < 0 || to >= chainOf($.model.draft, profile, chain).length
        ? $.model
        : $.evolve({
            draft: (draft) =>
              draft && withChain(draft, profile, chain, (models) => moved(models, index, by)),
            dirty: true,
            saved: false,
          }).run(FocusChainRow.make({ profile, chain, index: to }))
    },
    ClickedRemoveModel: ($, { profile, chain, index }) =>
      $.evolve({
        draft: (draft) =>
          draft &&
          withChain(draft, profile, chain, (models) => models.filter((_, at) => at !== index)),
        dirty: true,
        saved: false,
      }),
    UpdatedProfileName: ($, { value }) => $.evolve({ newProfile: value, profileProblem: null }),
    SubmittedProfile: ($) => {
      const draft = $.model.draft
      const name = $.model.newProfile.trim()
      if (draft === null) return $.model
      const problem = profileNameProblem(draft, name)
      return problem !== null
        ? $.evolve({ profileProblem: problem })
        : $.evolve({
            draft: {
              ...draft,
              profiles: [...draft.profiles, { name, session: [], subagent: [], fast: [] }],
            },
            newProfile: "",
            dirty: true,
            saved: false,
          })
    },
    ClickedDeleteProfile: ($, { name }) =>
      $.model.draft?.active === name ? $.model : $.evolve({ deleting: name }),
    ClickedKeepProfile: ($) => $.evolve({ deleting: null }),
    // The profile in force stays: sessions are following it.
    ClickedConfirmDeleteProfile: ($, { name }) =>
      $.model.draft?.active === name
        ? $.evolve({ deleting: null })
        : $.evolve({
            draft: (draft) =>
              draft && {
                ...draft,
                profiles: draft.profiles.filter((profile) => profile.name !== name),
              },
            deleting: null,
            dirty: true,
            saved: false,
          }),
    ClickedAddAgent: ($) =>
      $.evolve({
        draft: (draft) =>
          draft && {
            ...draft,
            agents: [...draft.agents, { name: "", model: "", description: "", rest: {} }],
          },
      }),
    ClickedRemoveAgent: ($, { index }) =>
      $.evolve({
        draft: (draft) =>
          draft && { ...draft, agents: draft.agents.filter((_, at) => at !== index) },
        dirty: true,
        saved: false,
      }),
    UpdatedAgent: ($, { index, field, value }) =>
      $.evolve({
        draft: (draft) =>
          draft && {
            ...draft,
            agents: draft.agents.map((agent, at) =>
              at === index ? { ...agent, [field]: value } : agent,
            ),
          },
        dirty: true,
        saved: false,
      }),
    ClickedSave: ($) =>
      $.model.saving || $.model.draft === null
        ? $.model
        : $.evolve({ saving: true, saved: false, error: null }).run(
            SaveModels.make({ draft: $.model.draft }),
          ),
    SucceededSaveModels: ($, { draft }) =>
      $.evolve({ draft, saving: false, saved: true, dirty: false, error: null }),
    // The draft stays as the person left it, with the server's own words beside Save.
    FailedSaveModels: ($, { reason }) => $.evolve({ saving: false, error: reason }),
  },
  view: (h, model) => {
    const draft = model.draft
    const known = draft ? knownModels(draft) : []
    const suggestions = h.id("known-models")

    const chain = (profile: ProfileDraft, kind: ChainKind) => {
      const models = profile[kind]
      const where = { profile: profile.name, chain: kind }
      const key = chainKey(profile.name, kind)
      return h.div
        .key(kind)
        .class("chain")
        .children(
          h.div
            .class("chain-head")
            .children(
              h.h4.class("chain-title").children(chainLabel[kind]),
              h.span.class("field-hint").children(chainHint[kind]),
            ),
          models.length === 0
            ? h.p.class("chain-none").children("No model, so this stays as Claude Code has it.")
            : h.ol
                .class("chain-list")
                .attr("aria-label", `${profile.name}: ${chainLabel[kind]}`)
                .children(
                  models.map((id, index) =>
                    h.li
                      .key(id)
                      .class("chain-row")
                      .attr("tabindex", "0")
                      .attr("data-chain", key)
                      .attr("data-index", String(index))
                      .attr(
                        "aria-label",
                        `${id}, ${index + 1} of ${models.length}. Alt+Up and Alt+Down move it.`,
                      )
                      .on(
                        "keydown",
                        ({ alt, key: pressed }) =>
                          alt && (pressed === "ArrowUp" || pressed === "ArrowDown")
                            ? ModelsPageMessage.PressedMoveKey({ ...where, index, key: pressed })
                            : undefined,
                        { preventDefault: true },
                      )
                      .children(
                        h.span.class("chain-place").children(index === 0 ? "First" : "Then"),
                        h.span.class("chain-id").children(id),
                        h.button
                          .class("chain-button")
                          .attr("type", "button")
                          .attr("aria-label", `Move ${id} up`)
                          .disabled(index === 0)
                          .on("click", ModelsPageMessage.ClickedMoveUp({ ...where, index }))
                          .children("Up"),
                        h.button
                          .class("chain-button")
                          .attr("type", "button")
                          .attr("aria-label", `Move ${id} down`)
                          .disabled(index === models.length - 1)
                          .on("click", ModelsPageMessage.ClickedMoveDown({ ...where, index }))
                          .children("Down"),
                        h.button
                          .class("chain-button chain-remove")
                          .attr("type", "button")
                          .attr("aria-label", `Remove ${id}`)
                          .on("click", ModelsPageMessage.ClickedRemoveModel({ ...where, index }))
                          .children("Remove"),
                      ),
                  ),
                ),
          h.form
            .class("chain-add")
            .attr("novalidate", "")
            .on("submit", ModelsPageMessage.SubmittedModel(where), { preventDefault: true })
            .children(
              h.input
                .class("field-input field-mono")
                .attr("aria-label", `Model to add to ${profile.name}: ${chainLabel[kind]}`)
                .attr("list", suggestions)
                .attr("autocomplete", "off")
                .attr("autocapitalize", "none")
                .attr("spellcheck", "false")
                .attr("placeholder", "Model id")
                .value(model.adding[key] ?? "")
                .on("input", ({ value }) =>
                  ModelsPageMessage.UpdatedModelToAdd({ ...where, value }),
                ),
              h.button.class("action").attr("type", "submit").children("Add"),
            ),
        )
    }

    const profilePanel = (profile: ProfileDraft, active: boolean) =>
      h.section
        .key(profile.name)
        .class("panel")
        .attr("aria-label", `Profile ${profile.name}`)
        .children(
          h.header.class("profile-head").children(
            h.h3.class("panel-title profile-name").children(profile.name),
            active && h.span.class("profile-active").children("In force"),
            model.deleting === profile.name
              ? [
                  h.span.class("bot-confirm").children(`Delete ${profile.name}?`),
                  h.button
                    .class("action action-danger")
                    .on(
                      "click",
                      ModelsPageMessage.ClickedConfirmDeleteProfile({ name: profile.name }),
                    )
                    .children("Delete"),
                  h.button
                    .class("action")
                    .on("click", ModelsPageMessage.ClickedKeepProfile())
                    .children("Keep"),
                ]
              : h.button
                  .class("action action-quiet")
                  .attr("aria-label", `Delete ${profile.name}`)
                  .attr("title", active ? "The profile in force cannot be deleted." : undefined)
                  .disabled(active)
                  .on("click", ModelsPageMessage.ClickedDeleteProfile({ name: profile.name }))
                  .children("Delete…"),
          ),
          chainKinds.map((kind) => chain(profile, kind)),
        )

    const head = h.header.class("page-head").children(h.h2.class("page-title").children("Models"))
    if (draft === null) {
      return h.div
        .class("page models")
        .children(
          head,
          model.error !== null
            ? h.p.class("now-error").attr("role", "alert").children(model.error)
            : h.p.class("page-note").children("Reading the settings…"),
        )
    }
    return h.div.class("page models").children(
      head,
      h.p
        .class("page-note")
        .children(
          "What the lasso Claude Code mod follows. The first model in a chain is asked, and the next when it cannot serve.",
        ),
      h.div.class("field models-active").children(
        h.label.class("field-label").attr("for", h.id("active")).children("Profile in force"),
        h.select
          .class("field-input")
          .id(h.id("active"))
          .attr("name", "active")
          .attr("aria-describedby", h.id("active-hint"))
          .value(draft.active ?? "")
          .on("change", ({ value }) => ModelsPageMessage.PickedActive({ value }))
          .children(
            h.option.key("").attr("value", "").children("None"),
            draft.profiles.map((profile) =>
              h.option.key(profile.name).attr("value", profile.name).children(profile.name),
            ),
          ),
        h.span
          .class("field-hint")
          .id(h.id("active-hint"))
          .children("With none, every model is as Claude Code has it."),
      ),
      draft.profiles.map((profile) => profilePanel(profile, profile.name === draft.active)),
      h.form
        .class("models-new")
        .attr("novalidate", "")
        .attr("aria-label", "New profile")
        .on("submit", ModelsPageMessage.SubmittedProfile(), { preventDefault: true })
        .children(
          h.div.class("field").children(
            h.label.class("field-label").attr("for", h.id("new-profile")).children("New profile"),
            h.input
              .class("field-input field-mono")
              .id(h.id("new-profile"))
              .attr("name", "profile")
              .attr("autocomplete", "off")
              .attr("autocapitalize", "none")
              .attr("spellcheck", "false")
              .attr("placeholder", "night-shift")
              .attr("aria-invalid", model.profileProblem === null ? undefined : "true")
              .value(model.newProfile)
              .on("input", ({ value }) => ModelsPageMessage.UpdatedProfileName({ value })),
            model.profileProblem !== null &&
              h.span.class("form-error").attr("role", "alert").children(model.profileProblem),
          ),
          h.button.class("action").attr("type", "submit").children("Add profile"),
        ),
      h.section
        .class("panel")
        .attr("aria-label", "Subagent types")
        .children(
          h.h3.class("panel-title").children("Subagent types"),
          h.p
            .class("field-hint agents-hint")
            .children(
              "Each is offered to a session as lasso:<name>, on the model it names. The description says when to hand work to it.",
            ),
          draft.agents.map((agent, index) =>
            h.div.class("agent-row").children(
              h.input
                .class("field-input field-mono")
                .attr("aria-label", `Subagent ${index + 1} name`)
                .attr("autocomplete", "off")
                .attr("autocapitalize", "none")
                .attr("spellcheck", "false")
                .attr("placeholder", "name")
                .value(agent.name)
                .on("input", ({ value }) =>
                  ModelsPageMessage.UpdatedAgent({ index, field: "name", value }),
                ),
              h.input
                .class("field-input field-mono")
                .attr("aria-label", `Subagent ${index + 1} model`)
                .attr("list", suggestions)
                .attr("autocomplete", "off")
                .attr("autocapitalize", "none")
                .attr("spellcheck", "false")
                .attr("placeholder", "Model id")
                .value(agent.model)
                .on("input", ({ value }) =>
                  ModelsPageMessage.UpdatedAgent({ index, field: "model", value }),
                ),
              h.input
                .class("field-input")
                .attr("aria-label", `Subagent ${index + 1} description`)
                .attr("autocomplete", "off")
                .attr("placeholder", "When to use it")
                .value(agent.description)
                .on("input", ({ value }) =>
                  ModelsPageMessage.UpdatedAgent({ index, field: "description", value }),
                ),
              h.button
                .class("action action-quiet env-remove")
                .attr("type", "button")
                .attr("aria-label", `Remove subagent ${index + 1}`)
                .on("click", ModelsPageMessage.ClickedRemoveAgent({ index }))
                .children("Remove"),
            ),
          ),
          h.button
            .class("action env-add")
            .attr("type", "button")
            .on("click", ModelsPageMessage.ClickedAddAgent())
            .children("Add a subagent type"),
        ),
      h.div.class("field models-gateway").children(
        h.label.class("field-label").attr("for", h.id("gateway")).children("Gateway URL"),
        h.input
          .class("field-input field-mono")
          .id(h.id("gateway"))
          .attr("name", "gateway")
          .attr("autocomplete", "off")
          .attr("autocapitalize", "none")
          .attr("spellcheck", "false")
          .attr("placeholder", "https://")
          .attr("aria-describedby", h.id("gateway-hint"))
          .value(draft.gatewayUrl)
          .on("input", ({ value }) => ModelsPageMessage.UpdatedGateway({ value })),
        h.span
          .class("field-hint")
          .id(h.id("gateway-hint"))
          .children(
            "Serves the models that are not Claude's. It is https, or on loopback. Left empty, the mod uses its hosted gateway.",
          ),
      ),
      h.datalist.id(suggestions).children(known.map((id) => h.option.key(id).attr("value", id))),
      h.footer.class("models-save").children(
        h.button
          .class("action action-primary")
          .attr("type", "button")
          .on("click", ModelsPageMessage.ClickedSave())
          .children(model.saving ? "Saving…" : "Save"),
        model.error !== null
          ? h.span.class("form-error").attr("role", "alert").children(model.error)
          : model.saved
            ? h.span
                .class("models-status")
                .attr("role", "status")
                .children("Saved. Sessions pick this up at their next turn.")
            : model.dirty && h.span.class("models-status").children("Not saved yet."),
      ),
    )
  },
})
