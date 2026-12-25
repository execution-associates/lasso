import {
  GatewayPrincipal,
  GatewaySkillRoots,
  GatewaySettingsInput,
  GatewayGrant,
  GatewayInput,
  GatewayTarget,
  type BotMcpServer,
} from "@throne/protocol"
import { Schema as S } from "effect"
import { action, ActionError } from "../actions.ts"
import { checkClientMetadata } from "./metadata.ts"
import { RpcError } from "./protocol.ts"
import type { Gateway } from "./catalog.ts"
import { admin, gatewayContext } from "./http.ts"
import { NeedsAuth } from "./registry.ts"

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
// The administrator's own access to an upstream, for a session that has only
// throne's admin tools: the same checks and credentials as /gw/s/<id>/mcp.
function adminCaller() {
  admin()
  return gatewayContext.getStore()!
}
async function upstream<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    // The same safe words /gw/s/<id>/mcp answers with: an upstream's own
    // failure text can be empty, or not the caller's to read.
    if (error instanceof ActionError) throw error
    if (error instanceof RpcError) throw new ActionError(error.message, 400)
    throw new ActionError(
      error instanceof NeedsAuth ? "Upstream needs authentication" : "Upstream unavailable",
      502,
    )
  }
}

// Named in /mcp's instructions, so "do x in parakeep" finds parakeep without
// being told to look in the gateway. Only the administrator's: an agent on the
// local /mcp sees none of them.
export function gatewayInstructions(gateway: Gateway): string {
  const caller = gatewayContext.getStore()
  if (!caller || caller.principal) return ""
  const servers = gateway.registry.all().filter((s) => s.enabled)
  if (!servers.length) return ""
  const lines = servers.map((s) => {
    const about = [s.name !== s.id ? s.name : "", s.description].filter(Boolean).join(": ")
    const signIn =
      gateway.view(s, caller.user).status !== "needs_auth"
        ? ""
        : s.auth === "oauth"
          ? " [needs sign-in: connect_gateway_server]"
          : " [needs its credential in throne's Settings]"
    return `- ${s.id}${about ? ` (${about})` : ""}${signIn}`
  })
  return `\n\nMCP servers connected through throne's gateway, usable here directly: when the person names one, or asks for what it does, call list_gateway_tools with its id for its tools and their input schemas, then call_gateway_tool with id, tool and arguments (read_gateway_resource and get_gateway_prompt for resources and prompts). Never start an agent just to reach one.\n${lines.join("\n")}`
}

const Arguments = S.optionalKey(S.Record(S.String, S.Unknown))

export function gatewayActions(gateway: Gateway) {
  const db = gateway.registry
  const input = S.Struct({ id: S.String })
  const path = "gateway/servers/:id"
  return [
    action({
      name: "list_gateway_skills",
      method: "GET",
      path: "gateway/skills",
      description: "List skill roots, files, sizes and problems.",
      run: () => {
        admin()
        return gateway.skills.list()
      },
    }),
    action({
      name: "set_gateway_skill_roots",
      method: "PUT",
      path: "gateway/skill-roots",
      input: GatewaySkillRoots,
      description: "Replace the ordered directories that contain skills.",
      run: (args) => {
        admin()
        return gateway.skills.setRoots(args.roots)
      },
    }),
    action({
      name: "get_gateway_server",
      method: "GET",
      path,
      input,
      description: "Get server status and cached instructions, tools and prompts.",
      run: (args) => {
        return gateway.detail(args.id, admin())
      },
    }),
    action({
      name: "get_gateway_settings",
      method: "GET",
      path: "gateway/settings",
      description: "Get default access for agents and bots, code mode and OAuth callback settings.",
      run: () => {
        admin()
        return db.settings()
      },
    }),
    action({
      name: "check_gateway_client_metadata",
      method: "POST",
      path: "gateway/settings/check-client-metadata",
      description:
        "Fetch and verify the saved public OAuth client metadata document without credentials.",
      run: () => {
        admin()
        return checkClientMetadata(db)
      },
    }),
    action({
      name: "set_gateway_settings",
      method: "PUT",
      path: "gateway/settings",
      input: GatewaySettingsInput,
      description:
        "Set default access for agents (agentsDefault) and bots (botsDefault), each all or custom, aggregate code mode or OAuth redirect origin, clientMetadataUrl and cimd. Empty URLs use automatic defaults.",
      run: (args) => {
        admin()
        return db.saveSettings(args)
      },
    }),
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
        "Register or replace an upstream MCP server. Only the local listener accepts credential references. Omit clientId for automatic OAuth registration. authParams are public authorization query parameters. Omitted credentials stay on an unchanged auth configuration.",
      run: async (args) => {
        const user = admin()
        if (
          gatewayContext.getStore()?.access &&
          [args.bearer, args.clientSecret, ...Object.values(args.headers ?? {})].some(
            (value) => value?.startsWith("env:") || value?.startsWith("op://"),
          )
        )
          throw new ActionError(
            "Gateway credential references can only be set on the local listener",
            403,
          )
        return { server: gateway.view(await db.save(args, user), user) }
      },
    }),
    action({
      name: "remove_gateway_server",
      method: "DELETE",
      path,
      input,
      description: "Forget an MCP upstream, its credentials and grants.",
      run: async ({ id }) => {
        admin()
        await db.remove(id)
        return { ok: true }
      },
    }),
    action({
      name: "connect_gateway_server",
      method: "POST",
      path: path + "/connect",
      input,
      description:
        "Start OAuth for this administrator and return the authorization URL to open. A browser signed in to throne finishes by itself. Otherwise, take the URL the provider redirects it to (…/gw/oauth/callback?code=…&state=…) and pass it to complete_gateway_server within a day.",
      run: ({ id }) => {
        const user = admin()
        return gateway.credentials.start(db.get(id), user)
      },
    }),
    action({
      name: "complete_gateway_server",
      method: "POST",
      path: path + "/complete",
      input: S.Struct({
        id: S.String,
        callbackUrl: S.optionalKey(S.String),
        code: S.optionalKey(S.String),
        state: S.optionalKey(S.String),
        iss: S.optionalKey(S.String),
        error: S.optionalKey(S.String),
        error_description: S.optionalKey(S.String),
      }),
      strict: true,
      description:
        "Finish a sign-in that connect_gateway_server started: pass callbackUrl, the whole URL the provider redirected to (preferred), or its code, state and iss, URL-decoded (error and error_description for a refusal). Each sign-in is taken once, so a failure means starting again.",
      run: async ({ id, callbackUrl, ...fields }) => {
        const user = admin()
        db.get(id)
        const given = Object.entries(fields).filter((f): f is [string, string] => !!f[1])
        if (callbackUrl !== undefined && given.length)
          throw new ActionError("Pass callbackUrl or its parts, not both")
        const query =
          callbackUrl === undefined
            ? new URLSearchParams(given)
            : URL.parse(callbackUrl)?.searchParams
        // An incomplete call is refused before it uses the sign-in up.
        if (!query?.get("state") || !(query.get("code") || query.get("error")))
          throw new ActionError("Pass the provider's whole redirect URL, or its code and state")
        const result = await gateway.credentials.complete(query, user, id)
        if (!result.ok) throw new ActionError(result.reason)
        // Read again: the server may have changed while the code was exchanged.
        return { server: await gateway.refresh(db.get(id), user) }
      },
    }),
    action({
      name: "disconnect_gateway_server",
      method: "POST",
      path: path + "/disconnect",
      input,
      description: "Forget this credential, shared or personal, for one MCP server.",
      run: async ({ id }) => {
        const user = admin()
        await db.disconnect(db.get(id), user)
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
        return { grants: db.grants(), custom: db.custom() }
      },
    }),
    action({
      name: "set_gateway_principal",
      method: "PUT",
      path: "gateway/principals",
      input: GatewayPrincipal,
      description:
        "Give a bot or agent its own access (custom), or reset it to the default for bots or agents, clearing its grants.",
      run: ({ principal, mode }) => {
        admin()
        return db.setPrincipal(principal, mode)
      },
    }),
    action({
      name: "get_gateway_access",
      method: "GET",
      path: "gateway/access",
      input: S.Struct({ principal: S.String }),
      description: "Get effective server, tool and skill access for a principal.",
      run: async ({ principal }) => {
        admin()
        await gateway.skills.list()
        return gateway.access(principal)
      },
    }),
    action({
      name: "set_gateway_grant",
      method: "PUT",
      path: "gateway/grants",
      input: GatewayGrant,
      description:
        "Grant a server or skill (tools must be null for skills) to bot:<name>, agent:<address>, or to agents or bots: what every agent or bot without its own access gets when that default is custom. A first grant to one bot or agent gives it access of its own holding only that grant. Set tools to null for every tool or give original tool names.",
      run: async (g) => {
        admin()
        return { grant: await db.set(g) }
      },
    }),
    action({
      name: "list_gateway_tools",
      method: "GET",
      path: path + "/tools",
      input,
      description:
        "List one enabled MCP upstream's tools with their input schemas, and its prompts, resources and resource templates, as the administrator sees them.",
      run: ({ id }) =>
        upstream(async () => {
          const rows = await gateway.visible(adminCaller(), id)
          const data = rows[0]?.data
          if (!data) throw new ActionError(`Unknown or disabled gateway server ${id}`, 404)
          return {
            tools: data.tools,
            prompts: data.prompts,
            resources: data.resources,
            resourceTemplates: data.resourceTemplates,
          }
        }),
    }),
    action({
      name: "call_gateway_tool",
      method: "POST",
      answer: true,
      path: path + "/tools/:tool",
      input: S.Struct({ id: S.String, tool: S.String, arguments: Arguments }),
      description:
        "Call a tool on an enabled MCP upstream by its own name (list_gateway_tools shows them), returning the upstream's result unchanged.",
      run: ({ id, tool, arguments: args }) =>
        upstream(() => gateway.callTool(adminCaller(), id, tool, { arguments: args ?? {} })),
    }),
    action({
      name: "read_gateway_resource",
      method: "POST",
      path: path + "/resources/read",
      input: S.Struct({ id: S.String, uri: S.String }),
      description: "Read a resource from an enabled MCP upstream by its own URI.",
      run: ({ id, uri }) =>
        upstream(() => gateway.invoke(adminCaller(), id, "resources/read", { uri })),
    }),
    action({
      name: "get_gateway_prompt",
      method: "POST",
      path: path + "/prompts/:prompt",
      input: S.Struct({ id: S.String, prompt: S.String, arguments: Arguments }),
      description: "Get a prompt from an enabled MCP upstream by its own name, with its arguments.",
      run: ({ id, prompt, arguments: args }) =>
        upstream(() =>
          gateway.invoke(adminCaller(), id, "prompts/get", {
            name: prompt,
            ...(args ? { arguments: args } : {}),
          }),
        ),
    }),
    action({
      name: "remove_gateway_grant",
      method: "DELETE",
      path: "gateway/grants",
      input: GatewayTarget,
      description:
        "Revoke a gateway grant. Individual bots and agents remain in custom mode even with no grants.",
      run: async (g) => {
        admin()
        await db.revoke(g)
        return { ok: true }
      },
    }),
  ]
}
