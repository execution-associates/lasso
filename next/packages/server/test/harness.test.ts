import { expect, test } from "bun:test"
import {
  ompArgv,
  ompFallbackModels,
  ompHarness,
  ompModelSelector,
  ompRoleModels,
  splitArgs,
} from "../src/harness.ts"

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
