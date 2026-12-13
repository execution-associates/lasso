import { GatewayGrant, GatewayInput, GatewayTarget, type BotMcpServer } from "@lasso/protocol"
import { Schema as S } from "effect"
import { action } from "../actions.ts"
import type { Gateway } from "./catalog.ts"
import { admin } from "./http.ts"

export const botTarget = (name: string, target: string) => ({
  principal: `bot:${name}`,
  target,
  kind: "server" as const,
})
export function managed(g: GatewayGrant): BotMcpServer {
  return {
    name: g.target,
    managed: true,
    gateway: true,
    tools: g.tools,
    kind: "http",
    command: null,
    args: [],
    url: `/gw/s/${g.target}/mcp`,
    headers: {},
    env: {},
  }
}
export function gatewayActions(gateway: Gateway) {
  const db = gateway.registry
  const input = S.Struct({ id: S.String })
  const path = "gateway/servers/:id"
  return [
    action({
      name: "list_gateway_servers",
      method: "GET",
      path: "gateway/servers",
      description: "List MCP upstreams and their cached status for this administrator.",
      run: () => {
        const user = admin()
        return { servers: db.all().map((s) => gateway.view(s, user)) }
      },
    }),
    action({
      name: "set_gateway_server",
      method: "PUT",
      path,
      input: GatewayInput,
      description:
        "Register or replace an upstream MCP server. Use bearer or headers for values or references. Omit clientId for dynamic OAuth registration. Omitted credentials stay on an unchanged auth configuration.",
      run: (args) => {
        const user = admin()
        return { server: gateway.view(db.save(args, user), user) }
      },
    }),
    action({
      name: "remove_gateway_server",
      method: "DELETE",
      path,
      input,
      description: "Forget an MCP upstream, its credentials and grants.",
      run: ({ id }) => {
        admin()
        db.remove(id)
        return { ok: true }
      },
    }),
    action({
      name: "connect_gateway_server",
      method: "POST",
      path: path + "/connect",
      input,
      description: "Start OAuth for this administrator and return the authorization URL to open.",
      run: ({ id }) => {
        const user = admin()
        return gateway.credentials.start(db.get(id), user)
      },
    }),
    action({
      name: "disconnect_gateway_server",
      method: "POST",
      path: path + "/disconnect",
      input,
      description: "Forget this credential, shared or personal, for one MCP server.",
      run: ({ id }) => {
        const user = admin()
        db.disconnect(db.get(id), user)
        return { ok: true }
      },
    }),
    action({
      name: "refresh_gateway_server",
      method: "POST",
      path: path + "/refresh",
      input,
      description: "Reconnect to an MCP upstream and refresh its catalog.",
      run: async ({ id }) => {
        const user = admin()
        return { server: await gateway.refresh(db.get(id), user) }
      },
    }),
    action({
      name: "list_gateway_grants",
      method: "GET",
      path: "gateway/grants",
      description: "List the gateway grants for bots and agents.",
      run: () => {
        admin()
        return { grants: db.grants() }
      },
    }),
    action({
      name: "set_gateway_grant",
      method: "PUT",
      path: "gateway/grants",
      input: GatewayGrant,
      description:
        "Grant a server to bot:<name>, agent:<address> or agents (the default). Set tools to null for every tool or give original tool names.",
      run: (g) => {
        admin()
        return { grant: db.set(g) }
      },
    }),
    action({
      name: "remove_gateway_grant",
      method: "DELETE",
      path: "gateway/grants",
      input: GatewayTarget,
      description: "Revoke a gateway grant for a principal and target.",
      run: (g) => {
        admin()
        db.revoke(g)
        return { ok: true }
      },
    }),
  ]
}
