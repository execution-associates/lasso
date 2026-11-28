// The subagent types the lasso mod offers, in the file it reads at each turn
// start (`~/.config/lasso/models.json`, described by `mod/models.schema.json`).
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

/** The subagent types a person sent, checked; answered in the file's own shape. */
export function validateAgents(input: unknown): ModelSettings["agents"] {
  const body = (input ?? {}) as Record<string, unknown>
  return (Array.isArray(body.agents) ? body.agents : []).map((value) => {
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
}

export async function readModels(path = modelsPath()): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"))
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * Replaces the subagent types and keeps every other key of the file, except
 * what it no longer means: profiles and an active one (profiles are lasso's
 * own, `profiles.ts`) and a gateway (the gateway is lasso itself).
 */
export async function writeAgents(
  input: unknown,
  path = modelsPath(),
): Promise<ModelSettings["agents"]> {
  const agents = validateAgents(input)
  const current = await readModels(path)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${process.pid}.tmp`
  const { gateway: _gateway, profiles: _profiles, active: _active, ...kept } = current
  await writeFile(temporary, `${JSON.stringify({ ...kept, agents }, null, 2)}\n`, {
    mode: 0o600,
  })
  await chmod(temporary, 0o600)
  await rename(temporary, path)
  return agents
}
