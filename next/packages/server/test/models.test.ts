import { expect, test } from "bun:test"
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ModelsError, readModels, validateAgents, writeAgents } from "../src/models.ts"

const agents = [{ name: "deep", model: "deepseek/v4", description: "cheap worker" }]

test("a write keeps the keys lasso does not own, drops profiles, active and gateway, mode 600", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "lasso-models-")), "models.json")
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
