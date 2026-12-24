import { makeSessionMod } from "../src/session-mod.ts"
import { expect, test } from "bun:test"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ModPlugin, modPluginInstalled } from "../src/modplugin.ts"

async function claudeDir(installed: unknown, settings?: unknown): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "throne-modplugin-"))
  await mkdir(join(dir, "plugins"), { recursive: true })
  if (installed !== undefined)
    await writeFile(join(dir, "plugins", "installed_plugins.json"), JSON.stringify(installed))
  if (settings !== undefined) await writeFile(join(dir, "settings.json"), JSON.stringify(settings))
  return dir
}

const entry = (scope: string) => [{ scope, installPath: "/x", version: "0.4.0" }]

test("a user-scope throne plugin counts regardless of source", async () => {
  const yes = await claudeDir({
    version: 2,
    plugins: { "throne@execution-associates": entry("user") },
  })
  const none = await claudeDir(undefined)
  const other = await claudeDir({ version: 2, plugins: { "throneish@x": entry("user") } })
  const project = await claudeDir({ version: 2, plugins: { "throne@x": entry("project") } })
  expect(await modPluginInstalled(yes)).toBe(true)
  expect(await modPluginInstalled(none)).toBe(false)
  expect(await modPluginInstalled(other)).toBe(false)
  expect(await modPluginInstalled(project)).toBe(false)
  for (const dir of [yes, none, other, project]) await rm(dir, { recursive: true })
})

test("one turned off in settings does not count", async () => {
  const off = await claudeDir(
    { version: 2, plugins: { "throne@execution-associates": entry("user") } },
    { enabledPlugins: { "throne@execution-associates": false } },
  )
  expect(await modPluginInstalled(off)).toBe(false)
  await rm(off, { recursive: true })
})

test("an account manifest counts unless the plugin is disabled", async () => {
  const synced = async (settings?: unknown) => {
    const dir = await claudeDir(undefined, settings)
    await mkdir(join(dir, "plugins", "synced", "acct_1"), { recursive: true })
    await writeFile(
      join(dir, "plugins", "synced", "acct_1", "manifest.json"),
      JSON.stringify({ plugins: [{ name: "subagent-models" }, { name: "throne" }] }),
    )
    return dir
  }
  const yes = await synced()
  const off = await synced({ enabledPlugins: { "throne@synced": false } })
  expect(await modPluginInstalled(yes)).toBe(true)
  expect(await modPluginInstalled(off)).toBe(false)
  for (const dir of [yes, off]) await rm(dir, { recursive: true })
})

test("the answer is kept for a minute", async () => {
  const dir = await claudeDir(undefined)
  let now = 0
  const plugin = new ModPlugin({ claudeDir: dir, now: () => now })
  expect(await plugin.installed()).toBe(false)
  await writeFile(
    join(dir, "plugins", "installed_plugins.json"),
    JSON.stringify({ version: 2, plugins: { "throne@e": entry("user") } }),
  )
  now = 30_000
  expect(await plugin.installed()).toBe(false)
  now = 61_000
  expect(await plugin.installed()).toBe(true)
  await rm(dir, { recursive: true })
})

test("sessionMod checks the session config, reports a plugin once and always honors a dev override", async () => {
  const config = await claudeDir({ plugins: { "throne@mine": entry("user") } })
  const root = join(import.meta.dir, "../../../mod")
  const env: Record<string, string> = { THRONE_MOD_DIR: root, CLAUDE_CONFIG_DIR: config }
  const logs: string[] = []
  const sessionMod = makeSessionMod(
    async () => {
      throw new Error("unexpected remote")
    },
    env,
    (line) => logs.push(line),
  )
  try {
    expect(await sessionMod(null, { cwd: config })).toBeNull()
    expect(await sessionMod(null, { cwd: config })).toBeNull()
    expect(await sessionMod(null, { cwd: config, configDir: join(config, "bot") })).toBe(root)
    expect(await sessionMod(null, { cwd: config })).toBeNull()
    expect(logs).toEqual(["throne mod: enabled throne@mine takes precedence"])
    env.THRONE_DEV_MOD_DIR = "/checkout/mod"
    expect(await sessionMod(null, { cwd: config })).toBeNull()
    env.THRONE_DEV_MOD_DIR = root
    expect(await sessionMod(null, { cwd: config })).toBe(root)
    expect(logs).toHaveLength(1)
  } finally {
    await rm(config, { recursive: true })
  }
})

test("project and local installations apply only inside the project, including on cached checks", async () => {
  for (const scope of ["project", "local"]) {
    const dir = await claudeDir({
      plugins: { "throne@mine": [{ scope, projectPath: "/work/repo" }] },
    })
    try {
      const plugin = new ModPlugin({ claudeDir: dir })
      expect(await plugin.key(undefined, "/work/repo")).toBe("throne@mine")
      expect(await plugin.key(undefined, "/work/repo/src")).toBe("throne@mine")
      expect(await plugin.key(undefined, "/work/repo-other")).toBeUndefined()
      expect(await plugin.key(undefined, "/work")).toBeUndefined()
      await writeFile(
        join(dir, "settings.json"),
        JSON.stringify({ enabledPlugins: { "throne@mine": false } }),
      )
      expect(await modPluginInstalled(dir, "/work/repo/src")).toBe(false)
    } finally {
      await rm(dir, { recursive: true })
    }
  }
})
