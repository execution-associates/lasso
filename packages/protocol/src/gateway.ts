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
  scopes: S.optionalKey(S.Array(S.String)),
}
export const GatewayServer = S.Struct({ ...config, createdAt: S.Number, updatedAt: S.Number })
export type GatewayServer = typeof GatewayServer.Type
export const GatewayInput = S.Struct({
  ...config,
  bearer: S.optionalKey(S.String),
  headers: S.optionalKey(S.Record(S.String, S.String)),
  clientSecret: S.optionalKey(S.String),
})
export type GatewayInput = typeof GatewayInput.Type
export const GatewayView = S.Struct({
  ...GatewayServer.fields,
  secretSet: S.Boolean,
  clientSecretSet: S.Boolean,
  status: S.Literals(["connected", "needs_auth", "error", "disabled"]),
  message: S.String,
  toolCount: S.Number,
  promptCount: S.Number,
  lastSync: S.NullOr(S.Number),
})
export type GatewayView = typeof GatewayView.Type
export const GatewayTarget = S.Struct({
  principal: S.String,
  kind: S.Literal("server"),
  target: S.String,
})
export type GatewayTarget = typeof GatewayTarget.Type
export const GatewayGrant = S.Struct({
  ...GatewayTarget.fields,
  tools: S.NullOr(S.Array(S.String)),
})
export type GatewayGrant = typeof GatewayGrant.Type
