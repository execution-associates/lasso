import { expect, test } from "bun:test"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ModPlugin, modPluginInstalled } from "../src/modplugin.ts"

async function claudeDir(installed: unknown, settings?: unknown): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "lasso-modplugin-"))
  await mkdir(join(dir, "plugins"), { recursive: true })
  if (installed !== undefined)
    await writeFile(join(dir, "plugins", "installed_plugins.json"), JSON.stringify(installed))
  if (settings !== undefined) await writeFile(join(dir, "settings.json"), JSON.stringify(settings))
  return dir
}

const entry = (scope: string) => [{ scope, installPath: "/x", version: "0.4.0" }]

test("a user-scope lasso plugin from any marketplace counts; nothing installed does not", async () => {
  const yes = await claudeDir({
    version: 2,
    plugins: { "lasso@execution-associates": entry("user") },
  })
  const none = await claudeDir(undefined)
  const other = await claudeDir({ version: 2, plugins: { "lassoish@x": entry("user") } })
  const project = await claudeDir({ version: 2, plugins: { "lasso@x": entry("project") } })
  expect(await modPluginInstalled(yes)).toBe(true)
  expect(await modPluginInstalled(none)).toBe(false)
  expect(await modPluginInstalled(other)).toBe(false)
  expect(await modPluginInstalled(project)).toBe(false)
  for (const dir of [yes, none, other, project]) await rm(dir, { recursive: true })
})

test("one turned off in settings does not count", async () => {
  const off = await claudeDir(
    { version: 2, plugins: { "lasso@execution-associates": entry("user") } },
    { enabledPlugins: { "lasso@execution-associates": false } },
  )
  expect(await modPluginInstalled(off)).toBe(false)
  await rm(off, { recursive: true })
})

test("one synced from the person's claude.ai plugins counts, unless turned off", async () => {
  const synced = async (settings?: unknown) => {
    const dir = await claudeDir(undefined, settings)
    await mkdir(join(dir, "plugins", "synced", "acct_1"), { recursive: true })
    await writeFile(
      join(dir, "plugins", "synced", "acct_1", "manifest.json"),
      JSON.stringify({ plugins: [{ name: "subagent-models" }, { name: "lasso" }] }),
    )
    return dir
  }
  const yes = await synced()
  const off = await synced({ enabledPlugins: { "lasso@synced": false } })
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
    JSON.stringify({ version: 2, plugins: { "lasso@e": entry("user") } }),
  )
  now = 30_000
  expect(await plugin.installed()).toBe(false)
  now = 61_000
  expect(await plugin.installed()).toBe(true)
  await rm(dir, { recursive: true })
})
