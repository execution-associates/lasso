import { ModelSettings } from "@lasso/protocol"
import { Schema } from "effect"

export { ModelSettings }

/** The three chains of a profile, in the order the screen shows them. */
export const chainKinds = ["session", "subagent", "fast"] as const
export const ChainKind = Schema.Literals(chainKinds)
export type ChainKind = typeof ChainKind.Type

export const chainLabel: Record<ChainKind, string> = {
  session: "Session",
  subagent: "Subagents",
  fast: "Small and fast",
}

export const chainHint: Record<ChainKind, string> = {
  session: "The main conversation.",
  subagent:
    "Every subagent that is not one of the types below, and the fallbacks of those that are.",
  fast: "Quick errands, such as titles and summaries.",
}

export const ProfileDraft = Schema.Struct({
  name: Schema.String,
  session: Schema.Array(Schema.String),
  subagent: Schema.Array(Schema.String),
  fast: Schema.Array(Schema.String),
})
export type ProfileDraft = typeof ProfileDraft.Type

const Rest = Schema.Record(Schema.String, Schema.Unknown)

export const AgentDraft = Schema.Struct({
  name: Schema.String,
  model: Schema.String,
  description: Schema.String,
  /** What the file holds for this agent that the screen does not edit, such as its prompt. */
  rest: Rest,
})
export type AgentDraft = typeof AgentDraft.Type

/** The model settings as the screen holds them: every field as the person left it. */
export const ModelsDraft = Schema.Struct({
  gatewayUrl: Schema.String,
  /** The gateway's other keys, kept as they came. */
  gatewayRest: Rest,
  profiles: Schema.Array(ProfileDraft),
  active: Schema.NullOr(Schema.String),
  agents: Schema.Array(AgentDraft),
})
export type ModelsDraft = typeof ModelsDraft.Type

const decodeSettings = Schema.decodeUnknownSync(ModelSettings)

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

/** A `GET /api/models` answer as a draft; it throws on one that makes no sense. */
export const draftOf = (answer: unknown): ModelsDraft => {
  const settings = decodeSettings(answer)
  const raw = record(answer)
  const { url: _url, ...gatewayRest } = record(raw.gateway)
  const rawAgents = Array.isArray(raw.agents) ? raw.agents : []
  return {
    gatewayUrl: settings.gateway.url,
    gatewayRest,
    profiles: Object.entries(settings.profiles).map(([name, profile]) => ({ name, ...profile })),
    active: settings.active,
    agents: settings.agents.map((agent, index) => {
      const {
        name: _name,
        model: _model,
        description: _description,
        ...rest
      } = record(rawAgents[index])
      return { name: agent.name, model: agent.model, description: agent.description ?? "", rest }
    }),
  }
}

/** The body of `PUT /api/models`: the whole of the settings. A row left empty is no agent. */
export const settingsOf = (draft: ModelsDraft): ModelSettings => ({
  gateway: { ...draft.gatewayRest, url: draft.gatewayUrl.trim() },
  profiles: Object.fromEntries(
    draft.profiles.map((profile) => [
      profile.name,
      { session: profile.session, subagent: profile.subagent, fast: profile.fast },
    ]),
  ),
  active: draft.active,
  agents: draft.agents
    .filter((agent) => `${agent.name}${agent.model}${agent.description}`.trim() !== "")
    .map((agent) => ({
      ...agent.rest,
      name: agent.name.trim(),
      model: agent.model.trim(),
      ...(agent.description.trim() === "" ? {} : { description: agent.description.trim() }),
    })),
})

/** A chain with the model at `index` one place earlier (`-1`) or later (`1`). */
export const moved = (
  chain: ReadonlyArray<string>,
  index: number,
  by: -1 | 1,
): ReadonlyArray<string> => {
  const to = index + by
  if (index < 0 || index >= chain.length || to < 0 || to >= chain.length) return chain
  const next = [...chain]
  const [model] = next.splice(index, 1)
  next.splice(to, 0, model!)
  return next
}

/** A chain with one more model at its end. One listed twice counts once, so it is not added again. */
export const added = (chain: ReadonlyArray<string>, model: string): ReadonlyArray<string> => {
  const id = model.trim()
  return id === "" || chain.includes(id) ? chain : [...chain, id]
}

/** Every model id the settings already name, each once, in the order they appear. */
export const knownModels = (draft: ModelsDraft): ReadonlyArray<string> => [
  ...new Set(
    [
      ...draft.profiles.flatMap((profile) => chainKinds.flatMap((kind) => profile[kind])),
      ...draft.agents.map((agent) => agent.model.trim()),
    ].filter((id) => id !== ""),
  ),
]

/** Why a name cannot be a new profile's, or null when it can. The rule is the server's. */
export const profileNameProblem = (draft: ModelsDraft, name: string): string | null =>
  !/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)
    ? "A profile's name is lowercase letters, digits and hyphens, and starts with a letter or a digit."
    : draft.profiles.some((profile) => profile.name === name)
      ? `There is already a profile named ${name}.`
      : null
