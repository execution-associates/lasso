// Model settings: the file the lasso mod reads at each turn start
// (`~/.config/lasso/models.json`, described by `mod/models.schema.json`).
// The mod writes it too, so every write here re-reads first, keeps the keys
// it does not own, and replaces the file whole so the mod never sees half.
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import type { ModelSettings } from "@lasso/protocol"

export const modelsPath = (): string =>
  process.env.LASSO_MODELS_FILE ?? join(homedir(), ".config", "lasso", "models.json")

export class ModelsError extends Error {}

const nameRule = /^[a-z0-9][a-z0-9-]{0,62}$/
const chain = (value: unknown, what: string): Array<string> => {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new ModelsError(`${what} is a list of model ids`)
  return value.map((id) => {
    if (typeof id !== "string" || id === "" || /\s/.test(id)) {
      throw new ModelsError(`${what} holds a model id with no spaces`)
    }
    return id
  })
}

/** Checks what a person sent and answers it in the file's own shape. */
export function validateModels(input: unknown): ModelSettings {
  const body = (input ?? {}) as Record<string, unknown>
  const profiles: Record<
    string,
    { session: Array<string>; subagent: Array<string>; fast: Array<string> }
  > = {}
  for (const [name, value] of Object.entries((body.profiles ?? {}) as Record<string, unknown>)) {
    if (!nameRule.test(name)) throw new ModelsError(`${name} is not a profile name`)
    const profile = (value ?? {}) as Record<string, unknown>
    profiles[name] = {
      // Keys the mod's schema allows beyond the three chains are kept as sent.
      ...profile,
      session: chain(profile.session, `${name}'s session chain`),
      subagent: chain(profile.subagent, `${name}'s subagent chain`),
      fast: chain(profile.fast, `${name}'s fast chain`),
    }
  }
  const active = typeof body.active === "string" && body.active !== "" ? body.active : null
  if (active !== null && !(active in profiles)) {
    throw new ModelsError(`the active profile ${active} does not exist`)
  }
  const agents = (Array.isArray(body.agents) ? body.agents : []).map((value) => {
    const agent = (value ?? {}) as Record<string, unknown>
    const name = String(agent.name ?? "")
    if (!nameRule.test(name)) throw new ModelsError(`${name} is not an agent name`)
    const [model] = chain([agent.model], `${name}'s model`)
    return {
      ...agent,
      name,
      model: model ?? "",
      ...(typeof agent.description === "string" ? { description: agent.description } : {}),
    }
  })
  const gateway = (body.gateway ?? {}) as Record<string, unknown>
  const url = typeof gateway.url === "string" ? gateway.url.trim() : ""
  if (url !== "") {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new ModelsError("the gateway is a URL")
    }
    if (
      parsed.protocol !== "https:" &&
      parsed.hostname !== "127.0.0.1" &&
      parsed.hostname !== "localhost"
    ) {
      throw new ModelsError("the gateway is https, or on loopback")
    }
  }
  return { gateway: { ...gateway, url }, profiles, active, agents }
}

export async function readModels(path = modelsPath()): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"))
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** Replaces the settings lasso owns and keeps every other key of the file. */
export async function writeModels(input: unknown, path = modelsPath()): Promise<ModelSettings> {
  const next = validateModels(input)
  const current = await readModels(path)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify({ ...current, ...next }, null, 2)}\n`, {
    mode: 0o600,
  })
  await chmod(temporary, 0o600)
  await rename(temporary, path)
  return next
}
