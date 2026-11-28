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
import { Tag } from "../ui/Badge.ts"
import { Button } from "../ui/Button.ts"
import { fieldClass } from "../ui/Field.ts"
import { Form, FormRow, Hint } from "../ui/FormRow.ts"
import { Intro, Panel, PanelStack } from "../ui/Panel.ts"
import { List } from "../ui/Row.ts"
import { Table } from "../ui/Table.ts"
import { SettingsSectionEvents } from "./events.ts"
import { NamingPanel } from "./NamingPanel.ts"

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
  NoticedNaming: { text: Schema.String },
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
    NoticedNaming: ($, { text }) => $.emit(SettingsSectionEvents.Noticed({ text })),
  },
  view: (h, model) => {
    const props = h.props
    const draft = model.draft
    if (draft === null) {
      return PanelStack(
        h,
        Panel(
          h,
          { title: "Profiles" },
          model.loadError !== null
            ? h.p.class("empty text-13 text-bad").attr("role", "alert").children(model.loadError)
            : h.p.class("empty text-13 text-muted").children("Reading the model settings…"),
        ),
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
    const muted = (text: string, extra?: string) =>
      h.span.class("text-12 text-muted", extra ?? false).children(text)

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
        .class("chain flex min-w-0 flex-col gap-2")
        .children(
          h.div
            .class("chain-head flex flex-wrap items-baseline gap-x-2 border-b border-line pb-1")
            .children(
              h.span
                .class("chain-label text-12 font-medium text-strong")
                .children(chainLabel[kind]),
              muted(chainHint[kind], "chain-hint"),
            ),
          list.length === 0
            ? h.p.class("text-12 text-muted").children("None, so this stays as Claude Code has it.")
            : h.ol
                .class("chain-list flex flex-col divide-y divide-line")
                .attr("aria-label", `${profile.name}: ${chainLabel[kind]}`)
                .children(
                  list.map((id, index) =>
                    h.li
                      .key(id)
                      .class(
                        "chain-item group/chain relative flex min-h-row flex-wrap items-center gap-x-2",
                        "focus:outline-none focus-visible:bg-hover",
                      )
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
                        h.span
                          .class("chain-n w-4 flex-none font-mono text-11 text-muted")
                          .children(String(index + 1)),
                        h.span
                          .class(
                            "chain-model min-w-0 flex-1 truncate-1 font-mono text-12 text-strong",
                          )
                          .attr("title", id)
                          .children(id),
                        h.span
                          .class(
                            "chain-tools absolute right-0 top-px flex items-center gap-1 bg-plate opacity-0",
                            "group-hover/chain:opacity-100 group-focus-within/chain:opacity-100",
                            "pointer-coarse:static pointer-coarse:opacity-100 max-md:static max-md:opacity-100",
                          )
                          .children(
                            Button(h, {
                              kind: "quiet",
                              label: "Up",
                              hook: "icon-button",
                              ariaLabel: `Move ${id} up`,
                            })
                              .disabled(index === 0)
                              .on("click", ModelsSectionMessage.ClickedMoveUp({ ...where, index })),
                            Button(h, {
                              kind: "quiet",
                              label: "Down",
                              hook: "icon-button",
                              ariaLabel: `Move ${id} down`,
                            })
                              .disabled(index === list.length - 1)
                              .on(
                                "click",
                                ModelsSectionMessage.ClickedMoveDown({ ...where, index }),
                              ),
                            Button(h, {
                              kind: "quiet",
                              label: "Remove",
                              hook: "icon-button",
                              ariaLabel: `Remove ${id}`,
                            }).on(
                              "click",
                              ModelsSectionMessage.ClickedRemoveModel({ ...where, index }),
                            ),
                          ),
                      ),
                  ),
                ),
          h.form
            .attr("novalidate", "")
            .on("submit", ModelsSectionMessage.SubmittedModel(where), { preventDefault: true })
            .children(
              h.input
                .class(fieldClass("field-add font-mono text-12"))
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
        .class(
          "profile flex flex-col gap-3 border p-3",
          active ? "profile-on border-outline" : "border-faint",
        )
        .attr("aria-label", `Profile ${profile.name}`)
        .children(
          h.header
            .class("profile-head flex min-h-row flex-wrap items-center gap-x-3 gap-y-1")
            .children(
              h.h3
                .class("profile-name font-mono text-13 font-medium text-strong")
                .children(profile.name),
              active
                ? [
                    Tag(h, "Default", { hook: "tag tag-on", tone: "accent" }),
                    Button(h, { kind: "link", label: "Use none", ariaLabel: "Use no profile" }).on(
                      "click",
                      ModelsSectionMessage.ClickedUnsetDefault(),
                    ),
                  ]
                : [
                    Button(h, {
                      kind: "link",
                      label: "Make default",
                      ariaLabel: `Make ${profile.name} the default`,
                    }).on(
                      "click",
                      ModelsSectionMessage.ClickedMakeDefault({ profile: profile.name }),
                    ),
                    model.deleting === profile.name
                      ? h.span
                          .class(
                            "inline-confirm flex flex-wrap items-center gap-2 text-13 text-ink",
                          )
                          .children(
                            `Delete ${profile.name}?`,
                            Button(h, { kind: "primary", label: "Delete" }).on(
                              "click",
                              ModelsSectionMessage.ClickedConfirmDeleteProfile({
                                name: profile.name,
                              }),
                            ),
                            Button(h, { kind: "quiet", label: "Keep" }).on(
                              "click",
                              ModelsSectionMessage.ClickedKeepProfile(),
                            ),
                          )
                      : Button(h, {
                          kind: "link",
                          label: "Delete",
                          ariaLabel: `Delete ${profile.name}`,
                        }).on(
                          "click",
                          ModelsSectionMessage.ClickedDeleteProfile({ name: profile.name }),
                        ),
                  ],
              muted(usersOf(profile.name), "profile-users ml-auto"),
            ),
          h.div
            .class("chains grid grid-cols-3 gap-4 @max-narrow/panel:grid-cols-1")
            .children(chainKinds.map((kind) => chain(profile, kind))),
        )
    }

    const agentField = (
      index: number,
      field: "name" | "model" | "description",
      current: string,
      options: {
        readonly label: string
        readonly placeholder: string
        readonly mono: boolean
        readonly list?: boolean
      },
    ) =>
      h.input
        .class(fieldClass(options.mono ? "flex-1 font-mono" : "flex-1"))
        .attr("aria-label", `Subagent ${index + 1} ${options.label}`)
        .attr("list", options.list ? suggestions : undefined)
        .attr("autocomplete", "off")
        .attr("autocapitalize", options.mono ? "none" : undefined)
        .attr("spellcheck", options.mono ? "false" : undefined)
        .attr("placeholder", options.placeholder)
        .value(current)
        .on("input", ({ value }) => ModelsSectionMessage.UpdatedAgent({ index, field, value }))
        .on("change", ModelsSectionMessage.ChangedAgent())

    return PanelStack(
      h,
      model.error !== null &&
        h.p.class("text-13 text-bad").attr("role", "alert").children(model.error),
      Panel(
        h,
        {
          title: "Profiles",
          description: "Each chain is asked in order: the next model serves when one cannot.",
        },
        draft.active === null &&
          Intro(h, "No profile is the default, so every model is as Claude Code has it."),
        h.div.class("profiles flex flex-col gap-3").children(draft.profiles.map(profileCard)),
        h.form
          .class("inline-form border-t border-line pt-3")
          .attr("novalidate", "")
          .on("submit", ModelsSectionMessage.SubmittedProfile(), { preventDefault: true })
          .children(
            Form(
              h,
              FormRow(
                h,
                { label: "New profile", for: h.id("new-profile") },
                h.div
                  .class("inline-form-row flex w-full max-w-field min-w-0 items-center gap-2")
                  .children(
                    h.input
                      .id(h.id("new-profile"))
                      .class(fieldClass("flex-1 font-mono"))
                      .attr("autocomplete", "off")
                      .attr("autocapitalize", "none")
                      .attr("spellcheck", "false")
                      .attr("placeholder", "night-shift")
                      .attr("aria-invalid", model.profileProblem === null ? undefined : "true")
                      .value(model.newProfile)
                      .on("input", ({ value }) =>
                        ModelsSectionMessage.UpdatedProfileName({ value }),
                      ),
                    Button(h, { label: "Add profile", type: "submit" }),
                  ),
                model.profileProblem !== null &&
                  h.span
                    .class("hint basis-full text-12 text-bad")
                    .attr("role", "alert")
                    .children(model.profileProblem),
              ),
            ),
          ),
      ),
      Panel(
        h,
        {
          title: "Subagent types",
          description: "Offered to a session as lasso:<name>, on the model it names.",
          actions: [
            Button(h, { label: "Add a subagent type" }).on(
              "click",
              ModelsSectionMessage.ClickedAddAgent(),
            ),
          ],
        },
        draft.agents.length === 0
          ? h.p.class("empty text-13 text-muted").children("None yet.")
          : List(
              h,
              { hook: "plain-list", divided: true, label: "Subagent types" },
              ...draft.agents.map((agent, index) =>
                h.li
                  .key(String(index))
                  .class(
                    "plain-row flex min-w-0 flex-wrap items-center gap-2 py-2 first:pt-0 last:pb-0",
                  )
                  .children(
                    agentField(index, "name", agent.name, {
                      label: "name",
                      placeholder: "name",
                      mono: true,
                    }),
                    agentField(index, "model", agent.model, {
                      label: "model",
                      placeholder: "Model id",
                      mono: true,
                      list: true,
                    }),
                    agentField(index, "description", agent.description, {
                      label: "description",
                      placeholder: "When to hand work to it",
                      mono: false,
                    }),
                    Button(h, {
                      kind: "link",
                      label: "Remove",
                      ariaLabel: `Remove subagent ${index + 1}`,
                    }).on("click", ModelsSectionMessage.ClickedRemoveAgent({ index })),
                  ),
              ),
            ),
      ),
      NamingPanel(h, {
        props: { known },
        onEmit: { Noticed: ({ text }) => ModelsSectionMessage.NoticedNaming({ text }) },
      }),
      Panel(
        h,
        {
          title: "Providers",
          label: "Providers",
          description: h.span
            .class("font-mono")
            .children(draft.gatewayUrl === "" ? "Hosted gateway" : `Gateway ${draft.gatewayUrl}`),
        },
        h.form
          .attr("novalidate", "")
          .on("submit", ModelsSectionMessage.ChangedGateway(), { preventDefault: true })
          .children(
            Form(
              h,
              FormRow(
                h,
                { label: "Gateway URL", for: h.id("gateway") },
                h.input
                  .id(h.id("gateway"))
                  .class(fieldClass("max-w-field font-mono"))
                  .attr("autocomplete", "off")
                  .attr("autocapitalize", "none")
                  .attr("spellcheck", "false")
                  .attr("placeholder", "https://")
                  .value(draft.gatewayUrl)
                  .on("input", ({ value }) => ModelsSectionMessage.UpdatedGateway({ value }))
                  .on("change", ModelsSectionMessage.ChangedGateway()),
                Hint(
                  h,
                  "Serves the models that are not Claude's. It is https, or on loopback. Left empty, the mod uses its hosted gateway.",
                ),
              ),
            ),
          ),
        props.providers.length === 0
          ? h.p
              .class("empty border-t border-line pt-3 text-13 text-muted")
              .children("No providers behind the gateway yet.")
          : h.div
              .class("providers flex flex-col divide-y divide-line border-t border-line")
              .children(
                props.providers.map((provider) =>
                  h.article
                    .key(provider.name)
                    .class("provider flex flex-col gap-3 py-4 last:pb-0")
                    .children(
                      h.header
                        .class("provider-head flex flex-wrap items-center gap-2")
                        .children(
                          h.h3
                            .class("provider-name font-mono text-13 font-medium text-strong")
                            .children(provider.name),
                          Tag(h, provider.api === "anthropic" ? "Anthropic API" : "OpenAI chat"),
                        ),
                      Form(
                        h,
                        FormRow(
                          h,
                          { label: "Base URL" },
                          h.span
                            .class("min-w-0 truncate-1 font-mono text-12")
                            .attr("title", provider.baseUrl)
                            .children(provider.baseUrl),
                        ),
                        FormRow(
                          h,
                          { label: "Key" },
                          h.span
                            .class("min-w-0 truncate-1 font-mono text-12")
                            .children(provider.key),
                        ),
                      ),
                      Table(h, {
                        label: `${provider.name} models`,
                        columns: [
                          { label: "Model" },
                          { label: "Context", num: true },
                          { label: "Output", num: true },
                          { label: "Reasoning" },
                        ],
                        rows: provider.models.map((one) => ({
                          key: one.id,
                          cells: [
                            h.span.class("font-mono text-12").children(one.id),
                            tokens(one.contextWindow),
                            tokens(one.maxOutputTokens),
                            one.reasoning
                              ? one.reasoningEfforts && one.reasoningEfforts.length > 0
                                ? one.reasoningEfforts.join(", ")
                                : "Yes"
                              : h.span.class("text-muted").children("No"),
                          ],
                        })),
                      }),
                    ),
                ),
              ),
      ),
      h.datalist.id(suggestions).children(known.map((id) => h.option.key(id).attr("value", id))),
    )
  },
})
