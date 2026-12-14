import {
  GatewayInput,
  GatewayView,
  GatewayGrant as Grant,
  GatewaySkills as Skills,
  GatewayServerDetail as Catalog,
  GatewaySettings,
  GatewaySettingsInput,
  GatewayPrincipal,
  GatewayAccess,
  GatewayGrants,
} from "@lasso/protocol"
export { Grant, Skills, Catalog }
import { Option, Schema as S } from "effect"
import { send } from "../settings/client.ts"

const { agentsDefault, privateBotsDefault } = GatewaySettings.fields
export const Policy = S.Struct({
  ...GatewaySettings.fields,
  cimd: S.optionalKey(S.Boolean),
  clientMetadataUrl: S.optionalKey(S.String),
  agentsDefault: S.optionalKey(agentsDefault),
  privateBotsDefault: S.optionalKey(privateBotsDefault),
})
const base = "/api/gateway"
const path = (id: string) => `${base}/servers/${encodeURIComponent(id)}`
const ignore = send(() => undefined)
const server = send(S.decodeUnknownSync(S.Struct({ server: GatewayView })))
export const listServers = () =>
  send(S.decodeUnknownSync(S.Struct({ servers: S.Array(GatewayView) })))("GET", `${base}/servers`)
export const saveServer = (input: GatewayInput) => server("PUT", path(input.id), input)
export const removeServer = (id: string) => ignore("DELETE", path(id))
export const refreshServer = (id: string) => server("POST", `${path(id)}/refresh`)
export const connectServer = (id: string) =>
  send(S.decodeUnknownSync(S.Struct({ authorizationUrl: S.String })))("POST", `${path(id)}/connect`)
export const disconnectServer = (id: string) => ignore("POST", `${path(id)}/disconnect`)
export const getCatalog = (id: string) => send(S.decodeUnknownSync(Catalog))("GET", path(id))
export const listGrants = () =>
  send(
    S.decodeUnknownSync(
      S.Struct({ grants: S.Array(Grant), custom: S.optionalKey(GatewayGrants.fields.custom) }),
    ),
  )("GET", `${base}/grants`)
export const changeGrant = ({ principal, kind, target, tools }: Grant, revoke: boolean) =>
  revoke
    ? ignore("DELETE", `${base}/grants`, { principal, kind, target })
    : send(S.decodeUnknownSync(S.Struct({ grant: Grant })))("PUT", `${base}/grants`, {
        principal,
        kind,
        target,
        tools,
      })
const skills = send(S.decodeUnknownSync(Skills))
export const listSkills = () => skills("GET", `${base}/skills`)
export const saveRoots = (roots: readonly string[]) =>
  skills("PUT", `${base}/skill-roots`, { roots })
export const checkMetadata = () =>
  send(S.decodeUnknownSync(S.Struct({ ok: S.Boolean, status: S.Number, problem: S.String })))(
    "POST",
    `${base}/settings/check-client-metadata`,
  )
const settings = send(S.decodeUnknownSync(Policy))
export const getPolicy = () => settings("GET", `${base}/settings`)
export const savePolicy = (input: GatewaySettingsInput) =>
  settings("PUT", `${base}/settings`, input)

export const setMode = (input: GatewayPrincipal) =>
  send(S.decodeUnknownSync(GatewayPrincipal))("PUT", `${base}/principals`, input)
export const getAccess = async (principal: string) => {
  const r = await send(S.decodeUnknownOption(GatewayAccess))(
    "GET",
    `${base}/access?principal=${encodeURIComponent(principal)}`,
  )
  if (!r.ok) return r
  return Option.isSome(r.value)
    ? { ok: true as const, value: r.value.value }
    : { ok: false as const, absent: true, reason: "not available yet" }
}
