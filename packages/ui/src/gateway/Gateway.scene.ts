import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { afterEach, vi } from "vitest"
import { changeGatewayServer } from "../bot/client.ts"
import {
  listServers,
  listGrants,
  listSkills,
  getPolicy,
  getCatalog,
  changeGrant,
} from "./client.ts"
import {
  loadBotGrants,
  GrantEditor,
  GrantMessage as G,
  LoadAccess,
  LoadTools,
  ApplyGrant,
} from "./Grants.ts"
import { FormMessage, ServerForm, SaveServer } from "./ServerForm.ts"
import { Callback, Servers, LoadServers, ServerMessage as M, RunAction } from "./Servers.ts"

const server = {
  id: "docs",
  name: "Documents",
  description: "",
  url: "https://docs.example.org/mcp",
  enabled: true,
  auth: "bearer",
  mode: "shared",
  createdAt: 1,
  updatedAt: 1,
  secretSet: true,
  clientSecretSet: false,
  status: "connected",
  message: "connected",
  toolCount: 200,
  promptCount: 0,
  lastSync: null,
} as const
const skill = {
  name: "calendar",
  description: "Time",
  root: "/skills",
  files: 1,
  bytes: 100,
  problem: "",
}
const access = { servers: [server], grants: [], skills: [skill], skillError: "" }
const grant = { kind: "server", principal: "agents", target: "docs", tools: null } as const
const button = (name: string) => HtmlLocator.role("button", { name })
const field = (name: string) => HtmlLocator.role("textbox", { name })
const combo = (name: string) => HtmlLocator.role("combobox", { name })
const callback = "https://example.org/gw/oauth/callback"
afterEach(() => vi.unstubAllGlobals())

describe("MCP gateway requests", () => {
  it("decodes the public catalog, grants, policy and skills and discards unknown credential fields", async () => {
    const raw = {
      ...server,
      bearer: "private",
      clientSecret: "private",
      headers: { key: "private" },
    }
    const detail = {
      server,
      instructions: "Read this",
      tools: [{ name: "read", description: "Read" }],
      prompts: [],
    }
    const policy = { codeMode: "opt_in" as const, redirectBase: "", callbackUrl: callback }
    const skills = { roots: [skill.root], skills: [skill] }
    const grants = {
      grants: [
        grant,
        { ...grant, kind: "skill" as const, target: skill.name },
        { ...grant, tools: [] },
      ],
    }
    const answers = [{ servers: [raw] }, { ...detail, server: raw }, policy, skills, grants]
    vi.stubGlobal("fetch", async () => Response.json(answers.shift()))
    assert.deepStrictEqual(await listServers(), { ok: true, value: { servers: [server] } })
    assert.deepStrictEqual(await getCatalog(server.id), { ok: true, value: detail })
    assert.deepStrictEqual(await getPolicy(), { ok: true, value: policy })
    assert.deepStrictEqual(await listSkills(), { ok: true, value: skills })
    assert.deepStrictEqual(await listGrants(), { ok: true, value: grants })
  })
  it("distinguishes a missing endpoint from invalid data", async () => {
    vi.stubGlobal("fetch", async () => Response.json({}, { status: 404 }))
    assert.deepStrictEqual(await getPolicy(), {
      ok: false,
      absent: true,
      reason: "not available yet",
    })
    vi.stubGlobal("fetch", async () => Response.json({ grants: [{ ...grant, tools: "all" }] }))
    assert.deepStrictEqual(await listGrants(), {
      ok: false,
      absent: false,
      reason: "lasso's answer made no sense",
    })
  })
  it("excludes local servers, revoked entries and the gateway skill endpoint", async () => {
    const entry = {
      name: "docs",
      managed: true,
      gateway: true,
      kind: "http",
      command: null,
      args: [],
      headers: {},
      env: {},
      url: "/gw/s/docs/mcp",
      tools: ["read"],
    }
    vi.stubGlobal("fetch", async () =>
      Response.json({
        servers: [
          entry,
          { ...entry, name: "local", gateway: false },
          { ...entry, name: "old", granted: false },
          { ...entry, name: "skills", url: "http://localhost/gw/skills/mcp" },
        ],
      }),
    )
    assert.deepStrictEqual(await loadBotGrants("demo"), {
      ok: true,
      value: { grants: [{ ...grant, principal: "bot:demo", tools: ["read"] }] },
    })
  })
  it("uses gateway-only writes in bot settings and sends a target on revoke", async () => {
    const writes: unknown[] = []
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      writes.push([url, init.method, JSON.parse(String(init.body))])
      return Response.json({ ok: true })
    })
    await changeGatewayServer("demo", "docs", [])
    await changeGatewayServer("demo", "docs", undefined)
    await changeGrant(grant, true)
    assert.deepStrictEqual(writes, [
      ["/api/bots/demo/mcp/docs", "PUT", { gateway: true, tools: [] }],
      ["/api/bots/demo/mcp/docs", "DELETE", { gateway: true }],
      ["/api/gateway/grants", "DELETE", { principal: "agents", kind: "server", target: "docs" }],
    ])
  })
})
describe("Settings › MCP gateway", () => {
  it.effect("syncs the cleared catalog once after a successful OAuth callback", () =>
    Effect.gen(function* () {
      const oauth = {
        ...server,
        auth: "oauth" as const,
        status: "needs_auth" as const,
        secretSet: false,
      }
      const s = yield* HtmlScene.make(Servers, {})
      s.resolve(Callback, M.LoadedCallback({ callback })).resolve(
        LoadServers,
        M.Loaded({ servers: [oauth] }),
      )
      s.click(button("Connect docs")).resolve(RunAction, M.AuthorizationStarted({ id: "docs" }))
      s.fireWindow("focus", {})
        .resolve(
          LoadServers,
          M.Loaded({ servers: [{ ...oauth, secretSet: true, status: "error" }] }),
        )
        .expectExact(RunAction)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        action: "Refresh",
        server: { ...oauth, secretSet: true, status: "error" },
      })
      s.resolve(RunAction, M.Completed({ error: "" })).resolve(
        LoadServers,
        M.Loaded({ servers: [{ ...oauth, secretSet: true, status: "error" }] }),
      )
    }),
  )
  it.effect("refreshes on focus and confirms removal", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Servers, {})
      s.resolve(Callback, M.LoadedCallback({ callback }))
      s.resolve(LoadServers, M.Loaded({ servers: [server] }))
        .fireWindow("focus", {})
        .expectHas(LoadServers)
      s.resolve(LoadServers, M.Loaded({ servers: [server] })).click(button("Remove docs"))
      s.click(button("Keep"))
        .click(button("Remove docs"))
        .click(button("Remove"))
        .expectHas(RunAction)
      assert.deepStrictEqual(
        s.pending.find((x) => x.command.name === RunAction.name)?.command.args,
        { action: "Remove", server },
      )
      s.resolve(RunAction, M.Completed({ error: "" })).resolve(
        LoadServers,
        M.Loaded({ servers: [] }),
      )
    }),
  )
  it.effect("keeps a saved bearer token by omission", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ServerForm, { server, ids: [server.id], callback })
      s.expect(HtmlLocator.label("Bearer token")).toHaveAttribute("type", "password")
      s.submit(HtmlLocator.role("form", { name: "Edit server" })).expectExact(SaveServer)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: {
          id: "docs",
          name: "Documents",
          description: "",
          url: server.url,
          mode: "shared",
          auth: "bearer",
          enabled: true,
        },
      })
      s.resolve(SaveServer, FormMessage.Failed({ reason: "Refused" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Refused")
    }),
  )
  it.effect("only submits credentials for the selected auth method", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ServerForm, { server: null, ids: [], callback })
      s.type(field("Server ID"), "docs")
        .type(field("Name"), "Documents")
        .type(field("Server URL"), server.url)
      s.change(combo("Authentication"), "bearer")
        .type(HtmlLocator.label("Bearer token"), "env:EXAMPLE")
        .change(combo("Authentication"), "oauth")
      s.expect(Locator.text(callback)).toExist()
      s.type(field("Scopes"), "read, write").submit(field("Name")).expectExact(SaveServer)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: {
          id: "docs",
          name: "Documents",
          description: "",
          url: server.url,
          mode: "shared",
          auth: "oauth",
          enabled: true,
          scopes: ["read", "write"],
        },
      })
      s.resolve(SaveServer, FormMessage.Saved()).emitted({ _tag: "Saved" })
    }),
  )
  it.effect("filters a large catalog and saves the original tool name for one bot", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(GrantEditor, { bot: "demo", principals: [] })
      s.resolve(LoadAccess, G.Loaded({ access }))
        .click(button("Restrict tools for docs"))
        .expectExact(LoadTools)
      const tools = Array.from({ length: 200 }, (_, i) => ({ name: `find_${i}`, description: "" }))
      s.resolve(LoadTools, G.LoadedTools({ id: "docs", tools })).type(field("Search tools"), "199")
      s.expect(Locator.text("find_198")).toBeAbsent()
      s.click(HtmlLocator.role("checkbox", { name: "find_199" }))
        .click(button("Save grant"))
        .expectExact(ApplyGrant)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        bot: "demo",
        grant: { ...grant, principal: "bot:demo", tools: ["find_199"] },
        revoke: false,
      })
      s.resolve(
        ApplyGrant,
        G.Saved({ grant: { ...grant, principal: "bot:demo", tools: ["find_199"] }, revoke: false }),
      )
        .expect(Locator.text("1 tool"))
        .toExist()
    }),
  )
  it.effect("separates agent defaults, individual skills and all-tools grants", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(GrantEditor, {
        bot: null,
        principals: [
          { id: "agents", label: "All agents (default)" },
          { id: "agent:t2", label: "Agent" },
        ],
      })
      s.resolve(LoadAccess, G.Loaded({ access }))
        .click(button("Grant server docs"))
        .expectExact(ApplyGrant)
      assert.deepStrictEqual(s.pending[0]?.command.args, { bot: null, grant, revoke: false })
      s.resolve(ApplyGrant, G.Saved({ grant, revoke: false })).click(button("Revoke server docs"))
      assert.deepStrictEqual(s.pending[0]?.command.args, { bot: null, grant, revoke: true })
      s.resolve(ApplyGrant, G.Saved({ grant, revoke: true }))
        .change(combo("Grant access to"), "agent:t2")
        .click(button("Grant skill calendar"))
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        bot: null,
        grant: { kind: "skill", principal: "agent:t2", target: "calendar", tools: null },
        revoke: false,
      })
      s.resolve(ApplyGrant, G.Failed({ reason: "Cannot grant" }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Cannot grant")
    }),
  )
})
