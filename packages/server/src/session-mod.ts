import { stat } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { Call } from "./folder.ts"
import { ModPlugin } from "./modplugin.ts"
import { remoteMod } from "./remote-mod.ts"

// Both agent and bot launches use this resolver. A bot's fnox store can
// override the terminal environment, so ask for its config only when needed.
export interface ModSession {
  cwd: string
  configDir?: string | undefined
  fnoxConfig?: () => Promise<string | undefined>
}
export type SessionMod = (machine: string | null, session: ModSession) => Promise<string | null>

export function makeSessionMod(
  call: Call,
  env: Record<string, string | undefined> = process.env,
  log: (message: string) => void = console.warn,
): SessionMod {
  const plugin = new ModPlugin(env.CLAUDE_CONFIG_DIR ? { claudeDir: env.CLAUDE_CONFIG_DIR } : {})
  const installRemote = remoteMod(call, log)
  const reported = new Set<string>()
  return async (machine, { cwd, configDir, fnoxConfig }) => {
    const dev = env.THRONE_DEV_MOD_DIR
    const root =
      dev ||
      env.THRONE_MOD_DIR ||
      (process.argv[1]?.startsWith("/$bunfs")
        ? join(dirname(process.execPath), "mod")
        : join(import.meta.dir, "../../../mod"))
    const manifest = await stat(join(root, ".claude-plugin", "plugin.json")).catch(() => null)
    if (!manifest?.isFile()) return null
    if (dev && machine === null) return dev
    let fnoxDir: string | undefined
    try {
      if (!dev) fnoxDir = await fnoxConfig?.()
    } catch {
      const id = `config:${machine ?? "local"}`
      if (!reported.has(id)) {
        reported.add(id)
        log(`throne mod on ${machine ?? "local"}: could not read fnox config, checking the default`)
      }
    }
    if (machine !== null)
      return installRemote(machine, root, { cwd, configDir, fnoxDir, dev: Boolean(dev) })
    const key = await plugin.key(fnoxDir ?? configDir, cwd)
    if (!key) return root
    if (!reported.has(key)) {
      reported.add(key)
      log(
        `throne mod: enabled ${/^[a-z]+@[\w.-]+$/.test(key) ? key : "throne plugin"} takes precedence`,
      )
    }
    return null
  }
}
