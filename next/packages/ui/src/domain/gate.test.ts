import { describe, expect, it } from "vitest"
import {
  cellOf,
  checkUpstream,
  draftOfGrant,
  emptyUpstream,
  type Grant,
  grantOf,
  type Matrix,
  reachOf,
  requestOfGrant,
  skillsText,
  type Upstream,
  withAccess,
  withDefaultPins,
  withGrant,
  withPin,
  withSkill,
  withSkillMode,
  withTool,
} from "./gate.ts"

export const upstream = (name: string, fields: Partial<Upstream> = {}): Upstream => ({
  name,
  spec: { kind: "stdio", command: "npx", args: ["-y", "server"] },
  status: "running",
  detail: "",
  tools: [{ name: "search" }, { name: "fetch" }, { name: "write" }],
  pinned: ["search"],
  skills: [{ name: "style" }, { name: "review" }],
  ...fields,
})

const grant = (fields: Partial<Grant> = {}): Grant => ({
  agent: "stub",
  upstream: "docs",
  access: { mode: "all" },
  skills: { mode: "none" },
  ...fields,
})

const docs = upstream("docs")

describe("a cell of the matrix", () => {
  it("says all, some with how many, or none", () => {
    expect(cellOf(undefined, docs)).toEqual({ kind: "none", text: "none" })
    expect(cellOf(grant(), docs)).toEqual({ kind: "all", text: "all" })
    expect(cellOf(grant({ access: { mode: "tools", tools: ["search", "fetch"] } }), docs)).toEqual({
      kind: "some",
      text: "2 of 3",
    })
    expect(cellOf(grant({ access: { mode: "tools", tools: [] } }), docs).text).toBe("none")
    expect(
      cellOf(grant({ access: { mode: "tools", tools: [] }, skills: { mode: "all" } }), docs).text,
    ).toBe("skills only")
  })
})

describe("changing a grant", () => {
  it("unticking one tool of all names the rest", () => {
    expect(withTool(draftOfGrant(grant()), docs, "write", false).access).toEqual({
      mode: "tools",
      tools: ["search", "fetch"],
    })
  })

  it("ticking a tool where there was no grant grants that tool alone", () => {
    const draft = withTool(draftOfGrant(undefined), docs, "fetch", true)
    expect(requestOfGrant("stub", "docs", draft)).toEqual({
      method: "PUT",
      path: "/api/gate/grants/stub/docs",
      body: { access: { mode: "tools", tools: ["fetch"] }, skills: { mode: "none" } },
    })
  })

  it("none, and a draft that grants nothing, delete the grant", () => {
    expect(withAccess(draftOfGrant(grant()), docs, "none")).toBeNull()
    expect(requestOfGrant("stub", "docs", null)).toEqual({
      method: "DELETE",
      path: "/api/gate/grants/stub/docs",
    })
    const emptied = withTool(
      draftOfGrant(grant({ access: { mode: "tools", tools: ["fetch"] } })),
      docs,
      "fetch",
      false,
    )
    expect(requestOfGrant("stub", "docs", emptied).method).toBe("DELETE")
  })

  it("named starts from what all granted, and all forgets the list", () => {
    const named = withAccess(draftOfGrant(grant()), docs, "tools")
    expect(named?.access).toEqual({ mode: "tools", tools: ["search", "fetch", "write"] })
    expect(withAccess(named!, docs, "all")?.access).toEqual({ mode: "all" })
  })

  it("a pin starts from the server's own and becomes the grant's list", () => {
    const pinned = withPin(draftOfGrant(grant()), docs, "fetch", true)
    expect(pinned.pinned).toEqual(["search", "fetch"])
    expect(withPin(pinned, docs, "search", false).pinned).toEqual(["fetch"])
    expect(requestOfGrant("stub", "docs", pinned).body).toEqual({
      access: { mode: "all" },
      pinned: ["search", "fetch"],
      skills: { mode: "none" },
    })
    expect("pinned" in withDefaultPins(pinned)).toBe(false)
  })

  it("skills are all, named or none", () => {
    const all = ["style", "review"]
    expect(withSkillMode({ mode: "all" }, all, "named")).toEqual({ mode: "named", names: all })
    expect(withSkill({ mode: "all" }, all, "review", false)).toEqual({
      mode: "named",
      names: ["style"],
    })
    expect(withSkill({ mode: "none" }, all, "style", true)).toEqual({
      mode: "named",
      names: ["style"],
    })
    expect(skillsText({ mode: "named", names: ["style"] }, 2)).toBe("1 of 2")
    expect(skillsText({ mode: "named", names: [] }, 2)).toBe("none")
    expect(skillsText({ mode: "all" }, 2)).toBe("all")
  })

  it("the matrix shows the change before gate has answered", () => {
    const matrix: Matrix = { agents: [], upstreams: [docs], grants: [grant()], skills: [] }
    const changed = withGrant(matrix, "stub", "docs", {
      access: { mode: "tools", tools: ["fetch"] },
      skills: { mode: "none" },
    })
    expect(grantOf(changed, "stub", "docs")?.access).toEqual({ mode: "tools", tools: ["fetch"] })
    expect(withGrant(matrix, "stub", "docs", null).grants).toEqual([])
  })
})

describe("a new server", () => {
  const draft = { ...emptyUpstream, name: "github" }

  it("a stdio server is a command, its arguments and its environment", () => {
    expect(
      checkUpstream({
        ...draft,
        command: " npx ",
        args: "-y\n\n@modelcontextprotocol/server-github\n",
        pairs: [
          { name: "GITHUB_TOKEN", value: "env:GITHUB_TOKEN" },
          { name: "", value: "" },
        ],
      }),
    ).toEqual({
      ok: true,
      upstream: {
        name: "github",
        spec: {
          kind: "stdio",
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-github"],
          env: { GITHUB_TOKEN: "env:GITHUB_TOKEN" },
        },
      },
    })
  })

  it("an http server is a URL and its headers", () => {
    expect(
      checkUpstream({
        ...draft,
        kind: "http",
        url: "https://docs.example.com/mcp",
        pairs: [{ name: "Authorization", value: "Bearer ${env:DOCS_TOKEN}" }],
      }),
    ).toEqual({
      ok: true,
      upstream: {
        name: "github",
        spec: {
          kind: "http",
          url: "https://docs.example.com/mcp",
          headers: { Authorization: "Bearer ${env:DOCS_TOKEN}" },
        },
      },
    })
    expect(checkUpstream({ ...draft, kind: "http", url: "docs.example.com" })).toMatchObject({
      ok: false,
      field: "url",
    })
  })

  it("names the first thing wrong", () => {
    expect(checkUpstream({ ...draft, name: "Git_Hub", command: "x" })).toMatchObject({
      ok: false,
      field: "name",
    })
    expect(checkUpstream(draft)).toMatchObject({ ok: false, field: "command" })
    expect(
      checkUpstream({ ...draft, command: "x", pairs: [{ name: "A", value: "" }] }),
    ).toMatchObject({ ok: false, field: "pairs" })
    expect(
      checkUpstream({
        ...draft,
        command: "x",
        pairs: [
          { name: "A", value: "env:A" },
          { name: "A", value: "env:B" },
        ],
      }),
    ).toMatchObject({ ok: false, field: "pairs" })
  })

  it("how a server is reached is said without its environment or headers", () => {
    expect(reachOf({ kind: "stdio", command: "npx", args: ["-y", "x"], env: { T: "env:T" } })).toBe(
      "npx -y x",
    )
    expect(reachOf({ kind: "http", url: "https://a.example/mcp", headers: { A: "env:A" } })).toBe(
      "https://a.example/mcp",
    )
  })
})
