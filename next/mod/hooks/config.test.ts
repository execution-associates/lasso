// Run with: claude plugin test next/mod
import { describe, expect, test } from "claude-code/testing"
import {
  DEFAULT_FILE,
  activeProfile,
  defaultDescription,
  followedProfile,
  parseChainText,
  parseConfig,
  serialize,
  withActive,
  withAgent,
  withChain,
  withoutAgent,
} from "./config"

const FILE = {
  gateway: { url: "https://gateway.example.test/" },
  profiles: {
    default: {
      session: ["claude-fable-5-2", "claude-opus-5-5", "deepseek/deepseek-v4-flash"],
      subagent: ["claude-sonnet-5-5"],
      fast: ["claude-haiku-5-5", "deepseek/deepseek-v4-flash"],
    },
    cheap: { session: ["deepseek/deepseek-v4-flash"] },
  },
  active: "default",
  agents: [
    { name: "deepseek", model: "deepseek/deepseek-v4-flash", description: "Bulk reading." },
    { name: "kimi", model: "moonshot/kimi-k2" },
  ],
  server: { kept: true },
}
const parsed = (v: unknown) => {
  const p = parseConfig(JSON.stringify(v))
  if (!p.ok) throw new Error(p.error)
  return p
}

describe("parsing models.json", () => {
  test("the whole schema", () => {
    const { config, warnings } = parsed(FILE)
    expect(warnings).toEqual([])
    expect(config.gateway.url).toBe("https://gateway.example.test")
    expect(config.active).toBe("default")
    expect(activeProfile(config)).toEqual(FILE.profiles.default)
    expect(config.profiles.cheap).toEqual({
      session: ["deepseek/deepseek-v4-flash"],
      subagent: [],
      fast: [],
    })
    expect(config.agents).toEqual([
      {
        name: "deepseek",
        model: "deepseek/deepseek-v4-flash",
        description: "Bulk reading.",
        prompt: null,
        effort: null,
      },
      {
        name: "kimi",
        model: "moonshot/kimi-k2",
        description: defaultDescription("moonshot/kimi-k2"),
        prompt: null,
        effort: null,
      },
    ])
  })

  test("the file a missing one is created as has no fallbacks and names no gateway", () => {
    const { config, warnings } = parsed(JSON.parse(serialize(DEFAULT_FILE)))
    expect(warnings).toEqual([])
    expect(config.gateway.url).toBe(null)
    expect(JSON.parse(serialize(DEFAULT_FILE)).gateway).toBe(undefined)
    expect(activeProfile(config)).toEqual({ session: [], subagent: [], fast: [] })
    expect(config.agents).toEqual([])
  })

  test("an empty object is no gateway override, no profile and no agents", () => {
    const { config } = parsed({})
    expect(config).toEqual({ gateway: { url: null }, profiles: {}, active: "", agents: [] })
  })

  test("text that is not a JSON object fails, with the reason", () => {
    expect(parseConfig("{ nope").ok).toBe(false)
    expect(parseConfig("[]")).toEqual({ ok: false, error: "models.json must hold a JSON object" })
  })

  test("a bad entry is skipped with a warning and the rest stands", () => {
    const { config, warnings } = parsed({
      gateway: { url: "ftp://x" },
      profiles: {
        default: { session: ["a/b", 7, "a/b", "has space"], subagent: "nope" },
        "Bad Name": {},
        broken: 3,
        none: { session: ["a/b"] },
      },
      active: "missing",
      agents: [
        { name: "ok", model: "a/b" },
        { name: "No", model: "a/b" },
        { name: "nomodel" },
        { name: "ok", model: "c/d" },
        "x",
      ],
    })
    expect(config.gateway.url).toBe(null)
    expect(config.profiles).toEqual({ default: { session: ["a/b"], subagent: [], fast: [] } })
    expect(config.active).toBe("")
    expect(activeProfile(config).session).toEqual([])
    expect(config.agents.map((a) => `${a.name}=${a.model}`)).toEqual(["ok=a/b"])
    expect(warnings.length).toBe(12)
  })

  test("an agent's optional prompt and effort", () => {
    const { config } = parsed({
      agents: [
        { name: "w", model: "a/b", prompt: "Be brief.", effort: "high" },
        { name: "v", model: "a/b", effort: "enormous" },
      ],
    })
    expect(config.agents[0]).toEqual({
      name: "w",
      model: "a/b",
      description: defaultDescription("a/b"),
      prompt: "Be brief.",
      effort: "high",
    })
    expect(config.agents[1]!.effort).toBe(null)
  })
})

describe("which profile a session follows", () => {
  const { config } = parsed(FILE)
  test("the file's active one when the environment names none", () => {
    for (const env of [undefined, null, "", "  "])
      expect(followedProfile(config, env)).toEqual({
        name: "default",
        profile: config.profiles.default,
        source: "file",
        problem: null,
      })
    expect(followedProfile({ ...config, active: "" }, undefined)).toEqual({
      name: "",
      profile: { session: [], subagent: [], fast: [] },
      source: "file",
      problem: null,
    })
  })
  test("LASSO_MODEL_PROFILE wins over the file", () => {
    expect(followedProfile(config, "cheap")).toEqual({
      name: "cheap",
      profile: config.profiles.cheap,
      source: "environment",
      problem: null,
    })
  })
  test("`none` is no fallbacks at all, with nothing to warn of", () => {
    expect(followedProfile(config, "none")).toEqual({
      name: "",
      profile: { session: [], subagent: [], fast: [] },
      source: "environment",
      problem: null,
    })
  })
  test("a name the file does not define is none too, with a problem to log", () => {
    const f = followedProfile(config, "missing")
    expect(f.name).toBe("")
    expect(f.profile).toEqual({ session: [], subagent: [], fast: [] })
    expect(f.source).toBe("environment")
    expect(f.problem).toContain('"missing"')
  })
})

describe("editing models.json", () => {
  test("switching the profile keeps every other key", () => {
    expect(withActive(FILE, "cheap")).toEqual({ ...FILE, active: "cheap" })
  })
  test("a chain typed as text, and written into a profile", () => {
    expect(parseChainText(" claude-opus-5-5, deepseek/v4 → kimi/k2 -> deepseek/v4  ")).toEqual([
      "claude-opus-5-5",
      "deepseek/v4",
      "kimi/k2",
    ])
    expect(parseChainText("")).toEqual([])
    const next = withChain(FILE, "default", "fast", ["kimi/k2"]) as typeof FILE
    expect(next.profiles.default).toEqual({ ...FILE.profiles.default, fast: ["kimi/k2"] })
    expect(next.profiles.cheap).toEqual(FILE.profiles.cheap)
    expect(next.server).toEqual({ kept: true })
    expect((withChain({}, "new", "session", ["a/b"]) as any).profiles).toEqual({
      new: { session: ["a/b"] },
    })
  })
  test("adding, changing, renaming and removing an agent keep what the mod does not own", () => {
    const raw = {
      ...FILE,
      agents: [
        {
          name: "deepseek",
          model: "deepseek/deepseek-v4-flash",
          description: "Bulk reading.",
          tools: ["Read"],
        },
      ],
    }
    const added = withAgent(raw, {
      name: "kimi",
      model: "moonshot/kimi-k2",
      description: "Long files.",
    })
    expect((added.agents as unknown[]).length).toBe(2)
    expect((added as typeof FILE).server).toEqual({ kept: true })
    const changed = withAgent(
      added,
      { name: "deep", model: "deepseek/deepseek-v5", description: "" },
      "deepseek",
    )
    expect(changed.agents).toEqual([
      { name: "deep", model: "deepseek/deepseek-v5", tools: ["Read"] },
      { name: "kimi", model: "moonshot/kimi-k2", description: "Long files." },
    ])
    expect(withoutAgent(changed, "deep").agents).toEqual([
      { name: "kimi", model: "moonshot/kimi-k2", description: "Long files." },
    ])
  })
})
