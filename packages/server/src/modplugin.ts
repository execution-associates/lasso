// Whether the person has the lasso mod as a plugin: installed from a marketplace
// that lists it as `lasso` (the Execution Associates one), or synced from their
// claude.ai account's plugins. When they do, Claude Code loads it in every
// session and lasso does not also hand it `--plugin-dir`, which would load a
// second copy. Read from Claude Code's own files, cached for a minute.
import { readdir, readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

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

/** The account's synced plugins (`plugins/synced/<account>/manifest.json`) list one named lasso. */
async function syncedFromAccount(claudeDir: string): Promise<boolean> {
  const root = join(claudeDir, "plugins", "synced")
  for (const account of await readdir(root).catch(() => [] as string[])) {
    const manifest = (await readJson(join(root, account, "manifest.json")).catch(() => null)) as {
      plugins?: ReadonlyArray<{ name?: string }>
    } | null
    if (manifest?.plugins?.some((one) => one.name === "lasso")) return true
  }
  return false
}

/**
 * True when a `lasso@<marketplace>` plugin is installed at user scope, or the
 * account syncs one (`lasso@synced`), and it is not turned off in the user's
 * settings (`enabledPlugins` false).
 */
export async function modPluginInstalled(claudeDir: string): Promise<boolean> {
  try {
    const installed = (await readJson(join(claudeDir, "plugins", "installed_plugins.json"))) as {
      plugins?: Record<string, ReadonlyArray<{ scope?: string }>>
    } | null
    const keys = Object.entries(installed?.plugins ?? {})
      .filter(
        ([key, entries]) => key.startsWith("lasso@") && entries.some((e) => e.scope === "user"),
      )
      .map(([key]) => key)
    if (await syncedFromAccount(claudeDir)) keys.push("lasso@synced")
    if (keys.length === 0) return false
    const settings = (await readJson(join(claudeDir, "settings.json"))) as {
      enabledPlugins?: Record<string, boolean>
    } | null
    return keys.some((key) => settings?.enabledPlugins?.[key] !== false)
  } catch {
    return false
  }
}

export class ModPlugin {
  private cached: { at: number; value: boolean } | undefined
  constructor(private readonly options: ModPluginOptions = {}) {}

  async installed(): Promise<boolean> {
    const now = (this.options.now ?? Date.now)()
    if (this.cached && now - this.cached.at < cacheMs) return this.cached.value
    const dir =
      this.options.claudeDir ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude")
    const value = await modPluginInstalled(dir)
    this.cached = { at: now, value }
    return value
  }
}
