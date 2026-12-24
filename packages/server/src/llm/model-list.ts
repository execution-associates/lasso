// A provider's models, read from the provider itself rather than typed in:
// OpenAI-compatible endpoints answer `GET <base>/models` with `{ data: [{ id }] }`
// and Anthropic's `GET <base>/v1/models` with `{ data: [{ id }], has_more,
// last_id }`. A refresh merges what the endpoint offers into the saved list:
// a model it newly offers is added (on, as every model is unless switched off)
// with the time it was found; one it stopped offering stays, marked gone, since
// a profile, a fallback chain or a subagent may name it and a silent removal
// would break them without a word. The key is resolved for the request only and
// never logged, stored or put into an error.
import type { Db } from "@throne/chat-server/pg"
import type { Provider, ProviderModel } from "@throne/protocol"
import { resolveRef } from "../secrets.ts"
import { forgetKeys, listProviders, providerKey, saveProviders } from "./providers.ts"

export class ModelListError extends Error {}

/** A model id throne can carry: no spaces, 200 characters at most. */
const isModelId = (id: unknown): id is string =>
  typeof id === "string" && id !== "" && id.length <= 200 && !/\s/.test(id)

/** At most this many models from one provider (an aggregator can list thousands). */
export const modelCap = 1000
const timeoutMs = 15_000
/** How old a list may get before the gateway's next look refreshes it. */
export const staleMs = 60 * 60_000

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

/** A key read for one probe only: never cached, since the endpoint is not saved yet. */
export const probeKey = async (provider: Provider): Promise<string> => {
  if (!/^(op:\/\/[^/\r\n]+\/[^/\r\n]+\/[^\r\n]+|env:[A-Za-z_][A-Za-z0-9_]*)$/.test(provider.key))
    throw new ModelListError("the key is a reference, op://vault/item/field or env:NAME")
  const value = (await resolveRef(provider.key)).trim()
  if (value === "") throw new ModelListError("the key is empty")
  return value
}

export const modelsUrl = (provider: Pick<Provider, "api" | "baseUrl">): string => {
  const base = provider.baseUrl.replace(/\/+$/, "")
  // Anthropic's base is its host (the gateway adds /v1/messages); an OpenAI
  // base already names its version, as it does for /chat/completions.
  if (provider.api === "anthropic")
    return base.endsWith("/v1") ? `${base}/models` : `${base}/v1/models`
  return `${base}/models`
}

const positive = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined

/** One page of a `/models` answer as models, and Anthropic's cursor when there is more. */
export function parseModels(body: unknown): { models: Array<ProviderModel>; next?: string } {
  const root = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {}
  const data = Array.isArray(root.data) ? root.data : Array.isArray(body) ? body : undefined
  if (!data) throw new ModelListError("the answer has no list of models (data)")
  const models: Array<ProviderModel> = []
  for (const entry of data) {
    const one =
      typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : {}
    if (!isModelId(one.id)) continue
    const top =
      typeof one.top_provider === "object" && one.top_provider !== null
        ? (one.top_provider as Record<string, unknown>)
        : {}
    const contextWindow =
      positive(one.context_length) ?? positive(one.context_window) ?? positive(one.max_input_tokens)
    const maxOutputTokens =
      positive(one.max_output_tokens) ??
      positive(top.max_completion_tokens) ??
      positive(one.max_tokens)
    models.push({
      id: one.id,
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    })
  }
  const next =
    root.has_more === true && typeof root.last_id === "string" && root.last_id !== ""
      ? root.last_id
      : undefined
  return next === undefined ? { models } : { models, next }
}

/** An error's text with the key cut out of it, short enough for a row. */
export const scrub = (text: string, key?: string): string => {
  let out = text.replace(/\s+/g, " ").trim()
  if (key && key.length >= 4) out = out.split(key).join("…")
  // Anything shaped like a bearer token goes too, whoever's it is.
  out = out.replace(/\b(sk|pk|rk|ak)-[A-Za-z0-9_-]{8,}/g, "…").replace(/Bearer\s+\S+/gi, "Bearer …")
  return out.length > 160 ? `${out.slice(0, 157)}…` : out
}

/**
 * Asks the provider which models it serves. Throws a `ModelListError` whose
 * message says what went wrong, with no credential in it.
 */
export async function fetchModels(
  provider: Pick<Provider, "name" | "api" | "baseUrl" | "key" | "headers">,
  options: { fetch?: Fetch; key?: (provider: Provider) => Promise<string> } = {},
): Promise<Array<ProviderModel>> {
  const get = options.fetch ?? ((input, init) => fetch(input, init))
  let key: string
  try {
    key = await (options.key ?? ((one) => providerKey(one)))(provider as Provider)
  } catch (error) {
    throw new ModelListError(
      `its key could not be read: ${scrub(error instanceof Error ? error.message : "unknown")}`,
    )
  }
  const headers = new Headers(provider.headers ?? {})
  headers.set("accept", "application/json")
  if (provider.api === "anthropic") {
    headers.set("x-api-key", key)
    headers.set("anthropic-version", "2023-06-01")
  } else headers.set("authorization", `Bearer ${key}`)
  const models: Array<ProviderModel> = []
  let after: string | undefined
  for (let page = 0; page < 20; page++) {
    const url = new URL(modelsUrl(provider))
    if (after !== undefined) {
      url.searchParams.set("after_id", after)
      url.searchParams.set("limit", "1000")
    }
    let answer: Response
    try {
      answer = await get(url.toString(), { headers, signal: AbortSignal.timeout(timeoutMs) })
    } catch (error) {
      const timedOut = error instanceof Error && error.name === "TimeoutError"
      throw new ModelListError(
        timedOut
          ? `${url.host} did not answer within ${timeoutMs / 1000}s`
          : `${url.host} could not be reached: ${scrub(error instanceof Error ? error.message : "unknown", key)}`,
      )
    }
    if (!answer.ok) {
      const text = await answer.text().catch(() => "")
      if (answer.status === 401 || answer.status === 403) forgetKeys(provider.name)
      throw new ModelListError(
        answer.status === 404
          ? `${url.host} has no model list (404 at ${url.pathname}); name its models by hand`
          : `${url.host} answered ${answer.status}${text ? `: ${scrub(text, key)}` : ""}`,
      )
    }
    let body: unknown
    try {
      body = await answer.json()
    } catch {
      throw new ModelListError(`${url.host}'s model list is not JSON`)
    }
    const read = parseModels(body)
    models.push(...read.models)
    if (read.next === undefined || models.length >= modelCap) break
    after = read.next
  }
  const seen = new Set<string>()
  return models.filter((one) => !seen.has(one.id) && (seen.add(one.id), true)).slice(0, modelCap)
}

/**
 * What the saved list becomes once the endpoint has answered: kept models keep
 * what throne knew of them (window, reasoning) and lose `gone`; new ones are
 * added with when they were found; missing ones stay, marked gone.
 */
export function mergeModels(
  saved: ReadonlyArray<ProviderModel>,
  offered: ReadonlyArray<ProviderModel>,
  now: Date = new Date(),
): Array<ProviderModel> {
  const offeredIds = new Map(offered.map((one) => [one.id, one]))
  const merged: Array<ProviderModel> = saved.map((one) => {
    const fresh = offeredIds.get(one.id)
    if (!fresh) return { ...one, gone: true }
    const { gone: _gone, ...kept } = one
    return {
      ...kept,
      ...(kept.contextWindow === undefined && fresh.contextWindow !== undefined
        ? { contextWindow: fresh.contextWindow }
        : {}),
      ...(kept.maxOutputTokens === undefined && fresh.maxOutputTokens !== undefined
        ? { maxOutputTokens: fresh.maxOutputTokens }
        : {}),
    }
  })
  const savedIds = new Set(saved.map((one) => one.id))
  for (const one of offered) {
    if (!savedIds.has(one.id)) merged.push({ ...one, addedAt: now.toISOString() })
  }
  return merged
}

// ---- when each provider was last read -------------------------------------------

const statusKey = "provider_models_refreshed"
type Status = Record<string, { at: string; error?: string }>

export async function refreshStatus(db: Db): Promise<Status> {
  const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", statusKey)
  if (!row) return {}
  try {
    const parsed: unknown = JSON.parse(row.value)
    return typeof parsed === "object" && parsed !== null ? (parsed as Status) : {}
  } catch {
    return {}
  }
}

const noteStatus = (db: Db, name: string, error?: string): Promise<void> =>
  db.tx(async () => {
    const status = await refreshStatus(db)
    status[name] = { at: new Date().toISOString(), ...(error === undefined ? {} : { error }) }
    await db.run(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      statusKey,
      JSON.stringify(status),
    )
  })

const running = new Map<string, Promise<Provider>>()

/**
 * Reads one saved provider's models from its endpoint and saves the merge.
 * A failure keeps the list as it was and is noted for Settings to show.
 * Concurrent refreshes of one provider share one request.
 */
export function refreshProvider(
  db: Db,
  name: string,
  options: { fetch?: Fetch; key?: (provider: Provider) => Promise<string>; now?: Date } = {},
): Promise<Provider> {
  const already = running.get(name)
  if (already) return already
  const work = (async () => {
    const provider = (await listProviders(db)).find((one) => one.name === name)
    if (!provider) throw new ModelListError(`no provider is named ${name}`)
    let offered: Array<ProviderModel>
    try {
      offered = await fetchModels(provider, options)
    } catch (error) {
      await noteStatus(
        db,
        name,
        error instanceof Error ? error.message : "the list could not be read",
      )
      throw error
    }
    // Read again after the wait, in one transaction with the save: a person
    // may have saved meanwhile.
    const updated = await db.tx(async () => {
      const providers = await listProviders(db)
      const current = providers.find((one) => one.name === name)
      if (!current) throw new ModelListError(`${name} was removed meanwhile`)
      const updated = { ...current, models: mergeModels(current.models, offered, options.now) }
      await saveProviders(
        db,
        providers.map((one) => (one.name === name ? updated : one)),
      )
      return updated
    })
    await noteStatus(db, name)
    return updated
  })().finally(() => running.delete(name))
  running.set(name, work)
  return work
}

/**
 * Starts a refresh, in the background, of every saved provider whose list is
 * older than an hour (or was never read). Called whenever the providers are
 * listed, so the lists stay current while throne is in use. Failures are noted.
 */
export async function refreshStale(db: Db, now: number = Date.now()): Promise<void> {
  const status = await refreshStatus(db)
  for (const provider of await listProviders(db)) {
    const last = status[provider.name]
    const at = last ? Date.parse(last.at) : 0
    if (running.has(provider.name) || now - at < staleMs) continue
    refreshProvider(db, provider.name).catch(() => undefined)
  }
}
