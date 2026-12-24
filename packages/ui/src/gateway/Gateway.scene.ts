import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Menu, MenuEvents } from "@effect/ui-kit"
import { Effect } from "effect"
import { afterEach, vi } from "vitest"
import {
  listServers,
  listGrants,
  listSkills,
  checkMetadata,
  getPolicy,
  getCatalog,
  changeGrant,
} from "./client.ts"
import {
  GrantEditor,
  GrantMessage as G,
  SaveMode,
  SaveDefault,
  LoadAccess,
  LoadTools,
  ApplyGrant,
} from "./Grants.ts"
import { GatewaySkills, SkillMessage, LoadSkills, LoadWho } from "./Skills.ts"
import { FormMessage, ServerForm, SaveServer } from "./ServerForm.ts"
import {
  Callback,
  Details,
  DetailMessage,
  ServerDetails,
  Servers,
  LoadServers,
  ServerMessage as M,
  RunAction,
} from "./Servers.ts"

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
const policy = {
  agentsDefault: "custom",
  botsDefault: "all",
  codeMode: "opt_in",
  cimd: true,
  clientMetadataUrl: "https://client.example/document",
  redirectBase: "",
  callbackUrl: "",
} as const
const access = {
  policy,
  custom: ["bot:demo"],
  servers: [server],
  grants: [],
  skills: [skill],
  skillError: "",
}
const grant = { kind: "server", principal: "agents", target: "docs", tools: null } as const
const people = [{ id: "bot:demo", label: "demo" }]
const open = { ...access, custom: [], policy: { ...policy, agentsDefault: "all" as const } }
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
    const oldPolicy = { codeMode: "opt_in" as const, redirectBase: "", callbackUrl: callback }
    const skills = { roots: [skill.root], skills: [skill] }
    const grants = {
      grants: [
        grant,
        { ...grant, kind: "skill" as const, target: skill.name },
        { ...grant, tools: [] },
      ],
    }
    const answers = [{ servers: [raw] }, { ...detail, server: raw }, oldPolicy, skills, grants]
    vi.stubGlobal("fetch", async () => Response.json(answers.shift()))
    assert.deepStrictEqual(await listServers(), { ok: true, value: { servers: [server] } })
    assert.deepStrictEqual(await getCatalog(server.id), { ok: true, value: detail })
    assert.deepStrictEqual(await getPolicy(), { ok: true, value: oldPolicy })
    assert.deepStrictEqual(await listSkills(), { ok: true, value: skills })
    assert.deepStrictEqual(await listGrants(), { ok: true, value: grants })
  })
  it("decodes client metadata settings and check results", async () => {
    const result = { ok: false, status: 302, problem: "Sign-in required" }
    const answers = [policy, result]
    vi.stubGlobal("fetch", async () => Response.json(answers.shift()))
    assert.deepStrictEqual(await getPolicy(), { ok: true, value: policy })
    assert.deepStrictEqual(await checkMetadata(), { ok: true, value: result })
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
      reason: "throne's answer made no sense",
    })
  })
  it("sends a target on revoke", async () => {
    const writes: unknown[] = []
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      writes.push([url, init.method, JSON.parse(String(init.body))])
      return Response.json({ ok: true })
    })
    await changeGrant(grant, true)
    assert.deepStrictEqual(writes, [
      ["/api/gateway/grants", "DELETE", { principal: "agents", kind: "server", target: "docs" }],
    ])
  })
})
describe("Settings › Connections › MCP gateway", () => {
  it.effect("explains skill discovery and identifies broken skills", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(GatewaySkills, { principals: people })
      s.resolve(
        LoadSkills,
        SkillMessage.Loaded({
          data: {
            roots: [skill.root],
            skills: [{ ...skill, name: "broken", problem: "Unreadable SKILL.md" }, skill],
          },
        }),
      )
      s.expect(field("Skill folders")).toExist()
      s.expect(HtmlLocator.role("alert")).toHaveText("Unavailable · Unreadable SKILL.md")
      s.resolve(
        LoadWho,
        SkillMessage.LoadedWho({ who: { policy: open.policy, custom: [], grants: [] } }),
      )
      s.expect(Locator.text("Given to all agents and demo")).toExist()
    }),
  )
  it.effect("opens a skill's folder, SKILL.md first and read-only, and goes back", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(GatewaySkills, { principals: people })
      s.resolve(LoadSkills, SkillMessage.Loaded({ data: { roots: [skill.root], skills: [skill] } }))
        .resolve(LoadWho, SkillMessage.LoadedWho({ who: null }))
        .click(button("calendar"))
      s.expect(button("All skills")).toExist()
      s.click(button("All skills"))
      s.expect(field("Skill folders")).toExist()
    }),
  )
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
      s.click(button("Sign in to docs")).resolve(RunAction, M.AuthorizationStarted({ id: "docs" }))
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
  it.effect("waits for focus and connection before advancing sign-in, and supports Skip", () =>
    Effect.gen(function* () {
      const a = { ...server, auth: "oauth", status: "needs_auth", secretSet: false } as const
      const b = { ...a, id: "mail" }
      const s = yield* HtmlScene.make(Servers, {})
      s.resolve(Callback, M.LoadedCallback({ callback }))
        .resolve(LoadServers, M.Loaded({ servers: [a, b] }))
        .click(button("Sign in to all"))
        .resolve(RunAction, M.AuthorizationStarted({ id: a.id }))
      s.fireWindow("focus", {}).resolve(
        LoadServers,
        M.Loaded({ servers: [{ ...a, status: "syncing", secretSet: true }, b] }),
      )
      s.expect(Locator.text("Sign in to docs · 1 of 2")).toExist()
      s.fireWindow("focus", {})
        .resolve(LoadServers, M.Loaded({ servers: [{ ...a, status: "connected" }, b] }))
        .expectExact(RunAction)
      assert.deepStrictEqual(s.pending[0]?.command.args, { action: "Connect", server: b })
      s.resolve(RunAction, M.Completed({ error: "Allow pop-ups" }))
        .resolve(LoadServers, M.Loaded({ servers: [server, b] }))
        .click(button("Continue"))
        .resolve(RunAction, M.AuthorizationStarted({ id: b.id }))
        .click(button("Skip"))
      s.expect(button("Sign in to all")).toExist()
    }),
  )
  it.effect("skips sign-in failures and lists their reasons at the end", () =>
    Effect.gen(function* () {
      const a = {
        ...server,
        auth: "oauth",
        status: "needs_auth",
        secretSet: false,
        message: "Credentials required",
      } as const
      const b = { ...a, id: "mail" }
      const s = yield* HtmlScene.make(Servers, {})
      s.resolve(Callback, M.LoadedCallback({ callback }))
        .resolve(LoadServers, M.Loaded({ servers: [a, b] }))
        .click(button("Sign in to all"))
        .resolve(RunAction, M.StartFailed({ id: a.id, reason: "Add client ID" }))
        .expectExact(RunAction)
      assert.deepStrictEqual(s.pending[0]?.command.args, { action: "Connect", server: b })
      s.resolve(RunAction, M.StartFailed({ id: b.id, reason: "No metadata" })).resolve(
        LoadServers,
        M.Loaded({ servers: [a, b] }),
      )
      s.expect(Locator.text("docs · Add client ID")).toExist()
      s.expect(Locator.text("mail · No metadata")).toExist()
    }),
  )
  it.effect("names what each bot gets and never who else can reach it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(GrantEditor, { bot: null, principals: people, show: "all" })
      s.resolve(LoadAccess, G.Loaded({ access: open }))
      s.expect(button("All bots, Everything")).toExist()
      s.expect(button("demo, default")).toExist()
      s.expect(Locator.text("private")).toBeAbsent()
      s.click(button("demo, default"))
      s.expect(HtmlLocator.role("checkbox", { name: "Documents" })).toBeDisabled()
      s.expect(HtmlLocator.role("checkbox", { name: "calendar skill" })).toBeChecked()
    }),
  )
  it.effect("starts a bot's own access from what it has, and confirms going back", () =>
    Effect.gen(function* () {
      const id = "bot:demo"
      const s = yield* HtmlScene.make(GrantEditor, { bot: null, principals: people, show: "all" })
      s.resolve(LoadAccess, G.Loaded({ access: open }))
        .click(button("demo, default"))
        .click(HtmlLocator.role("radio", { name: "Its own" }))
        .expectExact(SaveMode)
      const copied = [
        { ...grant, principal: id },
        { kind: "skill" as const, principal: id, target: "calendar", tools: null },
      ]
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        principal: id,
        mode: "custom",
        grants: copied,
      })
      s.resolve(SaveMode, G.Reload()).resolve(
        LoadAccess,
        G.Loaded({ access: { ...open, custom: [id], grants: copied } }),
      )
      s.expect(button("demo, 1 server · 1 skill")).toExist()
      s.click(HtmlLocator.role("radio", { name: "Same as all bots" }))
        .click(button("Cancel"))
        .click(HtmlLocator.role("radio", { name: "Same as all bots" }))
        .click(button("Follow"))
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        principal: id,
        mode: "default",
        grants: [],
      })
      s.resolve(SaveMode, G.Reload()).resolve(LoadAccess, G.Loaded({ access: open }))
      s.expect(button("demo, default")).toExist()
    }),
  )
  it.effect("keeps what bots have when their default narrows to a list", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(GrantEditor, { bot: null, principals: people, show: "all" })
      s.resolve(LoadAccess, G.Loaded({ access: open }))
        .click(button("All bots, Everything"))
        .click(HtmlLocator.role("radio", { name: "Only these" }))
        .expectExact(SaveDefault)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        shared: "bots",
        everything: false,
        grants: [
          { ...grant, principal: "bots" },
          { kind: "skill", principal: "bots", target: "calendar", tools: null },
        ],
      })
      s.resolve(SaveDefault, G.Reload()).resolve(LoadAccess, G.Loaded({ access: open }))
    }),
  )
  it.effect("refreshes on focus and confirms removal", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(Servers, {})
      s.resolve(Callback, M.LoadedCallback({ callback }))
      s.resolve(LoadServers, M.Loaded({ servers: [server] }))
        .fireWindow("focus", {})
        .expectHas(LoadServers)
      s.resolve(LoadServers, M.Loaded({ servers: [server] }))
        .click(button("Documents, connected: details for docs"))
        .click(button("Actions for docs"))
        .childEmit(Menu, "gateway-menu-1", MenuEvents.Picked({ value: "Remove" }))
      s.click(button("Keep"))
        .click(button("Actions for docs"))
        .childEmit(Menu, "gateway-menu-2", MenuEvents.Picked({ value: "Remove" }))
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
  it.effect("lists trouble first and opens a server beside the list, one line a tool", () =>
    Effect.gen(function* () {
      const broken = {
        ...server,
        id: "mail",
        name: "Mail",
        status: "error",
        message: "502",
      } as const
      const s = yield* HtmlScene.make(Servers, {})
      s.resolve(Callback, M.LoadedCallback({ callback })).resolve(
        LoadServers,
        M.Loaded({ servers: [server, broken] }),
      )
      s.expect(Locator.text("1 connected · 1 error")).toExist()
      s.expect(button("Retry mail")).toExist()
      s.expect(Locator.text("502")).toExist()
      s.click(button("Documents, connected: details for docs"))
      s.expect(button("Refresh docs")).toExist()
      s.click(button("All servers"))
      s.expect(button("Refresh docs")).toBeAbsent()
    }),
  )
  it.effect("gives a tool one line, its whole description on a click, and instructions a tab", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ServerDetails, { server })
      s.resolve(
        Details,
        DetailMessage.Loaded({
          catalog: {
            server,
            instructions: "Read this",
            tools: [{ name: "read", description: "Read a page. Pass its id." }],
            prompts: [],
          },
          who: "No explicit grants",
        }),
      )
      s.expect(Locator.text("Read a page.")).toExist()
      s.click(button("read Read a page."))
      s.expect(Locator.text("Read a page. Pass its id.")).toExist()
      s.click(HtmlLocator.role("radio", { name: "Instructions" }))
      s.expect(Locator.text("Read this")).toExist()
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
      s.type(field("Extra authorization parameters"), "access_type=offline&prompt=consent")
        .type(field("Scopes"), "read, write")
        .submit(field("Name"))
        .expectExact(SaveServer)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: {
          id: "docs",
          name: "Documents",
          description: "",
          url: server.url,
          mode: "shared",
          auth: "oauth",
          enabled: true,
          authParams: { access_type: "offline", prompt: "consent" },
          scopes: ["read", "write"],
        },
      })
      s.resolve(SaveServer, FormMessage.Saved()).emitted({ _tag: "Saved" })
    }),
  )
  it.effect("ticks one tool of a large catalog for one bot, saved at once", () =>
    Effect.gen(function* () {
      const mine = { ...grant, principal: "bot:demo" }
      const s = yield* HtmlScene.make(GrantEditor, { bot: "demo", principals: [], show: "server" })
      s.resolve(LoadAccess, G.Loaded({ access: { ...access, grants: [mine] } }))
      s.expect(HtmlLocator.role("checkbox", { name: "calendar skill" })).toBeAbsent()
      s.click(button("Choose tools for docs")).expectExact(LoadTools)
      const tools = Array.from({ length: 200 }, (_, i) => ({ name: `find_${i}`, description: "" }))
      s.resolve(LoadTools, G.LoadedTools({ id: "docs", tools }))
        .click(HtmlLocator.role("checkbox", { name: "All tools, including future ones" }))
        .expectExact(ApplyGrant)
      const names = tools.map((t) => t.name)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        grant: { ...mine, tools: names },
        revoke: false,
      })
      s.resolve(ApplyGrant, G.Saved()).type(field("Find a tool"), "199")
      s.expect(Locator.text("find_198")).toBeAbsent()
      s.click(HtmlLocator.role("checkbox", { name: "find_199" })).expectExact(ApplyGrant)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        grant: { ...mine, tools: names.filter((name) => name !== "find_199") },
        revoke: false,
      })
      s.resolve(ApplyGrant, G.Saved()).expect(Locator.text("199 of 200 tools")).toExist()
    }),
  )
  it.effect("ticks servers and skills for all agents and for one agent", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(GrantEditor, {
        bot: null,
        principals: [{ id: "agent:t2", label: "Agent" }],
        show: "all",
      })
      s.resolve(LoadAccess, G.Loaded({ access }))
        .click(button("All agents, Nothing"))
        .click(HtmlLocator.role("checkbox", { name: "Documents" }))
        .expectExact(ApplyGrant)
      assert.deepStrictEqual(s.pending[0]?.command.args, { grant, revoke: false })
      s.resolve(ApplyGrant, G.Saved()).click(HtmlLocator.role("checkbox", { name: "Documents" }))
      assert.deepStrictEqual(s.pending[0]?.command.args, { grant, revoke: true })
      s.resolve(ApplyGrant, G.Saved())
        .change(combo("Choose an agent"), "agent:t2")
        .click(HtmlLocator.role("radio", { name: "Its own" }))
        .resolve(SaveMode, G.Reload())
        .resolve(LoadAccess, G.Loaded({ access: { ...access, custom: ["agent:t2"] } }))
        .click(HtmlLocator.role("checkbox", { name: "calendar skill" }))
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        grant: { kind: "skill", principal: "agent:t2", target: "calendar", tools: null },
        revoke: false,
      })
      s.resolve(ApplyGrant, G.Rejected({ reason: "Cannot grant" }))
        .resolve(LoadAccess, G.Loaded({ access }))
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Cannot grant")
    }),
  )
})
