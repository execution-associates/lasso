import { Schema as S } from "effect"

const config = {
  id: S.String,
  name: S.String,
  description: S.String,
  url: S.String,
  enabled: S.Boolean,
  auth: S.Literals(["none", "bearer", "headers", "oauth"]),
  mode: S.Literals(["shared", "per_user"]),
  clientId: S.optionalKey(S.String),
  authParams: S.optionalKey(S.Record(S.String, S.String)),
  scopes: S.optionalKey(S.Array(S.String)),
  /** http (the default) reaches url; stdio runs command and speaks MCP on its stdin and stdout. */
  transport: S.optionalKey(S.Literals(["http", "stdio"])),
  command: S.optionalKey(S.String),
  args: S.optionalKey(S.Array(S.String)),
  /** Plain environment for a stdio server. Secrets go in secrets, never here. */
  env: S.optionalKey(S.Record(S.String, S.String)),
  /** Names in Settings › Connections › Secrets, each handed to a stdio server as the variable of that name. */
  secrets: S.optionalKey(S.Array(S.String)),
  cwd: S.optionalKey(S.String),
  /** A machine herdr-core reaches (list_hosts) to run a stdio server on; absent runs it here. */
  host: S.optionalKey(S.String),
}
export const GatewayServer = S.Struct({ ...config, createdAt: S.Number, updatedAt: S.Number })
export type GatewayServer = typeof GatewayServer.Type
export const GatewayInput = S.Struct({
  ...config,
  /** A stdio server has none. */
  url: S.optionalKey(S.String),
  bearer: S.optionalKey(S.String),
  headers: S.optionalKey(S.Record(S.String, S.String)),
  clientSecret: S.optionalKey(S.String),
})
export type GatewayInput = typeof GatewayInput.Type
export const GatewayView = S.Struct({
  ...GatewayServer.fields,
  secretSet: S.Boolean,
  clientSecretSet: S.Boolean,
  status: S.Literals(["syncing", "connected", "needs_auth", "error", "disabled"]),
  message: S.String,
  toolCount: S.Number,
  promptCount: S.Number,
  lastSync: S.NullOr(S.Number),
})
export type GatewayView = typeof GatewayView.Type
export const GatewayTarget = S.Struct({
  principal: S.String,
  kind: S.Literals(["server", "skill"]),
  target: S.String,
})
export type GatewayTarget = typeof GatewayTarget.Type
export const GatewayGrant = S.Struct({
  ...GatewayTarget.fields,
  tools: S.NullOr(S.Array(S.String)),
})
export type GatewayGrant = typeof GatewayGrant.Type

export const GatewaySkill = S.Struct({
  name: S.String,
  description: S.String,
  root: S.String,
  files: S.Number,
  bytes: S.Number,
  problem: S.String,
})
export type GatewaySkill = typeof GatewaySkill.Type
export const GatewaySkillRoots = S.Struct({ roots: S.Array(S.String) })
export const GatewaySkills = S.Struct({
  ...GatewaySkillRoots.fields,
  skills: S.Array(GatewaySkill),
})
export type GatewaySkills = typeof GatewaySkills.Type
export const GatewayCodeMode = S.Literals(["off", "opt_in", "default_on", "enforced"])
export type GatewayCodeMode = typeof GatewayCodeMode.Type
const defaultMode = S.Literals(["all", "custom"])
export const GatewayPrincipal = S.Struct({
  principal: S.String,
  mode: S.Literals(["default", "custom"]),
})
export type GatewayPrincipal = typeof GatewayPrincipal.Type
export const GatewayAccess = S.Struct({
  mode: GatewayPrincipal.fields.mode,
  all: S.Boolean,
  servers: S.Array(S.Struct({ id: S.String, tools: GatewayGrant.fields.tools })),
  skills: S.Array(S.String),
})
export type GatewayAccess = typeof GatewayAccess.Type
export const GatewayGrants = S.Struct({ grants: S.Array(GatewayGrant), custom: S.Array(S.String) })
export type GatewayGrants = typeof GatewayGrants.Type
export const GatewaySettings = S.Struct({
  agentsDefault: defaultMode,
  botsDefault: defaultMode,
  codeMode: GatewayCodeMode,
  redirectBase: S.String,
  cimd: S.Boolean,
  clientMetadataUrl: S.String,
  callbackUrl: S.String,
})
export type GatewaySettings = typeof GatewaySettings.Type
export const GatewaySettingsInput = S.Struct({
  agentsDefault: S.optionalKey(defaultMode),
  botsDefault: S.optionalKey(defaultMode),
  codeMode: S.optionalKey(GatewayCodeMode),
  cimd: S.optionalKey(S.Boolean),
  clientMetadataUrl: S.optionalKey(S.String),
  redirectBase: S.optionalKey(S.String),
})
export type GatewaySettingsInput = typeof GatewaySettingsInput.Type
const summary = S.Array(S.Struct({ name: S.String, description: S.String }))
export const GatewayServerDetail = S.Struct({
  server: GatewayView,
  instructions: S.String,
  tools: summary,
  prompts: summary,
})
export type GatewayServerDetail = typeof GatewayServerDetail.Type
