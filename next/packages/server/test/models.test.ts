import { expect, test } from "bun:test"
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ModelsError, readModels, validateModels, writeModels } from "../src/models.ts"

const good = {
  gateway: { url: "https://gateway.example.com" },
  profiles: {
    default: { session: ["claude-fable-5-2", "claude-opus-5-5"], subagent: [], fast: [] },
  },
  active: "default",
  agents: [{ name: "deep", model: "deepseek/v4", description: "cheap worker" }],
}

test("a write keeps the keys lasso does not own, mode 600, and reads back", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "lasso-models-")), "models.json")
  await writeFile(path, JSON.stringify({ somethingTheModKeeps: { a: 1 }, active: "old" }))
  await writeModels(good, path)
  const file = JSON.parse(await readFile(path, "utf8"))
  expect(file.somethingTheModKeeps).toEqual({ a: 1 })
  expect(file.active).toBe("default")
  expect((await stat(path)).mode & 0o777).toBe(0o600)
  expect(validateModels(await readModels(path))).toMatchObject({ active: "default" })
})

test("a missing or broken file reads as empty settings", async () => {
  expect(validateModels(await readModels("/nonexistent/models.json"))).toEqual({
    gateway: { url: "" },
    profiles: {},
    active: null,
    agents: [],
  })
})

test("bad names, ids with spaces, a missing active profile and a plain-http gateway are refused", () => {
  const bad = (change: Record<string, unknown>) => () => validateModels({ ...good, ...change })
  expect(bad({ profiles: { "Bad Name": {} }, active: null })).toThrow(ModelsError)
  expect(bad({ profiles: { default: { session: ["two words"] } } })).toThrow(ModelsError)
  expect(bad({ active: "missing" })).toThrow(ModelsError)
  expect(bad({ agents: [{ name: "UPPER", model: "x" }] })).toThrow(ModelsError)
  expect(bad({ gateway: { url: "http://gateway.example.com" } })).toThrow(ModelsError)
  expect(bad({ gateway: { url: "http://127.0.0.1:8787" } })).not.toThrow()
})
