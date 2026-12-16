import { stat } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { Call } from "./folder.ts"
import { ModPlugin } from "./modplugin.ts"
import { remoteMod } from "./remote-mod.ts"

// Both agent and bot launches use this resolver. A bot's fnox store can
// override the terminal environment, so ask for its config only when needed.
export type SessionMod = (
  machine: string | null,
  config?: string | (() => Promise<string | undefined>),
) => Promise<string | null>

export function makeSessionMod(
  call: Call,
  env: Record<string, string | undefined> = process.env,
  log: (message: string) => void = console.warn,
): SessionMod {
  const plugin = new ModPlugin(env.CLAUDE_CONFIG_DIR ? { claudeDir: env.CLAUDE_CONFIG_DIR } : {})
  const installRemote = remoteMod(call, log)
  const reported = new Set<string>()
  return async (machine, config) => {
    const dev = env.LASSO_DEV_MOD_DIR
    if (dev && machine === null) return dev
    const root =
      dev ||
      env.LASSO_MOD_DIR ||
      (process.argv[1]?.startsWith("/$bunfs")
        ? join(dirname(process.execPath), "mod")
        : join(import.meta.dir, "../../../mod"))
    const manifest = await stat(join(root, ".claude-plugin", "plugin.json")).catch(() => null)
    if (!manifest?.isFile()) return null
    let dir: string | undefined
    try {
      if (!dev) dir = typeof config === "function" ? await config() : config
    } catch {
      const id = `config:${machine ?? "local"}`
      if (!reported.has(id)) {
        reported.add(id)
        log(`lasso mod on ${machine ?? "local"}: could not resolve session config`)
      }
      return null
    }
    if (machine !== null) return installRemote(machine, root, dir, Boolean(dev))
    const key = await plugin.key(dir)
    if (!key) return root
    if (!reported.has(key)) {
      reported.add(key)
      log(
        `lasso mod: enabled ${/^lasso@[\w.-]+$/.test(key) ? key : "lasso plugin"} takes precedence`,
      )
    }
    return null
  }
}
