// An enabled throne plugin supplies the hooks itself. Loading the bundled mod
// as well would run each hook twice. Cache the local check for one minute.
import { readdir, readFile } from "node:fs/promises"
import { realpathSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, relative, resolve } from "node:path"
import { FORMER_NAME } from "@throne/protocol"

const cacheMs = 60_000

export const modArgs = (dir: string | null | undefined): string[] =>
  dir ? ["--plugin-dir", dir] : []

export interface ModPluginOptions {
  /** Claude Code's config folder: CLAUDE_CONFIG_DIR, else ~/.claude. */
  readonly claudeDir?: string
  readonly now?: () => number
}

const readJson = async (file: string): Promise<unknown> =>
  JSON.parse(await readFile(file, "utf8").catch(() => "null"))

/** The names throne's plugin goes by in the account manifests: its own, its former one. */
async function syncedFromAccount(claudeDir: string): Promise<ReadonlyArray<string>> {
  const root = join(claudeDir, "plugins", "synced")
  const names = new Set<string>()
  for (const account of await readdir(root).catch(() => [] as string[])) {
    const manifest = (await readJson(join(root, account, "manifest.json")).catch(() => null)) as {
      plugins?: ReadonlyArray<{ name?: string }>
    } | null
    for (const name of ["throne", FORMER_NAME])
      if (manifest?.plugins?.some((one) => one.name === name)) names.add(name)
  }
  return [...names]
}

function canonical(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

interface Install {
  scope?: string
  projectPath?: string
}
function applies(entry: Install, cwd: string): boolean {
  if (entry?.scope === "user") return true
  if (entry?.scope !== "project" && entry?.scope !== "local") return false
  const path = entry.projectPath
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0")) return false
  const child = relative(canonical(path), cwd)
  return child !== ".." && !child.startsWith("../") && !isAbsolute(child)
}

async function pluginKey(claudeDir: string, cwd: string): Promise<string | undefined> {
  try {
    const installed = (await readJson(join(claudeDir, "plugins", "installed_plugins.json"))) as {
      plugins?: Record<string, ReadonlyArray<Install>>
    } | null
    const keys = Object.entries(installed?.plugins ?? {})
      .filter(
        ([key, entries]) =>
          (key.startsWith("throne@") || key.startsWith(`${FORMER_NAME}@`)) &&
          Array.isArray(entries) &&
          entries.some((e) => applies(e, cwd)),
      )
      .map(([key]) => key)
    for (const name of await syncedFromAccount(claudeDir)) keys.push(`${name}@synced`)
    if (keys.length === 0) return undefined
    const settings = (await readJson(join(claudeDir, "settings.json"))) as {
      enabledPlugins?: Record<string, boolean>
    } | null
    return keys.find((key) => settings?.enabledPlugins?.[key] !== false)
  } catch {
    return undefined
  }
}

export async function modPluginInstalled(claudeDir: string, cwd = process.cwd()): Promise<boolean> {
  return (await pluginKey(claudeDir, canonical(cwd))) !== undefined
}

export class ModPlugin {
  private cached: { dir: string; cwd: string; at: number; value: string | undefined } | undefined
  constructor(private readonly options: ModPluginOptions = {}) {}

  async installed(): Promise<boolean> {
    return (await this.key()) !== undefined
  }

  async key(configDir?: string, folder = process.cwd()): Promise<string | undefined> {
    const now = (this.options.now ?? Date.now)()
    const cwd = canonical(folder)
    const dir = resolve(
      cwd,
      configDir ??
        this.options.claudeDir ??
        process.env.CLAUDE_CONFIG_DIR ??
        join(homedir(), ".claude"),
    )
    if (this.cached?.dir === dir && this.cached.cwd === cwd && now - this.cached.at < cacheMs)
      return this.cached.value
    const value = await pluginKey(dir, cwd)
    this.cached = { dir, cwd, at: now, value }
    return value
  }
}
