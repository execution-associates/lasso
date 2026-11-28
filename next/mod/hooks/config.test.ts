// Run with: claude plugin test next/mod
import { describe, expect, test } from "claude-code/testing";
import { DEFAULT_FILE, HOSTED_GATEWAY, activeProfile, defaultDescription, namedModels, parseConfig, serialize, withActive, withAgent, withoutAgent } from "./config";

const FILE = {
  gateway: { url: "https://gateway.example.test/" },
  profiles: {
    default: { session: ["claude-fable-5-2", "claude-opus-5-5", "deepseek/deepseek-v4-flash"], subagent: ["claude-sonnet-5-5"], fast: ["claude-haiku-5-5", "deepseek/deepseek-v4-flash"] },
    cheap: { session: ["deepseek/deepseek-v4-flash"] },
  },
  active: "default",
  agents: [{ name: "deepseek", model: "deepseek/deepseek-v4-flash", description: "Bulk reading." }, { name: "kimi", model: "moonshot/kimi-k2" }],
  server: { kept: true },
};
const parsed = (v: unknown) => {
  const p = parseConfig(JSON.stringify(v));
  if (!p.ok) throw new Error(p.error);
  return p;
};

describe("parsing models.json", () => {
  test("the whole schema", () => {
    const { config, warnings } = parsed(FILE);
    expect(warnings).toEqual([]);
    expect(config.gateway.url).toBe("https://gateway.example.test");
    expect(config.active).toBe("default");
    expect(activeProfile(config)).toEqual(FILE.profiles.default);
    expect(config.profiles.cheap).toEqual({ session: ["deepseek/deepseek-v4-flash"], subagent: [], fast: [] });
    expect(config.agents).toEqual([
      { name: "deepseek", model: "deepseek/deepseek-v4-flash", description: "Bulk reading.", prompt: null, effort: null },
      { name: "kimi", model: "moonshot/kimi-k2", description: defaultDescription("moonshot/kimi-k2"), prompt: null, effort: null },
    ]);
    expect(namedModels(config).sort()).toEqual(["claude-fable-5-2", "claude-haiku-5-5", "claude-opus-5-5", "claude-sonnet-5-5", "deepseek/deepseek-v4-flash", "moonshot/kimi-k2"]);
  });

  test("the file a missing one is created as changes nothing", () => {
    const { config, warnings } = parsed(JSON.parse(serialize(DEFAULT_FILE)));
    expect(warnings).toEqual([]);
    expect(config.gateway.url).toBe(HOSTED_GATEWAY);
    expect(activeProfile(config)).toEqual({ session: [], subagent: [], fast: [] });
    expect(config.agents).toEqual([]);
  });

  test("an empty object is the hosted gateway with no profile and no agents", () => {
    const { config } = parsed({});
    expect(config).toEqual({ gateway: { url: HOSTED_GATEWAY }, profiles: {}, active: "", agents: [] });
  });

  test("text that is not a JSON object fails, with the reason", () => {
    expect(parseConfig("{ nope").ok).toBe(false);
    expect(parseConfig("[]")).toEqual({ ok: false, error: "models.json must hold a JSON object" });
  });

  test("a bad entry is skipped with a warning and the rest stands", () => {
    const { config, warnings } = parsed({
      gateway: { url: "ftp://x" },
      profiles: { default: { session: ["a/b", 7, "a/b", "has space"], subagent: "nope" }, "Bad Name": {}, broken: 3 },
      active: "missing",
      agents: [{ name: "ok", model: "a/b" }, { name: "No", model: "a/b" }, { name: "nomodel" }, { name: "ok", model: "c/d" }, "x"],
    });
    expect(config.gateway.url).toBe(HOSTED_GATEWAY);
    expect(config.profiles).toEqual({ default: { session: ["a/b"], subagent: [], fast: [] } });
    expect(config.active).toBe("");
    expect(activeProfile(config).session).toEqual([]);
    expect(config.agents.map(a => `${a.name}=${a.model}`)).toEqual(["ok=a/b"]);
    expect(warnings.length).toBe(11);
  });

  test("an agent's optional prompt and effort", () => {
    const { config } = parsed({ agents: [{ name: "w", model: "a/b", prompt: "Be brief.", effort: "high" }, { name: "v", model: "a/b", effort: "enormous" }] });
    expect(config.agents[0]).toEqual({ name: "w", model: "a/b", description: defaultDescription("a/b"), prompt: "Be brief.", effort: "high" });
    expect(config.agents[1]!.effort).toBe(null);
  });
});

describe("editing models.json", () => {
  test("switching the profile keeps every other key", () => {
    expect(withActive(FILE, "cheap")).toEqual({ ...FILE, active: "cheap" });
  });
  test("adding, changing, renaming and removing an agent keep what the mod does not own", () => {
    const raw = { ...FILE, agents: [{ name: "deepseek", model: "deepseek/deepseek-v4-flash", description: "Bulk reading.", tools: ["Read"] }] };
    const added = withAgent(raw, { name: "kimi", model: "moonshot/kimi-k2", description: "Long files." });
    expect((added.agents as unknown[]).length).toBe(2);
    expect((added as typeof FILE).server).toEqual({ kept: true });
    const changed = withAgent(added, { name: "deep", model: "deepseek/deepseek-v5", description: "" }, "deepseek");
    expect(changed.agents).toEqual([{ name: "deep", model: "deepseek/deepseek-v5", tools: ["Read"] }, { name: "kimi", model: "moonshot/kimi-k2", description: "Long files." }]);
    expect(withoutAgent(changed, "deep").agents).toEqual([{ name: "kimi", model: "moonshot/kimi-k2", description: "Long files." }]);
  });
});
