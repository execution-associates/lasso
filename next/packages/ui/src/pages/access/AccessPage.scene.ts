import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Locator } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { type Matrix, requestOfGrant, type Upstream } from "../../domain/gate.ts"
import {
  AccessPage,
  AccessPageMessage,
  AddUpstream,
  DeleteUpstream,
  LoadMatrix,
  RestartUpstream,
  SaveAgent,
  SaveGrant,
} from "./AccessPage.ts"

const button = (name: string | RegExp) => HtmlLocator.role("button", { name })
const checkbox = (name: string) => HtmlLocator.role("checkbox", { name })
const radio = (name: string) => HtmlLocator.role("radio", { name })
/** A choice among all, named and no tools; the skills below it have choices of the same names. */
const tools = (name: string) =>
  Locator.inside(HtmlLocator.role("radiogroup", { name: "Tools" }), radio(name))
const table = HtmlLocator.role("table", { name: "Bots by servers" })

const upstream = (name: string, fields: Partial<Upstream> = {}): Upstream => ({
  name,
  spec: { kind: "stdio", command: "npx", args: ["-y", name], env: { TOKEN: "env:TOKEN" } },
  status: "running",
  detail: "",
  tools: [{ name: "search", description: "Find a page" }, { name: "fetch" }, { name: "write" }],
  pinned: ["search"],
  skills: [{ name: "style" }],
  ...fields,
})

const matrix: Matrix = {
  agents: [
    { name: "stub", sessions: 1, skills: { mode: "none" }, mode: "tools" },
    { name: "clem", sessions: 0, skills: { mode: "all" }, mode: "code" },
  ],
  upstreams: [
    upstream("docs"),
    upstream("mail", { status: "error", detail: "connect ECONNREFUSED", tools: [], skills: [] }),
  ],
  grants: [
    { agent: "stub", upstream: "docs", access: { mode: "all" }, skills: { mode: "none" } },
    {
      agent: "clem",
      upstream: "docs",
      access: { mode: "tools", tools: ["search", "fetch"] },
      skills: { mode: "none" },
    },
  ],
  skills: [{ name: "house", description: "House style" }],
}

const loaded = (shown: Matrix = matrix) => AccessPageMessage.SucceededLoadMatrix({ matrix: shown })

const scene = (shown: Matrix = matrix) =>
  Effect.map(HtmlScene.make(AccessPage, {}), (s) => s.resolve(LoadMatrix, loaded(shown)))

type Saved = Parameters<typeof SaveGrant.make>[0]

describe("AccessPage", () => {
  it.effect("shows one row per bot and one column per server: all, some or none", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.expect(table)
        .toHaveText(/stub.*1 live.*all.*none.*skills none · tools/s)
        .expect(table)
        .toHaveText(/clem.*2 of 3.*none.*skills all · code/s)
        .expect(button("stub on docs: all"))
        .toHaveAttribute("data-kind", "all")
        .expect(button("clem on docs: 2 of 3"))
        .toHaveAttribute("data-kind", "some")
        // A server that is down says so, and why.
        .expect(HtmlLocator.role("list", { name: "Servers" }))
        .toHaveText(/mail.*down.*connect ECONNREFUSED/s)
        // How a server is reached is shown; what it is handed is not.
        .expect(HtmlLocator.role("list", { name: "Servers" }))
        .toHaveText(/docs.*running · 3 tools.*npx -y docs/s)
        .expect(Locator.text("env:TOKEN"))
        .toBeAbsent()
    }),
  )

  it.effect("a change in a cell's panel is sent at once as the whole grant", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.click(button("stub on docs: all"))
        .expect(tools("All"))
        .toHaveAttribute("aria-checked", "true")
        .expect(checkbox("write"))
        .toBeChecked()
        // The server's own pin shows until this grant names its own.
        .expect(checkbox("Always load search"))
        .toBeChecked()
        .fire(checkbox("write"), "change", { checked: false })
        .expectExact(SaveGrant)
      const sent = s.pending[0]!.command.args as Saved
      assert.deepStrictEqual(sent, {
        agent: "stub",
        upstream: "docs",
        grant: { access: { mode: "tools", tools: ["search", "fetch"] }, skills: { mode: "none" } },
      })
      assert.deepStrictEqual(requestOfGrant(sent.agent, sent.upstream, sent.grant), {
        method: "PUT",
        path: "/api/gate/grants/stub/docs",
        body: { access: { mode: "tools", tools: ["search", "fetch"] }, skills: { mode: "none" } },
      })
      // Shown before gate answers, and said to be on its way.
      s.expect(button("stub on docs: 2 of 3"))
        .toExist()
        .expect(table)
        .toHaveText(/saving…/)
        .resolve(SaveGrant, AccessPageMessage.SucceededSave({ key: "stub/docs" }))
        .expect(table)
        .toHaveText(/saved/)
        // Gate's own word replaces the guess.
        .expectExact(LoadMatrix)
        .resolve(LoadMatrix, loaded())
    }),
  )

  it.effect("pins, skills and None each send the grant they leave", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.click(button("stub on docs: all")).fire(checkbox("Always load fetch"), "change", {
        checked: true,
      })
      assert.deepStrictEqual((s.pending[0]!.command.args as Saved).grant, {
        access: { mode: "all" },
        pinned: ["search", "fetch"],
        skills: { mode: "none" },
      })
      s.resolve(SaveGrant, AccessPageMessage.SucceededSave({ key: "stub/docs" })).keepPending(
        LoadMatrix,
      )
      s.fire(checkbox("style"), "change", { checked: true })
      assert.deepStrictEqual((s.pending.at(-1)!.command.args as Saved).grant, {
        access: { mode: "all" },
        pinned: ["search", "fetch"],
        skills: { mode: "named", names: ["style"] },
      })
      s.resolve(SaveGrant, AccessPageMessage.SucceededSave({ key: "stub/docs" })).keepPending(
        LoadMatrix,
      )
      s.click(tools("None"))
      const gone = s.pending.at(-1)!.command.args as Saved
      assert.strictEqual(gone.grant, null)
      assert.deepStrictEqual(requestOfGrant(gone.agent, gone.upstream, gone.grant), {
        method: "DELETE",
        path: "/api/gate/grants/stub/docs",
      })
      s.expect(button("stub on docs: none"))
        .toExist()
        .resolve(SaveGrant, AccessPageMessage.SucceededSave({ key: "stub/docs" }))
      while (s.pending.length > 0) s.resolve(LoadMatrix, loaded())
    }),
  )

  it.effect("a change gate refuses is put back and said in gate's words", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.click(button("clem on docs: 2 of 3")).click(tools("All")).expectExact(SaveGrant)
      s.expect(button("clem on docs: all"))
        .toExist()
        .resolve(
          SaveGrant,
          AccessPageMessage.FailedSave({ key: "clem/docs", reason: "unknown agent clem" }),
        )
        // Back to what gate last agreed to, with the refusal on the cell.
        .expect(button("clem on docs: 2 of 3"))
        .toExist()
        .expect(button("clem on docs: all"))
        .toBeAbsent()
        .expect(table)
        .toHaveText(/refused: unknown agent clem/)
        .expect(tools("Named"))
        .toHaveAttribute("aria-checked", "true")
        .expectExact(LoadMatrix)
        .resolve(LoadMatrix, loaded())
    }),
  )

  it.effect("a reading that crosses a change does not undo it", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.click(button("stub on docs: all")).click(tools("None")).keepPending(SaveGrant)
      s.subscription('refresh:"10 seconds"', AccessPageMessage.Ticked())
        .resolve(LoadMatrix, loaded())
        .expect(button("stub on docs: none"))
        .toExist()
        .resolve(SaveGrant, AccessPageMessage.SucceededSave({ key: "stub/docs" }))
        .resolve(
          LoadMatrix,
          loaded({ ...matrix, grants: matrix.grants.filter((grant) => grant.agent !== "stub") }),
        )
        .expect(button("stub on docs: none"))
        .toExist()
    }),
  )

  it.effect("the last column sets gate's own skills and the agent's mode", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.click(button("stub and gate's own")).click(radio("Code")).expectExact(SaveAgent)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        agent: "stub",
        mode: "code",
        skills: null,
      })
      s.expect(table)
        .toHaveText(/stub.*skills none · code/s)
        .resolve(SaveAgent, AccessPageMessage.SucceededSave({ key: "stub/" }))
        .keepPending(LoadMatrix)
      s.fire(checkbox("house"), "change", { checked: true })
      assert.deepStrictEqual(s.pending.at(-1)?.command.args, {
        agent: "stub",
        mode: null,
        skills: { mode: "named", names: ["house"] },
      })
      s.resolve(SaveAgent, AccessPageMessage.FailedSave({ key: "stub/", reason: "no such skill" }))
        .expect(table)
        .toHaveText(/refused: no such skill/)
      while (s.pending.length > 0) s.resolve(LoadMatrix, loaded())
    }),
  )

  it.effect("adds a server by command or by URL, with references for its secrets", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      const text = (name: string) => HtmlLocator.role("textbox", { name })
      s.click(button("Add a server"))
        .expect(HtmlLocator.role("form", { name: "Add a server" }))
        .toHaveText(/must be a reference, such as env:NAME.*never shown again/s)
        .type(text("Name"), "ui4-http")
        .click(radio("A URL"))
        .type(text("URL"), "http://127.0.0.1:9/mcp")
        .click(button("Add a header"))
        .type(text("Name of header 1"), "Authorization")
        .type(text("Value of header 1"), "Bearer ${env:UI4_TOKEN}")
        .click(button("Add server"))
        .expectExact(AddUpstream)
      assert.deepStrictEqual(s.pending[0]?.command.args, {
        name: "ui4-http",
        spec: {
          kind: "http",
          url: "http://127.0.0.1:9/mcp",
          headers: { Authorization: "Bearer ${env:UI4_TOKEN}" },
        },
      })
      s.resolve(
        AddUpstream,
        AccessPageMessage.FailedAddUpstream({
          reason: "Authorization must be a reference, not a literal",
        }),
      )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Authorization must be a reference, not a literal")
        .click(button("Add server"))
        .resolve(AddUpstream, AccessPageMessage.SucceededAddUpstream({ name: "ui4-http" }))
        .expectExact(LoadMatrix)
        .resolve(LoadMatrix, loaded())
        .expect(HtmlLocator.role("form", { name: "Add a server" }))
        .toBeAbsent()
      // A name gate would refuse is caught before anything is sent.
      s.click(button("Add a server")).type(text("Name"), "Bad_Name").click(button("Add server"))
      s.expectNone()
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/A server's name is 1 to 32/)
    }),
  )

  it.effect("restarts a server, and deletes one after asking once", () =>
    Effect.gen(function* () {
      const s = yield* scene()
      s.click(button("Restart mail")).expectExact(RestartUpstream)
      assert.deepStrictEqual(s.pending[0]?.command.args, { name: "mail" })
      s.resolve(RestartUpstream, AccessPageMessage.CompletedChangeUpstream({ reason: null }))
        .resolve(LoadMatrix, loaded())
        .click(button("Delete mail"))
        .expectNone()
      s.expect(Locator.text("Delete mail? Every grant on it goes too."))
        .toExist()
        .click(button("Keep"))
        .expectNone()
      s.click(button("Delete mail")).click(button("Delete")).expectExact(DeleteUpstream)
      assert.deepStrictEqual(s.pending[0]?.command.args, { name: "mail" })
      s.resolve(
        DeleteUpstream,
        AccessPageMessage.CompletedChangeUpstream({ reason: "gate did not answer" }),
      )
        .resolve(LoadMatrix, loaded())
        .expect(HtmlLocator.role("alert"))
        .toHaveText("gate did not answer")
    }),
  )

  it.effect("a lasso with no gate says so in one line and asks no more", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AccessPage, {})
      s.resolve(
        LoadMatrix,
        AccessPageMessage.FailedLoadMatrix({ reason: "HTTP 404", absent: true }),
      )
        .expect(Locator.text("Gate is not configured on this lasso."))
        .toExist()
        .expect(HtmlLocator.role("alert"))
        .toBeAbsent()
      assert.notInclude(s.subscriptions, 'refresh:"10 seconds"')
    }),
  )

  it.effect("the tool list is searched by name and by what a tool does", () =>
    Effect.gen(function* () {
      const many = Array.from({ length: 8 }, (_, index) => ({ name: `tool${index}` }))
      const s = yield* scene({
        ...matrix,
        upstreams: [
          upstream("docs", { tools: [...many, { name: "search", description: "Find a page" }] }),
        ],
      })
      const listed = HtmlLocator.role("list", { name: "Tools" })
      s.click(button("stub on docs: all"))
        .type(HtmlLocator.role("searchbox", { name: "Search docs's tools" }), "PAGE")
        .expect(listed)
        .toHaveText(/^search\s*Find a page/)
        .type(HtmlLocator.role("searchbox", { name: "Search docs's tools" }), "zzz")
        .expect(listed)
        .toHaveText("No tool matches.")
    }),
  )
})
