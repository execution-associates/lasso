import { Command, Component, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Provider } from "@lasso/protocol"
import { Effect, Schema } from "effect"
import { request } from "../api.ts"
import {
  added,
  ChainKind,
  chainKinds,
  draftOf,
  knownModels,
  ModelsDraft,
  moved,
  type ProfileDraft,
  profileNameProblem,
  settingsOf,
} from "../domain/models.ts"
import { SettingsSectionEvents } from "./events.ts"

const AgentField = Schema.Literals(["name", "model", "description"])

/** Which chain of which profile, and for a row, which place in it. */
const chainFields = { profile: Schema.String, chain: ChainKind }
const rowFields = { ...chainFields, index: Schema.Number }

export const ModelsSectionMessage = UiSchema.TaggedEnum({
  SucceededLoadModels: { draft: ModelsDraft },
  FailedLoadModels: { reason: Schema.String },
  ClickedMakeDefault: { profile: Schema.String },
  ClickedUnsetDefault: {},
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
  ChangedAgent: {},
  UpdatedGateway: { value: Schema.String },
  ChangedGateway: {},
  SucceededSaveModels: { draft: ModelsDraft },
  FailedSaveModels: { reason: Schema.String },
})
export type ModelsSectionMessage = typeof ModelsSectionMessage.Type

export const LoadModels = Command.make("settings/LoadModels", {}, () =>
  Effect.promise(async () => {
    const answer = await request("GET", "/api/models")
    if (!answer.ok) return ModelsSectionMessage.FailedLoadModels({ reason: answer.reason })
    try {
      return ModelsSectionMessage.SucceededLoadModels({ draft: draftOf(answer.body) })
    } catch {
      return ModelsSectionMessage.FailedLoadModels({ reason: "lasso's answer made no sense" })
    }
  }),
)

/**
 * Sends the whole of the settings; the server's answer is what it kept.
 * Saves run one after another, so the last one sent is the one that stays.
 */
export const SaveModels = Command.make(
  "settings/SaveModels",
  { args: { draft: ModelsDraft }, mode: "queue" },
  ({ draft }) =>
    Effect.promise(async () => {
      const answer = await request("PUT", "/api/models", settingsOf(draft))
      if (!answer.ok) return ModelsSectionMessage.FailedSaveModels({ reason: answer.reason })
      try {
        return ModelsSectionMessage.SucceededSaveModels({ draft: draftOf(answer.body) })
      } catch {
        return ModelsSectionMessage.FailedSaveModels({ reason: "lasso's answer made no sense" })
      }
    }),
)

const chainKey = (profile: string, chain: ChainKind) => `${profile}/${chain}`

/**
 * Puts the keyboard back on a chain's row once it has moved, so Alt+Up can be
 * pressed again. Rows come and go with the list, so no ref can name one.
 */
export const FocusChainRow = Command.make(
  "settings/FocusChainRow",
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

const ModelsSectionProps = Schema.Struct({
  providers: Schema.Array(Provider),
  /** The bots and the profile each names: null follows the default, `none` is no fallbacks. */
  bots: Schema.Array(Schema.Struct({ name: Schema.String, profile: Schema.NullOr(Schema.String) })),
})

const ModelsSectionModel = Schema.Struct({
  /** Null until the settings have been read. */
  draft: Schema.NullOr(ModelsDraft),
  loadError: Schema.NullOr(Schema.String),
  /** What is typed in each chain's "add" box, by profile and chain. */
  adding: Schema.Record(Schema.String, Schema.String),
  newProfile: Schema.String,
  /** Why the new profile's name was refused. */
  profileProblem: Schema.NullOr(Schema.String),
  /** The profile whose deletion waits for a second press. */
  deleting: Schema.NullOr(Schema.String),
  /** Saves sent and not yet answered. */
  saves: Schema.Number,
  /** The server's refusal of the last save, in its own words. */
  error: Schema.NullOr(Schema.String),
})

type Draft = typeof ModelsDraft.Type

const withChain = (
  draft: Draft,
  name: string,
  chain: ChainKind,
  change: (models: ReadonlyArray<string>) => ReadonlyArray<string>,
): Draft => ({
  ...draft,
  profiles: draft.profiles.map((profile) =>
    profile.name === name ? { ...profile, [chain]: change(profile[chain]) } : profile,
  ),
})

const chainOf = (draft: Draft | null, name: string, chain: ChainKind): ReadonlyArray<string> =>
  draft?.profiles.find((profile) => profile.name === name)?.[chain] ?? []

const chainLabel: Record<ChainKind, string> = {
  session: "Session",
  subagent: "Subagents",
  fast: "Fast",
}

const chainHint: Record<ChainKind, string> = {
  session: "The agent's own turns",
  subagent: "Task and Explore agents",
  fast: "Titles, summaries, small errands",
}

const tokens = (n: number | undefined) =>
  n === undefined ? "" : n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1024)}K`

/**
 * Settings › Models: the profiles the lasso Claude Code mod follows, each
 * with its three chains, which one is the default, the subagent types, and
 * the gateway with the providers behind it. Every change is saved as it is
 * made; a text field is saved when it is left.
 */
export const ModelsSection = Html.component({
  name: "ModelsSection",
  props: ModelsSectionProps,
  model: ModelsSectionModel,
  message: ModelsSectionMessage,
  events: SettingsSectionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      draft: null,
      loadError: null,
      adding: {},
      newProfile: "",
      profileProblem: null,
      deleting: null,
      saves: 0,
      error: null,
    }).run(LoadModels.make()),
  update: {
    SucceededLoadModels: ($, { draft }) => $.evolve({ draft, loadError: null }),
    FailedLoadModels: ($, { reason }) => $.evolve({ loadError: reason }),
    ClickedMakeDefault: ($, { profile }) => {
      const draft = $.model.draft
      if (draft === null || draft.active === profile) return $.model
      const next = { ...draft, active: profile }
      return $.evolve({ draft: next, saves: (n) => n + 1 }).run(SaveModels.make({ draft: next }))
    },
    ClickedUnsetDefault: ($) => {
      const draft = $.model.draft
      if (draft === null || draft.active === null) return $.model
      const next = { ...draft, active: null }
      return $.evolve({ draft: next, saves: (n) => n + 1 }).run(SaveModels.make({ draft: next }))
    },
    UpdatedModelToAdd: ($, { profile, chain, value }) =>
      $.evolve({ adding: (all) => ({ ...all, [chainKey(profile, chain)]: value }) }),
    SubmittedModel: ($, { profile, chain }) => {
      const key = chainKey(profile, chain)
      const id = ($.model.adding[key] ?? "").trim()
      const draft = $.model.draft
      if (draft === null || id === "") return $.model
      const next = withChain(draft, profile, chain, (models) => added(models, id))
      return $.evolve({
        draft: next,
        adding: (all) => ({ ...all, [key]: "" }),
        saves: (n) => n + 1,
      }).run(SaveModels.make({ draft: next }))
    },
    ClickedMoveUp: ($, { profile, chain, index }) => {
      const draft = $.model.draft
      if (draft === null) return $.model
      const next = withChain(draft, profile, chain, (models) => moved(models, index, -1))
      return $.evolve({ draft: next, saves: (n) => n + 1 }).run(SaveModels.make({ draft: next }))
    },
    ClickedMoveDown: ($, { profile, chain, index }) => {
      const draft = $.model.draft
      if (draft === null) return $.model
      const next = withChain(draft, profile, chain, (models) => moved(models, index, 1))
      return $.evolve({ draft: next, saves: (n) => n + 1 }).run(SaveModels.make({ draft: next }))
    },
    PressedMoveKey: ($, { profile, chain, index, key }) => {
      const draft = $.model.draft
      const by = key === "ArrowUp" ? -1 : 1
      const to = index + by
      // At either end there is nowhere to go, and the row keeps the keyboard.
      if (draft === null || to < 0 || to >= chainOf(draft, profile, chain).length) return $.model
      const next = withChain(draft, profile, chain, (models) => moved(models, index, by))
      return $.evolve({ draft: next, saves: (n) => n + 1 })
        .run(SaveModels.make({ draft: next }))
        .run(FocusChainRow.make({ profile, chain, index: to }))
    },
    ClickedRemoveModel: ($, { profile, chain, index }) => {
      const draft = $.model.draft
      if (draft === null) return $.model
      const next = withChain(draft, profile, chain, (models) =>
        models.filter((_, at) => at !== index),
      )
      return $.evolve({ draft: next, saves: (n) => n + 1 }).run(SaveModels.make({ draft: next }))
    },
    UpdatedProfileName: ($, { value }) => $.evolve({ newProfile: value, profileProblem: null }),
    SubmittedProfile: ($) => {
      const draft = $.model.draft
      const name = $.model.newProfile.trim()
      if (draft === null) return $.model
      const problem = profileNameProblem(draft, name)
      if (problem !== null) return $.evolve({ profileProblem: problem })
      const next = {
        ...draft,
        profiles: [...draft.profiles, { name, session: [], subagent: [], fast: [] }],
      }
      return $.evolve({ draft: next, newProfile: "", saves: (n) => n + 1 }).run(
        SaveModels.make({ draft: next }),
      )
    },
    ClickedDeleteProfile: ($, { name }) =>
      $.model.draft?.active === name ? $.model : $.evolve({ deleting: name }),
    ClickedKeepProfile: ($) => $.evolve({ deleting: null }),
    // The default profile stays: sessions are following it.
    ClickedConfirmDeleteProfile: ($, { name }) => {
      const draft = $.model.draft
      if (draft === null || draft.active === name) return $.evolve({ deleting: null })
      const next = {
        ...draft,
        profiles: draft.profiles.filter((profile) => profile.name !== name),
      }
      return $.evolve({ draft: next, deleting: null, saves: (n) => n + 1 }).run(
        SaveModels.make({ draft: next }),
      )
    },
    // An empty row is no agent, so adding one saves nothing yet.
    ClickedAddAgent: ($) =>
      $.evolve({
        draft: (draft) =>
          draft && {
            ...draft,
            agents: [...draft.agents, { name: "", model: "", description: "", rest: {} }],
          },
      }),
    ClickedRemoveAgent: ($, { index }) => {
      const draft = $.model.draft
      if (draft === null) return $.model
      const next = { ...draft, agents: draft.agents.filter((_, at) => at !== index) }
      return $.evolve({ draft: next, saves: (n) => n + 1 }).run(SaveModels.make({ draft: next }))
    },
    UpdatedAgent: ($, { index, field, value }) =>
      $.evolve({
        draft: (draft) =>
          draft && {
            ...draft,
            agents: draft.agents.map((agent, at) =>
              at === index ? { ...agent, [field]: value } : agent,
            ),
          },
      }),
    ChangedAgent: ($) =>
      $.model.draft === null
        ? $.model
        : $.evolve({ saves: (n) => n + 1 }).run(SaveModels.make({ draft: $.model.draft })),
    UpdatedGateway: ($, { value }) =>
      $.evolve({ draft: (draft) => draft && { ...draft, gatewayUrl: value } }),
    ChangedGateway: ($) =>
      $.model.draft === null
        ? $.model
        : $.evolve({ saves: (n) => n + 1 }).run(SaveModels.make({ draft: $.model.draft })),
    // While later saves are on their way, the screen keeps what the person made.
    SucceededSaveModels: ($, { draft }) =>
      $.model.saves > 1
        ? $.evolve({ saves: (n) => n - 1 })
        : $.evolve({ draft, saves: 0, error: null }).emit(
            SettingsSectionEvents.Changed({ what: "models" }),
            SettingsSectionEvents.Noticed({
              text: "Saved the models. Sessions pick this up at their next turn.",
            }),
          ),
    // The draft stays as the person left it, with the server's own words.
    FailedSaveModels: ($, { reason }) =>
      $.evolve({ saves: (n) => Math.max(0, n - 1), error: reason }),
  },
  view: (h, model) => {
    const props = h.props
    const draft = model.draft
    if (draft === null) {
      return h.div
        .class("settings-body")
        .children(
          model.loadError !== null
            ? h.p.class("empty text-error").attr("role", "alert").children(model.loadError)
            : h.p.class("empty").children("Reading the model settings…"),
        )
    }
    const suggestions = h.id("known-models")
    const known = [
      ...new Set([
        ...props.providers.flatMap((provider) =>
          provider.models.map((one) => `${provider.name}/${one.id}`),
        ),
        ...knownModels(draft),
      ]),
    ]

    const usersOf = (name: string) => {
      const users = props.bots.filter((bot) => (bot.profile ?? draft.active) === name)
      return users.length === 0 ? "No bots" : `Used by ${users.map((bot) => bot.name).join(", ")}`
    }

    const chain = (profile: ProfileDraft, kind: ChainKind) => {
      const list = profile[kind]
      const where = { profile: profile.name, chain: kind }
      const key = chainKey(profile.name, kind)
      return h.div
        .key(kind)
        .class("chain")
        .children(
          h.div
            .class("chain-head")
            .children(
              h.span.class("chain-label").children(chainLabel[kind]),
              h.span.class("chain-hint").children(chainHint[kind]),
            ),
          list.length === 0
            ? h.p.class("muted small").children("None, so this stays as Claude Code has it.")
            : h.ol
                .class("chain-list")
                .attr("aria-label", `${profile.name}: ${chainLabel[kind]}`)
                .children(
                  list.map((id, index) =>
                    h.li
                      .key(id)
                      .class("chain-item")
                      .attr("tabindex", "0")
                      .attr("data-chain", key)
                      .attr("data-index", String(index))
                      .attr(
                        "aria-label",
                        `${id}, ${index + 1} of ${list.length}. Alt+Up and Alt+Down move it.`,
                      )
                      .on(
                        "keydown",
                        ({ alt, key: pressed }) =>
                          alt && (pressed === "ArrowUp" || pressed === "ArrowDown")
                            ? ModelsSectionMessage.PressedMoveKey({ ...where, index, key: pressed })
                            : undefined,
                        { preventDefault: true },
                      )
                      .children(
                        h.span.class("chain-n").children(String(index + 1)),
                        h.span.class("chain-model mono").children(id),
                        h.span.class("chain-tools").children(
                          h.button
                            .class("icon-button")
                            .attr("type", "button")
                            .attr("aria-label", `Move ${id} up`)
                            .disabled(index === 0)
                            .on("click", ModelsSectionMessage.ClickedMoveUp({ ...where, index }))
                            .children("Up"),
                          h.button
                            .class("icon-button")
                            .attr("type", "button")
                            .attr("aria-label", `Move ${id} down`)
                            .disabled(index === list.length - 1)
                            .on("click", ModelsSectionMessage.ClickedMoveDown({ ...where, index }))
                            .children("Down"),
                          h.button
                            .class("icon-button")
                            .attr("type", "button")
                            .attr("aria-label", `Remove ${id}`)
                            .on(
                              "click",
                              ModelsSectionMessage.ClickedRemoveModel({ ...where, index }),
                            )
                            .children("Remove"),
                        ),
                      ),
                  ),
                ),
          h.form
            .attr("novalidate", "")
            .on("submit", ModelsSectionMessage.SubmittedModel(where), { preventDefault: true })
            .children(
              h.input
                .class("field field-add mono")
                .attr("aria-label", `Add a model to ${profile.name}: ${chainLabel[kind]}`)
                .attr("list", suggestions)
                .attr("autocomplete", "off")
                .attr("autocapitalize", "none")
                .attr("spellcheck", "false")
                .attr("placeholder", "Add a fallback…")
                .value(model.adding[key] ?? "")
                .on("input", ({ value }) =>
                  ModelsSectionMessage.UpdatedModelToAdd({ ...where, value }),
                ),
            ),
        )
    }

    const profileCard = (profile: ProfileDraft) => {
      const active = draft.active === profile.name
      return h.article
        .key(profile.name)
        .class("profile", active && "profile-on")
        .attr("aria-label", `Profile ${profile.name}`)
        .children(
          h.header.class("profile-head").children(
            h.h3.class("profile-name").children(profile.name),
            active
              ? [
                  h.span.class("tag tag-on").children("Default"),
                  h.button
                    .class("link-button")
                    .attr("type", "button")
                    .attr("aria-label", "Use no profile")
                    .on("click", ModelsSectionMessage.ClickedUnsetDefault())
                    .children("Use none"),
                ]
              : [
                  h.button
                    .class("link-button")
                    .attr("type", "button")
                    .attr("aria-label", `Make ${profile.name} the default`)
                    .on("click", ModelsSectionMessage.ClickedMakeDefault({ profile: profile.name }))
                    .children("Make default"),
                  model.deleting === profile.name
                    ? h.span.class("inline-confirm").children(
                        `Delete ${profile.name}?`,
                        h.button
                          .class("button button-small button-primary")
                          .attr("type", "button")
                          .on(
                            "click",
                            ModelsSectionMessage.ClickedConfirmDeleteProfile({
                              name: profile.name,
                            }),
                          )
                          .children("Delete"),
                        h.button
                          .class("button button-small button-quiet")
                          .attr("type", "button")
                          .on("click", ModelsSectionMessage.ClickedKeepProfile())
                          .children("Keep"),
                      )
                    : h.button
                        .class("link-button")
                        .attr("type", "button")
                        .attr("aria-label", `Delete ${profile.name}`)
                        .on(
                          "click",
                          ModelsSectionMessage.ClickedDeleteProfile({ name: profile.name }),
                        )
                        .children("Delete"),
                ],
            h.span.class("profile-users muted small").children(usersOf(profile.name)),
          ),
          h.div.class("chains").children(chainKinds.map((kind) => chain(profile, kind))),
        )
    }

    return h.div.class("settings-body").children(
      model.error !== null &&
        h.p.class("hint text-error").attr("role", "alert").children(model.error),
      h.section.class("setup-section").children(
        h.div
          .class("section-head")
          .children(
            h.h2.class("section-label").children("Profiles"),
            h.span
              .class("muted small")
              .children("Each chain is asked in order: the next model serves when one cannot."),
          ),
        draft.active === null &&
          h.p
            .class("section-intro")
            .children("No profile is the default, so every model is as Claude Code has it."),
        h.div.class("profiles").children(draft.profiles.map(profileCard)),
        h.form
          .class("inline-form")
          .attr("novalidate", "")
          .on("submit", ModelsSectionMessage.SubmittedProfile(), { preventDefault: true })
          .children(
            h.label.class("field-label").attr("for", h.id("new-profile")).children("New profile"),
            h.div.class("inline-form-row").children(
              h.input
                .id(h.id("new-profile"))
                .class("field mono")
                .attr("autocomplete", "off")
                .attr("autocapitalize", "none")
                .attr("spellcheck", "false")
                .attr("placeholder", "night-shift")
                .attr("aria-invalid", model.profileProblem === null ? undefined : "true")
                .value(model.newProfile)
                .on("input", ({ value }) => ModelsSectionMessage.UpdatedProfileName({ value })),
              h.button.class("button").attr("type", "submit").children("Add profile"),
            ),
            model.profileProblem !== null &&
              h.p.class("hint text-error").attr("role", "alert").children(model.profileProblem),
          ),
      ),
      h.section
        .class("setup-section")
        .attr("aria-label", "Subagent types")
        .children(
          h.div
            .class("section-head")
            .children(
              h.h2.class("section-label").children("Subagent types"),
              h.span
                .class("muted small")
                .children("Offered to a session as lasso:<name>, on the model it names."),
            ),
          draft.agents.length === 0
            ? h.p.class("empty").children("None yet.")
            : h.ul.class("plain-list").children(
                draft.agents.map((agent, index) =>
                  h.li
                    .key(String(index))
                    .class("plain-row")
                    .children(
                      h.input
                        .class("field field-small mono")
                        .attr("aria-label", `Subagent ${index + 1} name`)
                        .attr("autocomplete", "off")
                        .attr("autocapitalize", "none")
                        .attr("spellcheck", "false")
                        .attr("placeholder", "name")
                        .value(agent.name)
                        .on("input", ({ value }) =>
                          ModelsSectionMessage.UpdatedAgent({ index, field: "name", value }),
                        )
                        .on("change", ModelsSectionMessage.ChangedAgent()),
                      h.input
                        .class("field field-small mono")
                        .attr("aria-label", `Subagent ${index + 1} model`)
                        .attr("list", suggestions)
                        .attr("autocomplete", "off")
                        .attr("autocapitalize", "none")
                        .attr("spellcheck", "false")
                        .attr("placeholder", "Model id")
                        .value(agent.model)
                        .on("input", ({ value }) =>
                          ModelsSectionMessage.UpdatedAgent({ index, field: "model", value }),
                        )
                        .on("change", ModelsSectionMessage.ChangedAgent()),
                      h.input
                        .class("field field-small")
                        .attr("aria-label", `Subagent ${index + 1} description`)
                        .attr("autocomplete", "off")
                        .attr("placeholder", "When to hand work to it")
                        .value(agent.description)
                        .on("input", ({ value }) =>
                          ModelsSectionMessage.UpdatedAgent({ index, field: "description", value }),
                        )
                        .on("change", ModelsSectionMessage.ChangedAgent()),
                      h.button
                        .class("link-button")
                        .attr("type", "button")
                        .attr("aria-label", `Remove subagent ${index + 1}`)
                        .on("click", ModelsSectionMessage.ClickedRemoveAgent({ index }))
                        .children("Remove"),
                    ),
                ),
              ),
          h.div
            .class("section-actions")
            .children(
              h.button
                .class("button button-small")
                .attr("type", "button")
                .on("click", ModelsSectionMessage.ClickedAddAgent())
                .children("Add a subagent type"),
            ),
        ),
      h.section.class("setup-section").children(
        h.div
          .class("section-head")
          .children(
            h.h2.class("section-label").children("Providers"),
            h.span
              .class("muted small mono")
              .children(draft.gatewayUrl === "" ? "Hosted gateway" : `Gateway ${draft.gatewayUrl}`),
          ),
        h.form
          .class("inline-form")
          .attr("novalidate", "")
          .on("submit", ModelsSectionMessage.ChangedGateway(), { preventDefault: true })
          .children(
            h.label.class("field-label").attr("for", h.id("gateway")).children("Gateway URL"),
            h.div.class("inline-form-row").children(
              h.input
                .id(h.id("gateway"))
                .class("field mono")
                .attr("autocomplete", "off")
                .attr("autocapitalize", "none")
                .attr("spellcheck", "false")
                .attr("placeholder", "https://")
                .value(draft.gatewayUrl)
                .on("input", ({ value }) => ModelsSectionMessage.UpdatedGateway({ value }))
                .on("change", ModelsSectionMessage.ChangedGateway()),
            ),
            h.p
              .class("hint")
              .children(
                "Serves the models that are not Claude's. It is https, or on loopback. Left empty, the mod uses its hosted gateway.",
              ),
          ),
        props.providers.length === 0
          ? h.p.class("empty").children("No providers behind the gateway yet.")
          : props.providers.map((provider) =>
              h.article
                .key(provider.name)
                .class("provider")
                .children(
                  h.header
                    .class("provider-head")
                    .children(
                      h.h3.class("provider-name").children(provider.name),
                      h.span
                        .class("tag")
                        .children(provider.api === "anthropic" ? "Anthropic API" : "OpenAI chat"),
                    ),
                  h.dl
                    .class("dl dl-tight")
                    .children(
                      h.div
                        .class("dl-row")
                        .children(
                          h.dt.children("Base URL"),
                          h.dd.class("mono").children(provider.baseUrl),
                        ),
                      h.div
                        .class("dl-row")
                        .children(h.dt.children("Key"), h.dd.class("mono").children(provider.key)),
                    ),
                  h.div.class("table-wrap").children(
                    h.table
                      .class("table")
                      .attr("aria-label", `${provider.name} models`)
                      .children(
                        h.thead.children(
                          h.tr.children(
                            h.th.attr("scope", "col").children("Model"),
                            h.th.attr("scope", "col").class("num").children("Context"),
                            h.th.attr("scope", "col").class("num").children("Output"),
                            h.th.attr("scope", "col").children("Reasoning"),
                          ),
                        ),
                        h.tbody.children(
                          provider.models.map((one) =>
                            h.tr
                              .key(one.id)
                              .children(
                                h.td.class("mono").children(one.id),
                                h.td.class("num").children(tokens(one.contextWindow)),
                                h.td.class("num").children(tokens(one.maxOutputTokens)),
                                h.td.children(
                                  one.reasoning
                                    ? one.reasoningEfforts && one.reasoningEfforts.length > 0
                                      ? one.reasoningEfforts.join(", ")
                                      : "Yes"
                                    : h.span.class("muted").children("No"),
                                ),
                              ),
                          ),
                        ),
                      ),
                  ),
                ),
            ),
      ),
      h.datalist.id(suggestions).children(known.map((id) => h.option.key(id).attr("value", id))),
    )
  },
})
