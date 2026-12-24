// What the deploy takes over from an install under throne's former name,
// lasso: its settings, and the machine's old files and units, which are let go
// of and turned off but not removed. Agents started before load the mod from
// there, and starting those units again is how a deploy is undone.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export const FORMER_NAME = "lasso"

const present = (text: string): string =>
  text.replaceAll("lasso", "throne").replaceAll("LASSO", "THRONE")

/** A setting as throne names it, and its value where that names a setting or the install's own folder. */
export const presentSetting = (name: string, value: string): readonly [string, string] => {
  const now = name.startsWith("LASSO_") ? present(name) : name
  if (now === "THRONE_ENV_KEYS") return [now, present(value)]
  if (now === "THRONE_ENV_THRONE_MOD_DIR")
    return [now, value.replace("/.local/share/lasso/", "/.local/share/throne/")]
  return [now, value]
}

/** Gives this process throne's names for the settings its environment has under the former ones. */
export const adoptSettings = (env: Record<string, string | undefined> = process.env): void => {
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith("LASSO_") || value === undefined) continue
    const [now, set] = presentSetting(name, value)
    env[now] ??= set
  }
}
adoptSettings()

/** Resources of the host stack that were the former install's. */
const former = [
  "Bin-lasso",
  "Mod",
  "Env",
  "PathLinks",
  "Unit-lasso",
  "Unit-lasso-tap",
  "Unit-lasso-llm",
]

/**
 * Marks the former install's resources in Alchemy's state as kept: the program
 * no longer declares them, and Alchemy then forgets them without deleting what
 * is on the machine.
 */
export const keepFormerInstall = (dir: string, stage: string): void => {
  for (const id of former) {
    const path = join(dir, ".alchemy/state/LassoNext", stage, `${id}.json`)
    if (!existsSync(path)) continue
    const row = JSON.parse(readFileSync(path, "utf8")) as { removalPolicy?: string }
    if (row.removalPolicy === "retain") continue
    writeFileSync(`${path}.new`, JSON.stringify({ ...row, removalPolicy: "retain" }, null, 2), {
      mode: 0o600,
    })
    renameSync(`${path}.new`, path)
  }
}

/** A unit that takes its former one's place: starting it stops that one first, which frees its port. */
export const inPlaceOfFormer = (name: string, content: string): string => {
  const was = `${name.replace("throne", "lasso")}.service`
  return content.replace("[Unit]\n", `[Unit]\nConflicts=${was}\nAfter=${was}\n`)
}

/** Run once throne's units are up: the former ones stay off after a restart of the machine. */
export const retireFormerUnits = `for unit in lasso lasso-tap lasso-llm; do
  if [ -f "/etc/systemd/system/$unit.service" ]; then systemctl disable --now "$unit.service"; fi
done`

/** Commands someone already has by the former names run throne. */
export const formerLinks = (bin: string, throne: string): string =>
  `for name in lasso lasso-ask lasso-ask-wait; do if [ -L ${bin}/"$name" ]; then ln -sf ${throne} ${bin}/"$name"; fi; done`
