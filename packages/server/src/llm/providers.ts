// The model gateway's providers: who serves which models, where, and where
// lasso's key for each one lives. Kept in the store's `kv` table under
// `providers`. A key is stored as a reference and resolved when a request
// needs it; the resolved value is held in memory for at most ten minutes and
// is never stored, logged or returned.
import type { Db } from "@lasso/chat-server/pg"
import type { Provider, ProviderModel } from "@lasso/protocol"
import { resolveRef } from "../secrets.ts"

export class ProviderError extends Error {}

const nameRule = /^[a-z0-9][a-z0-9-]{0,30}$/
const keyRule = /^(op:\/\/[^/\r\n]+\/[^/\r\n]+\/[^\r\n]+|env:[A-Za-z_][A-Za-z0-9_]*)$/
const headerRule = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/
/** Headers lasso sets itself, or that would carry a credential past `key`. */
const reservedHeaders = new Set([
  "authorization",
  "x-api-key",
  "cookie",
  "host",
  "content-length",
  "content-type",
])
const loopback = new Set(["127.0.0.1", "localhost", "[::1]"])

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

const count = (value: unknown, what: string): number | undefined => {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new ProviderError(`${what} is a whole number above zero`)
  }
  return value
}

const validateModel = (input: unknown, provider: string): ProviderModel => {
  const model = record(input)
  const id = model?.id
  if (!model || typeof id !== "string" || id === "" || id.length > 200 || /\s/.test(id)) {
    throw new ProviderError(`${provider} has a model whose id is not a name with no spaces`)
  }
  const contextWindow = count(model.contextWindow, `${provider}/${id}'s context window`)
  const maxOutputTokens = count(model.maxOutputTokens, `${provider}/${id}'s output limit`)
  if (model.reasoning !== undefined && typeof model.reasoning !== "boolean") {
    throw new ProviderError(`${provider}/${id}'s reasoning is true or false`)
  }
  let efforts: Array<string> | undefined
  if (model.reasoningEfforts !== undefined) {
    if (
      !Array.isArray(model.reasoningEfforts) ||
      model.reasoningEfforts.some(
        (one) => typeof one !== "string" || !/^[a-z0-9_-]{1,32}$/.test(one),
      )
    ) {
      throw new ProviderError(`${provider}/${id}'s reasoning efforts are a list of short names`)
    }
    efforts = [...new Set(model.reasoningEfforts as Array<string>)]
  }
  const addedAt =
    typeof model.addedAt === "string" && !Number.isNaN(Date.parse(model.addedAt))
      ? new Date(model.addedAt).toISOString()
      : undefined
  return {
    id,
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    ...(typeof model.reasoning === "boolean" ? { reasoning: model.reasoning } : {}),
    ...(efforts === undefined ? {} : { reasoningEfforts: efforts }),
    ...(addedAt === undefined ? {} : { addedAt }),
    ...(model.gone === true ? { gone: true } : {}),
  }
}

const validateProvider = (input: unknown): Provider => {
  const provider = record(input)
  if (!provider) throw new ProviderError("a provider is an object")
  const name = provider.name
  if (typeof name !== "string" || !nameRule.test(name)) {
    throw new ProviderError(
      `${typeof name === "string" && name !== "" ? name : "a provider's name"} is not a provider name: lower-case letters, digits and hyphens, 31 at most`,
    )
  }
  let url: URL
  try {
    url = new URL(typeof provider.baseUrl === "string" ? provider.baseUrl.trim() : "")
  } catch {
    throw new ProviderError(`${name}'s base URL is not a URL`)
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback.has(url.hostname))) {
    throw new ProviderError(`${name}'s base URL is https, or http on loopback`)
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new ProviderError(`${name}'s base URL holds no credentials, query or fragment`)
  }
  if (provider.api !== "openai-chat" && provider.api !== "anthropic") {
    throw new ProviderError(`${name}'s api is "openai-chat" or "anthropic"`)
  }
  if (typeof provider.key !== "string" || !keyRule.test(provider.key)) {
    throw new ProviderError(
      `${name}'s key is a reference, op://vault/item/field or env:NAME, never the key itself`,
    )
  }
  let headers: Record<string, string> | undefined
  if (provider.headers !== undefined) {
    const given = record(provider.headers)
    if (!given) throw new ProviderError(`${name}'s headers are names and values`)
    headers = {}
    for (const [header, value] of Object.entries(given)) {
      if (!headerRule.test(header) || typeof value !== "string" || /[\r\n]/.test(value)) {
        throw new ProviderError(`${name}'s header ${header} is not a header`)
      }
      if (reservedHeaders.has(header.toLowerCase())) {
        throw new ProviderError(`${name}'s header ${header} is one lasso sets itself`)
      }
      headers[header] = value
    }
  }
  if (!Array.isArray(provider.models)) throw new ProviderError(`${name}'s models are a list`)
  const models = provider.models.map((model) => validateModel(model, name))
  const ids = new Set(models.map((model) => model.id))
  if (ids.size !== models.length) throw new ProviderError(`${name} lists a model twice`)
  return {
    name,
    baseUrl: `${url.origin}${url.pathname.replace(/\/+$/, "")}`,
    api: provider.api,
    key: provider.key,
    ...(headers === undefined ? {} : { headers }),
    models,
  }
}

/** The detected Codex provider's name, which no saved provider may take. */
const detectedName = "codex"

/**
 * Checks what a person sent and answers it in the stored shape. A detected
 * provider sent back with the rest (the list as it was read) is left out: it
 * is found on this machine, never saved.
 */
export function validateProviders(input: unknown): Array<Provider> {
  if (!Array.isArray(input)) throw new ProviderError("the providers are a list")
  const providers = input
    .filter(
      (one) =>
        !(
          record(one)?.detected === true ||
          record(one)?.api === "codex" ||
          record(one)?.api === "subscription"
        ),
    )
    .map(validateProvider)
  if (providers.some((provider) => provider.name === detectedName)) {
    throw new ProviderError(
      `${detectedName} is the name of the provider lasso finds from this machine's Codex login`,
    )
  }
  if (providers.some((provider) => provider.name === "claude")) {
    throw new ProviderError("claude is the name of the Claude Code subscription's models")
  }
  const names = new Set(providers.map((provider) => provider.name))
  if (names.size !== providers.length) throw new ProviderError("two providers share a name")
  return providers
}

export async function listProviders(db: Db): Promise<Array<Provider>> {
  const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = 'providers'")
  if (!row) return []
  try {
    return validateProviders(JSON.parse(row.value))
  } catch {
    // A row this version cannot read serves nothing rather than half of itself.
    return []
  }
}

/** Replaces the whole list. Throws a `ProviderError` whose message says what is wrong. */
export async function saveProviders(db: Db, input: unknown): Promise<Array<Provider>> {
  const providers = validateProviders(input)
  await db.run(
    "INSERT INTO kv (key, value) VALUES ('providers', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    JSON.stringify(providers),
  )
  forgetKeys()
  return providers
}

export { findModel } from "@lasso/protocol"

export const keyLifeMs = 10 * 60_000
const keys = new Map<string, { ref: string; value: string; readMs: number }>()

/** Forgets resolved keys: one provider's when its key was refused, or all. */
export function forgetKeys(name?: string): void {
  if (name === undefined) keys.clear()
  else keys.delete(name)
}

/** The provider's key, read through its reference at most every ten minutes. */
export async function providerKey(
  provider: Provider,
  now: number = Date.now(),
  resolve: (ref: string) => Promise<string> = resolveRef,
): Promise<string> {
  const held = keys.get(provider.name)
  if (held && held.ref === provider.key && now - held.readMs < keyLifeMs) return held.value
  // The reference rule is checked again here: a literal would come back as itself.
  if (!keyRule.test(provider.key))
    throw new ProviderError(`${provider.name}'s key is not a reference`)
  const value = (await resolve(provider.key)).trim()
  if (value === "") throw new ProviderError(`${provider.name}'s key is empty`)
  keys.set(provider.name, { ref: provider.key, value, readMs: now })
  return value
}

const availabilityKey = "model_availability"

// The opt-in list once kept under "subagent_providers" is ignored: every provider is on unless listed here.
const subagentOffKey = "subagent_providers_off"

async function readSet(db: Db, key: string): Promise<ReadonlySet<string>> {
  const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", key)
  if (!row) return new Set()
  try {
    const parsed: unknown = JSON.parse(row.value)
    return new Set(Array.isArray(parsed) ? parsed.filter((one) => typeof one === "string") : [])
  } catch {
    return new Set()
  }
}

function setMembership(
  db: Db,
  key: string,
  value: string,
  on: boolean,
): Promise<ReadonlySet<string>> {
  return db.tx(async () => {
    const values = new Set(await readSet(db, key))
    if (on) values.add(value)
    else values.delete(value)
    await db.run(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      JSON.stringify([...values].toSorted()),
    )
    return values
  })
}

/** The models switched off (`<provider>/<model>`): offered nowhere and served by no one. */
export function unavailableModels(db: Db): Promise<ReadonlySet<string>> {
  return readSet(db, availabilityKey)
}

/** Switches one model on or off. */
export async function setModelAvailable(
  db: Db,
  id: string,
  available: boolean,
): Promise<ReadonlySet<string>> {
  if (!/^[^\s/]+\/\S+$/.test(id))
    throw new ProviderError(`${id} is not a model id (<provider>/<model>)`)
  return setMembership(db, availabilityKey, id, !available)
}

/** The providers switched off for automatic subagents. Every other one offers its models. */
export function subagentProvidersOff(db: Db): Promise<ReadonlySet<string>> {
  return readSet(db, subagentOffKey)
}

export async function setSubagentProvider(
  db: Db,
  name: string,
  on: boolean,
): Promise<ReadonlySet<string>> {
  if (!nameRule.test(name)) throw new ProviderError(`${name} is not a provider name`)
  if (name === "claude")
    throw new ProviderError("The Claude subscription cannot offer automatic subagents")
  return setMembership(db, subagentOffKey, name, !on)
}
