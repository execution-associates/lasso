import { expect, test } from "bun:test"
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  generatedAgents,
  ModelsError,
  readModels,
  validateAgents,
  writeAgents,
} from "../src/models.ts"

const agents = [{ name: "deep", model: "deepseek/v4", description: "cheap worker" }]

test("a write keeps the keys throne does not own, drops profiles, active and gateway, mode 600", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "throne-models-")), "models.json")
  await writeFile(
    path,
    JSON.stringify({
      somethingTheModKeeps: { a: 1 },
      profiles: { default: { session: [] } },
      active: "default",
      gateway: { url: "https://x" },
    }),
  )
  await writeAgents({ agents }, path)
  const file = JSON.parse(await readFile(path, "utf8"))
  expect(file).toEqual({ somethingTheModKeeps: { a: 1 }, agents })
  expect((await stat(path)).mode & 0o777).toBe(0o600)
  expect(validateAgents(await readModels(path))).toEqual(agents)
})

test("a missing or broken file reads as no agents", async () => {
  expect(validateAgents(await readModels("/nonexistent/models.json"))).toEqual([])
})

test("bad agent names and ids with spaces are refused", () => {
  expect(() => validateAgents({ agents: [{ name: "UPPER", model: "x" }] })).toThrow(ModelsError)
  expect(() => validateAgents({ agents: [{ name: "a", model: "two words" }] })).toThrow(ModelsError)
})

const codex = {
  name: "codex",
  api: "codex",
  detected: true,
  baseUrl: "",
  key: "",
  models: [{ id: "GPT-6.3/Astra__" }],
} as const

test("generated agents slug and truncate names, keeping the first match in provider order", () => {
  const long = "a".repeat(56)
  const generated = generatedAgents(
    [
      {
        ...codex,
        models: [
          ...codex.models,
          { id: "gpt--6-3-astra" },
          { id: `${long}.more` },
          { id: `${long}.other` },
        ],
      },
      { ...codex, name: "other" },
    ],
    [],
    new Set(["other", "codex"]),
  )
  expect(generated.map((agent) => agent.name)).toEqual([
    "codex-gpt-6-3-astra",
    `codex-${long}`,
    "other-gpt-6-3-astra",
  ])
  expect(generated[0]).toEqual({
    name: "codex-gpt-6-3-astra",
    model: "codex/GPT-6.3/Astra__",
    provider: "codex",
    description:
      "A general-purpose worker on codex/GPT-6.3/Astra__. Use only when asked for this model.",
  })
})

test("generated agents skip explicit names and models, unavailable and gone models, subscriptions and providers left off", () => {
  expect(
    generatedAgents(
      [
        {
          ...codex,
          models: [
            { id: "a" },
            { id: "b" },
            { id: "c", available: false },
            { id: "d", gone: true },
          ],
        },
        { ...codex, name: "claude", api: "subscription" },
        { ...codex, name: "other" },
      ],
      [
        { name: "codex-a", model: "other/x" },
        { name: "worker", model: "codex/b" },
      ],
      new Set(["codex", "claude"]),
    ),
  ).toEqual([])
})
