// Whether the person has the lasso mod installed as a plugin (from the Execution
// Associates marketplace, or any marketplace that lists it as `lasso`). When they
// do, Claude Code loads it in every session and lasso does not also hand it
// `--plugin-dir`, which would load a second copy. Read from Claude Code's own
// files, cached for a minute.
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

const cacheMs = 60_000

export interface ModPluginOptions {
  /** Claude Code's config folder: CLAUDE_CONFIG_DIR, else ~/.claude. */
  readonly claudeDir?: string
  readonly now?: () => number
}

const readJson = async (file: string): Promise<unknown> =>
  JSON.parse(await readFile(file, "utf8").catch(() => "null"))

/**
 * True when a `lasso@<marketplace>` plugin is installed at user scope and not
 * turned off in the user's settings (`enabledPlugins` false).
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
