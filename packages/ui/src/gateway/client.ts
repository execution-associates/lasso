import {
  GatewayInput,
  GatewayView,
  GatewayGrant as Grant,
  GatewaySkills as Skills,
  GatewayServerDetail as Catalog,
  GatewaySettings as Policy,
} from "@lasso/protocol"
export { Grant, Skills, Catalog, Policy }
import { Schema as S } from "effect"
import { send } from "../settings/client.ts"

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
  send(S.decodeUnknownSync(S.Struct({ grants: S.Array(Grant) })))("GET", `${base}/grants`)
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
const settings = send(S.decodeUnknownSync(Policy))
export const getPolicy = () => settings("GET", `${base}/settings`)
export const savePolicy = (input: Pick<typeof Policy.Type, "codeMode" | "redirectBase">) =>
  settings("PUT", `${base}/settings`, input)
