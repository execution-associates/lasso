import { expect, test } from "bun:test"
import {
  askCommandNote,
  ompArgv,
  ompFallbackModels,
  ompHarness,
  ompModelSelector,
  ompOverlayText,
  ompPresetNames,
  ompPresetOverlay,
  ompRoleModels,
  parseOmpCatalog,
  splitArgs,
} from "../src/harness.ts"

test("an omp agent is told how to ask the person: lasso's note, appended to its system prompt before the prompt", () => {
  const argv = ompArgv({ prompt: "fix it", note: askCommandNote, extra: ["--smol", "x"] })
  expect(argv).toEqual([
    "omp",
    "--yolo",
    "--append-system-prompt",
    askCommandNote,
    "--smol",
    "x",
    "--",
    "fix it",
  ])
  expect(askCommandNote).toContain('lasso-ask "<one clear question>"')
  expect(askCommandNote).toContain("[lasso inbox] <ask_id> answered <choice> <text>")
  expect(ompArgv({ prompt: "fix it" })).not.toContain("--append-system-prompt")
})

test("omp's argv is the current lasso's: --yolo, the overlay first, model, thinking, advisor, the prompt after --", () => {
  expect(ompArgv({ prompt: "" })).toEqual(["omp", "--yolo"])
  expect(
    ompArgv({
      prompt: "--plan fix it",
      model: " openai-codex/gpt-5.6-sol ",
      effort: "high",
      advisor: true,
      overlay: "/h/.lasso/next/omp/x.yml",
    }),
  ).toEqual([
    "omp",
    "--yolo",
    "--config",
    "/h/.lasso/next/omp/x.yml",
    "--model",
    "openai-codex/gpt-5.6-sol",
    "--thinking",
    "high",
    "--advisor",
    "--",
    "--plan fix it",
  ])
})

test("a role's model drops only a thinking-level suffix", () => {
  expect(ompModelSelector("anthropic/claude-opus-5:high")).toBe("anthropic/claude-opus-5")
  expect(ompModelSelector("openrouter/kimi:free")).toBe("openrouter/kimi:free")
})

test("omp's models come from the host's roles, aliases first, then selectors, chains last", () => {
  const config = `
modelRoles:
  default: openai-codex/gpt-5.6-sol:medium
  slow: anthropic/claude-opus-5
task:
  agentModelOverrides:
    reviewer: anthropic/claude-fable-5
retry:
  fallbackChains:
    default:
      - google/*
      - deepseek/v4
`
  const { models, aliases } = ompRoleModels(config)
  expect(models).toEqual([
    "@default",
    "@slow",
    "openai-codex/gpt-5.6-sol",
    "anthropic/claude-opus-5",
    "anthropic/claude-fable-5",
    "deepseek/v4",
  ])
  expect(aliases["@slow"]).toBe("anthropic/claude-opus-5")
  // No file, or one that does not parse: the fallback list.
  expect(ompHarness(undefined).models).toEqual(ompFallbackModels)
  expect(ompHarness(": : not yaml [").models).toEqual(ompFallbackModels)
})

test("extra CLI args split as a shell would, with nothing expanded", () => {
  expect(splitArgs(`--add-dir "/srv/a b" --name 'it''s' a\\ b $HOME`)).toEqual([
    "--add-dir",
    "/srv/a b",
    "--name",
    "its",
    "a b",
    "$HOME",
  ])
  expect(splitArgs("   ")).toEqual([])
  expect(splitArgs(`--x ""`)).toEqual(["--x", ""])
  expect(() => splitArgs(`--x "open`)).toThrow("not closed")
  expect(() => splitArgs("--x\n--y")).toThrow("one line")
})

const presetsConfig = `
modelRoles:
  default: refuseless/deepseek-fast:high
  slow: anthropic/claude-fable:medium
  vision: google/gemini-pro
modelPresets:
  cyber:
    modelRoles:
      default: "refuseless/deepseek-abl:high,refuseless/glm-flash:high"
      slow: "@task"
    defaultThinkingLevel: high
  hidden: null
  plain:
    modelRoles:
      default: openai-codex/gpt-5.6-sol
`

test("omp lists a machine's model presets in config order, a null entry not one", () => {
  expect(ompPresetNames(presetsConfig)).toEqual(["cyber", "plain"])
  expect(ompPresetNames("not: [yaml")).toEqual([])
  expect(ompPresetNames(undefined)).toEqual([])
  expect(ompHarness(presetsConfig).presets).toEqual(["cyber", "plain"])
  expect(ompHarness(undefined).presets).toEqual([])
})

test("a preset becomes an overlay: its roles, a null for each role it leaves out, its thinking", () => {
  expect(ompPresetOverlay("cyber", presetsConfig)).toEqual({
    modelRoles: {
      default: "refuseless/deepseek-abl:high,refuseless/glm-flash:high",
      slow: "@task",
      vision: null,
    },
    defaultThinkingLevel: "high",
  })
  // The project's own preset wins whole; roles the project assigns are cleared too.
  const project = `
modelRoles:
  task: local/qwen
modelPresets:
  plain:
    modelRoles:
      default: local/llama
`
  expect(ompPresetOverlay("plain", presetsConfig, project)).toEqual({
    modelRoles: { default: "local/llama", slow: null, vision: null, task: null },
  })
  expect(() => ompPresetOverlay("nope", presetsConfig)).toThrow(/defined there: cyber, plain/)
  expect(() => ompPresetOverlay("hidden", presetsConfig)).toThrow(/not found/)
  expect(() => ompPresetOverlay("cyber", undefined)).toThrow(/defines no presets/)
})

test("the overlay text reads back as the same keys, a selector like @task kept a string", () => {
  const keys = ompPresetOverlay("cyber", presetsConfig)
  const text = ompOverlayText({ ...keys, plan: { enabled: true, defaultOnStartup: true } }, "test")
  expect(text.startsWith("# lasso's omp overlay")).toBe(true)
  expect(Bun.YAML.parse(text)).toEqual({ ...keys, plan: { enabled: true, defaultOnStartup: true } })
})

test("omp's catalog keeps the chat models that have a selector, in omp's order", () => {
  const printed = JSON.stringify({
    models: [
      {
        provider: "anthropic",
        kind: "chat",
        selector: "anthropic/claude-opus-5-5",
        name: "Claude Opus 5.5",
        contextWindow: 1_000_000,
      },
      { provider: "openai", kind: "embedding", selector: "openai/text-embedding-4" },
      { provider: "local", selector: "local/mine" },
      { provider: "broken", kind: "chat", name: "No selector" },
    ],
  })
  expect(parseOmpCatalog(printed)).toEqual([
    {
      selector: "anthropic/claude-opus-5-5",
      name: "Claude Opus 5.5",
      provider: "anthropic",
      contextWindow: 1_000_000,
    },
    { selector: "local/mine", name: "", provider: "local", contextWindow: 0 },
  ])
  expect(() => parseOmpCatalog("omp: unknown flag --json")).toThrow("did not print JSON")
  expect(() => parseOmpCatalog("{}")).toThrow("listed no models")
})
