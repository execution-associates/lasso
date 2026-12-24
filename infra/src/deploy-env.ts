// This install's settings, from deploy.env (deploy.env.example lists every
// setting): this host's, ~/.config/throne/deploy.env, which every checkout
// deploys with and no sandbox mounts, else the one beside the checkout's
// package.json; THRONE_DEPLOY_ENV names another. The file is shell assignments,
// read by bash exactly as the deploy has always read it (quotes, ~), into this
// process's environment. A value may be an op:// reference: `withSecrets`
// then runs a command under `op run`, which resolves them.
import { existsSync } from "node:fs"
import { join } from "node:path"
import { fail, root } from "./checkout.ts"
import { FORMER_NAME, presentSetting } from "./former-name.ts"

export const deployEnvFile = (checkout = root): string => {
  const named = process.env.THRONE_DEPLOY_ENV
  if (named) return named
  const home = process.env.XDG_CONFIG_HOME ?? join(process.env.HOME ?? "", ".config")
  const hosts = ["throne", FORMER_NAME].map((name) => join(home, name, "deploy.env"))
  return hosts.find((file) => existsSync(file)) ?? join(checkout, "deploy.env")
}

/** Reads deploy.env into process.env (a value already set there is replaced, as `source` does). */
export const loadDeployEnv = (checkout = root): void => {
  const file = deployEnvFile(checkout)
  if (!existsSync(file)) return
  const ran = Bun.spawnSync(
    ["bash", "-c", 'set -a; source "$1" >/dev/null; env -0', "deploy-env", file],
    {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "inherit",
    },
  )
  if (ran.exitCode !== 0) fail(`could not read ${file}`)
  for (const entry of ran.stdout.toString().split("\0")) {
    const at = entry.indexOf("=")
    if (at <= 0) continue
    const name = entry.slice(0, at)
    // What bash sets of its own accord is not a setting.
    if (["_", "SHLVL", "PWD", "OLDPWD"].includes(name)) continue
    const [setting, value] = presentSetting(name, entry.slice(at + 1))
    process.env[setting] = value
  }
}

/** Fails, naming the setting, when one a tool needs is not set. */
export const need = (...names: Array<string>): void => {
  for (const name of names)
    if (!process.env[name])
      fail(`${name} is not set: copy deploy.env.example to deploy.env and fill it in`, 2)
}

/** Whether the environment holds an op:// reference. */
export const hasSecrets = (): boolean =>
  Object.values(process.env).some((value) => value?.startsWith("op://") === true)

/** A command, under `op run` when the environment holds an op:// reference. */
export const withSecrets = (argv: ReadonlyArray<string>): Array<string> =>
  hasSecrets() ? ["op", "run", "--", ...argv] : [...argv]
