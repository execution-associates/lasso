// Run with: claude plugin test next/mod
import { describe, expect, test } from "claude-code/testing"
import {
  DEFAULT_FILE,
  defaultDescription,
  parseConfig,
  serialize,
  withAgent,
  withoutAgent,
} from "./config"

const FILE = {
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

  test("the file a missing one is created as has no agents, no profiles and no gateway", () => {
    const { config, warnings } = parsed(JSON.parse(serialize(DEFAULT_FILE)))
    expect(warnings).toEqual([])
    expect(JSON.parse(serialize(DEFAULT_FILE))).toEqual({ agents: [] })
    expect(config.agents).toEqual([])
  })

  test("an empty object is no agents", () => {
    const { config } = parsed({})
    expect(config).toEqual({ agents: [] })
  })

  test("profiles and an active one an older file holds are not the mod's, and say nothing", () => {
    const { config, warnings } = parsed({
      profiles: { default: { session: ["a/b"] } },
      active: "default",
      agents: FILE.agents,
    })
    expect(warnings).toEqual([])
    expect(config.agents.map((a) => a.name)).toEqual(["deepseek", "kimi"])
  })

  test("text that is not a JSON object fails, with the reason", () => {
    expect(parseConfig("{ nope").ok).toBe(false)
    expect(parseConfig("[]")).toEqual({ ok: false, error: "models.json must hold a JSON object" })
  })

  test("a bad entry is skipped with a warning and the rest stands", () => {
    const { config, warnings } = parsed({
      gateway: { url: "https://an-old-file.example" },
      agents: [
        { name: "ok", model: "a/b" },
        { name: "No", model: "a/b" },
        { name: "nomodel" },
        { name: "ok", model: "c/d" },
        "x",
      ],
    })
    expect(config.agents.map((a) => `${a.name}=${a.model}`)).toEqual(["ok=a/b"])
    expect(warnings.length).toBe(4)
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

describe("editing models.json", () => {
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
