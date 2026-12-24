// The `codex` provider: the models of the ChatGPT login Codex CLI keeps on this
// machine (`~/.codex/auth.json`, or `$CODEX_HOME`), offered with nothing to set
// up. Requests go to ChatGPT's Codex backend the way Codex CLI sends them (its
// client headers, its instructions for the model), which is what that backend
// serves. They count against the plan's Codex allowance.
//
// The login stays Codex's: its file is read afresh for every request, and throne
// refreshes the access token only once it has expired (Codex refreshes it long
// before that while it runs). A refresh holds `auth.lock`, reads the file again
// first (Codex may have refreshed meanwhile), and writes it back whole, every
// other field as it was, mode 600, because the refresh token rotates: two
// refreshes from the same token lose the login. The tokens are never stored,
// logged or returned.
//
// The request shape follows what magpie (github.com/yetone/magpie, MIT,
// Copyright (c) 2026 yetone) learned of this backend; nothing of its code is
// copied.
import { closeSync, openSync } from "node:fs"
import { chmod, readFile, rename, stat, writeFile } from "node:fs/promises"
import { homedir, release } from "node:os"
import { join } from "node:path"
import type { Provider, ProviderModel } from "@throne/protocol"

export const codexName = "codex"
export const codexBase = "https://chatgpt.com/backend-api/codex"
export const codexTokenUrl = "https://auth.openai.com/oauth/token"
/** Codex CLI's own OAuth client, which its login was made for. */
const codexClientId = "app_EMoamEEZ73f0CkXaXp7hrann"
/** Sent when Codex's own model cache names no version. */
const fallbackVersion = "0.172.0"
/** A token this close to its end is refreshed first. */
const refreshMarginMs = 2 * 60_000

export interface CodexOptions {
  /** Codex's folder; `$CODEX_HOME`, else `~/.codex`. */
  readonly home?: string
  readonly base?: string
  readonly tokenUrl?: string
  readonly fetch?: typeof fetch
  readonly now?: () => number
}

export class CodexError extends Error {
  constructor(
    message: string,
    readonly status = 502,
    readonly type = "authentication_error",
  ) {
    super(message)
  }
}

export const codexHome = (options: CodexOptions = {}): string =>
  options.home ?? process.env.CODEX_HOME ?? join(homedir(), ".codex")

type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const str = (value: unknown): string => (typeof value === "string" ? value : "")

interface Login {
  readonly access: string
  readonly refresh: string
  readonly account: string
  /** The whole file as Codex wrote it, written back with only the tokens changed. */
  readonly raw: Json
}

/** The ChatGPT login in Codex's file, or undefined: no file, an API key login, no token. */
async function readLogin(home: string): Promise<Login | undefined> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(join(home, "auth.json"), "utf8"))
  } catch {
    return undefined
  }
  if (!isObject(raw) || raw.auth_mode !== "chatgpt" || !isObject(raw.tokens)) return undefined
  const access = str(raw.tokens.access_token)
  if (access === "") return undefined
  return {
    access,
    refresh: str(raw.tokens.refresh_token),
    account: str(raw.tokens.account_id),
    raw,
  }
}

/** Whether this machine has a ChatGPT login for Codex. */
export async function codexDetected(options: CodexOptions = {}): Promise<boolean> {
  return (await readLogin(codexHome(options))) !== undefined
}

/** When a JWT expires, in ms, or undefined when it says nothing readable. */
export function jwtExpiry(token: string): number | undefined {
  const part = token.split(".")[1]
  if (!part) return undefined
  try {
    const claims: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"))
    return isObject(claims) && typeof claims.exp === "number" ? claims.exp * 1000 : undefined
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------- the lock

type Flock = (fd: number, operation: number) => number
let flock: Flock | null | undefined

/** libc's flock, or null where it cannot be had; then only this process is held off. */
async function flockOf(): Promise<Flock | null> {
  if (flock !== undefined) return flock
  try {
    const ffi = await import("bun:ffi")
    const lib = ffi.dlopen(process.platform === "darwin" ? "libc.dylib" : "libc.so.6", {
      flock: { args: [ffi.FFIType.i32, ffi.FFIType.i32], returns: ffi.FFIType.i32 },
    })
    flock = (fd, operation) => lib.symbols.flock(fd, operation) as number
  } catch {
    flock = null
  }
  return flock
}

let held: Promise<unknown> = Promise.resolve()

/**
 * Runs `work` holding Codex's `auth.lock` (an exclusive flock, as Codex takes
 * it) and, within this process, one refresh at a time.
 */
async function withAuthLock<T>(home: string, work: () => Promise<T>): Promise<T> {
  const run = async () => {
    const lock = await flockOf()
    let fd: number | undefined
    try {
      fd = openSync(join(home, "auth.lock"), "a", 0o600)
    } catch {
      fd = undefined
    }
    // LOCK_EX waits; it is released below, or by the kernel if throne dies.
    if (lock && fd !== undefined) lock(fd, 2)
    try {
      return await work()
    } finally {
      if (fd !== undefined) {
        if (lock) lock(fd, 8)
        closeSync(fd)
      }
    }
  }
  const next = held.then(run, run)
  held = next.catch(() => undefined)
  return next
}

/** Writes Codex's file back whole through a temporary one, mode 600. */
async function writeLogin(home: string, raw: Json): Promise<void> {
  const file = join(home, "auth.json")
  const temporary = `${file}.throne-${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 })
  await chmod(temporary, 0o600)
  await rename(temporary, file)
}

/** Trades the refresh token for new tokens, as Codex does, and keeps them in Codex's file. */
async function refreshLogin(home: string, login: Login, options: CodexOptions): Promise<Login> {
  if (login.refresh === "")
    throw new CodexError("Codex's login has expired; sign in to Codex again")
  const send = options.fetch ?? fetch
  const headers = new Headers({ "content-type": "application/json" })
  clientHeaders(headers, await codexVersion(options))
  let response: Response
  try {
    response = await send(options.tokenUrl ?? codexTokenUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        client_id: codexClientId,
        grant_type: "refresh_token",
        refresh_token: login.refresh,
      }),
      redirect: "manual",
      // A refresh once sent is waited for: its answer holds the next refresh token.
      signal: AbortSignal.timeout(30_000),
    })
  } catch {
    throw new CodexError("Codex's login could not be refreshed: auth.openai.com did not answer")
  }
  let fresh: unknown
  try {
    fresh = await response.json()
  } catch {
    fresh = undefined
  }
  const access = isObject(fresh) ? str(fresh.access_token) : ""
  if (!response.ok || access === "" || !isObject(fresh)) {
    throw new CodexError(
      `Codex's login could not be refreshed (${response.status}); sign in to Codex again`,
    )
  }
  const tokens = { ...(isObject(login.raw.tokens) ? login.raw.tokens : {}) }
  tokens.access_token = access
  if (str(fresh.id_token) !== "") tokens.id_token = fresh.id_token
  if (str(fresh.refresh_token) !== "") tokens.refresh_token = fresh.refresh_token
  const raw = { ...login.raw, tokens, last_refresh: new Date().toISOString() }
  await writeLogin(home, raw)
  return { ...login, access, refresh: str(tokens.refresh_token), raw }
}

/**
 * The access token and account for a request: Codex's as it stands, refreshed
 * first only when it has expired or is about to.
 */
export async function codexToken(
  options: CodexOptions = {},
): Promise<{ token: string; account: string }> {
  const home = codexHome(options)
  const now = (options.now ?? Date.now)()
  const usable = (login: Login) => {
    const expiry = jwtExpiry(login.access)
    return expiry === undefined || expiry - now > refreshMarginMs
  }
  const login = await readLogin(home)
  if (!login) throw new CodexError("this machine has no ChatGPT login for Codex")
  if (usable(login)) return { token: login.access, account: login.account }
  const current = await withAuthLock(home, async () => {
    // Codex, or another throne, may have refreshed while this one waited.
    const again = await readLogin(home)
    if (!again) throw new CodexError("this machine has no ChatGPT login for Codex")
    return usable(again) ? again : refreshLogin(home, again, options)
  })
  return { token: current.access, account: current.account }
}

// ---------------------------------------------------------------- headers

/** Codex CLI's version: what its model cache names, else a recent one. */
export async function codexVersion(options: CodexOptions = {}): Promise<string> {
  const cache = await modelCache(options)
  const version = isObject(cache.raw) ? str(cache.raw.client_version) : ""
  return /^\d+(\.\d+)+$/.test(version) ? version : fallbackVersion
}

const operatingSystem = (): string => {
  const version = release().match(/\d+(\.\d+)*/)?.[0] ?? ""
  const three = version.split(".").concat(["0", "0", "0"]).slice(0, 3).join(".")
  if (process.platform === "darwin") return "Mac OS"
  return version === "" ? "Linux" : `Linux ${three}`
}

/** What every request Codex CLI makes carries: its originator and User-Agent. */
function clientHeaders(headers: Headers, version: string): void {
  const arch = process.arch === "x64" ? "x86_64" : process.arch
  headers.set("originator", "codex_cli_rs")
  headers.set(
    "user-agent",
    `codex_cli_rs/${version} (${operatingSystem()}; ${arch}) xterm-256color`,
  )
}

/** The headers of a model request, as Codex CLI sends one. */
export async function codexHeaders(
  token: string,
  account: string,
  cacheKey: string | undefined,
  options: CodexOptions = {},
): Promise<Headers> {
  const version = await codexVersion(options)
  const headers = new Headers({
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    accept: "text/event-stream",
    "openai-beta": "responses=experimental",
    version,
  })
  if (account !== "") headers.set("chatgpt-account-id", account)
  clientHeaders(headers, version)
  if (cacheKey) {
    // The backend finds a conversation's cached prompt by these.
    headers.set("session-id", cacheKey)
    headers.set("thread-id", cacheKey)
  }
  return headers
}

/** The headers of a plain read (the usage windows), as Codex CLI sends one. */
export async function codexReadHeaders(
  token: string,
  account: string,
  options: CodexOptions = {},
): Promise<Headers> {
  const headers = new Headers({ authorization: `Bearer ${token}`, accept: "application/json" })
  if (account !== "") headers.set("chatgpt-account-id", account)
  clientHeaders(headers, await codexVersion(options))
  return headers
}

// ---------------------------------------------------------------- models

interface CodexModel {
  readonly model: ProviderModel
  /** The instructions Codex sends this model. */
  readonly instructions: string
  readonly priority: number
}

interface Cache {
  readonly raw: unknown
  readonly mtimeMs: number
}
let cached: { path: string; cache: Cache } | undefined

/** Codex's own copy of the model list (`models_cache.json`), read again when it changes. */
async function modelCache(options: CodexOptions): Promise<Cache> {
  const path = join(codexHome(options), "models_cache.json")
  let mtimeMs: number
  try {
    mtimeMs = (await stat(path)).mtimeMs
  } catch {
    return { raw: undefined, mtimeMs: 0 }
  }
  if (cached?.path === path && cached.cache.mtimeMs === mtimeMs) return cached.cache
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(path, "utf8"))
  } catch {
    raw = undefined
  }
  cached = { path, cache: { raw, mtimeMs } }
  return cached.cache
}

const efforts = (value: unknown): Array<string> | undefined => {
  if (!Array.isArray(value)) return undefined
  const names = value
    .map((one) => (isObject(one) ? str(one.effort) : str(one)))
    // "ultra" is Codex's name for asking "max".
    .map((one) => (one === "ultra" ? "max" : one))
    .filter((one) => /^[a-z0-9_-]{1,32}$/.test(one))
  return names.length > 0 ? [...new Set(names)] : undefined
}

/** A model list (Codex's cache, or the backend's `/models`) as throne's models. */
export function parseCodexModels(raw: unknown): Array<CodexModel> {
  if (!isObject(raw) || !Array.isArray(raw.models)) return []
  const out: Array<CodexModel> = []
  for (const one of raw.models) {
    if (!isObject(one)) continue
    const slug = str(one.slug)
    if (!/^[A-Za-z0-9._-]{1,120}$/.test(slug) || one.visibility === "hide") continue
    const messages = isObject(one.model_messages) ? one.model_messages : {}
    // Codex CLI's default can be smaller than the window its backend accepts.
    const window = [one.max_context_window, one.context_window].find(
      (value): value is number =>
        typeof value === "number" && Number.isSafeInteger(value) && value > 0,
    )
    const levels = efforts(one.supported_reasoning_levels)
    out.push({
      model: {
        id: slug,
        ...(window ? { contextWindow: window } : {}),
        reasoning: true,
        ...(levels ? { reasoningEfforts: levels } : {}),
      },
      instructions: str(messages.instructions_template) || str(one.base_instructions),
      priority: typeof one.priority === "number" ? one.priority : Number.MAX_SAFE_INTEGER,
    })
  }
  return out.toSorted((a, b) => a.priority - b.priority)
}

const listLifeMs = 60 * 60_000
let listed: { home: string; at: number; models: Array<CodexModel> } | undefined

/**
 * The login's models: Codex's own cache when it has one, else the backend's
 * list, asked at most once an hour.
 */
export async function codexModels(options: CodexOptions = {}): Promise<Array<CodexModel>> {
  const home = codexHome(options)
  const fromCache = parseCodexModels((await modelCache(options)).raw)
  if (fromCache.length > 0) return fromCache
  const now = (options.now ?? Date.now)()
  if (listed?.home === home && now - listed.at < listLifeMs) return listed.models
  let models: Array<CodexModel> = []
  try {
    const { token, account } = await codexToken(options)
    const headers = await codexHeaders(token, account, undefined, options)
    headers.set("accept", "application/json")
    const version = await codexVersion(options)
    const response = await (options.fetch ?? fetch)(
      `${options.base ?? codexBase}/models?client_version=${encodeURIComponent(version)}`,
      { headers, redirect: "manual", signal: AbortSignal.timeout(15_000) },
    )
    if (response.ok) models = parseCodexModels(await response.json())
  } catch {
    models = []
  }
  listed = { home, at: now, models }
  return models
}

/** Forgets what was read, for tests. */
export function forgetCodex(): void {
  cached = undefined
  listed = undefined
}

/** The instructions Codex sends a model; empty when none is known. */
export async function codexInstructions(slug: string, options: CodexOptions = {}): Promise<string> {
  return (await codexModels(options)).find((one) => one.model.id === slug)?.instructions ?? ""
}

/**
 * The `codex` provider, when this machine has a ChatGPT login: read-only, its
 * models from Codex's list. Nothing of the login is in it.
 */
export async function codexProvider(options: CodexOptions = {}): Promise<Provider | undefined> {
  if (!(await codexDetected(options))) return undefined
  const models = await codexModels(options)
  if (models.length === 0) return undefined
  return {
    name: codexName,
    baseUrl: options.base ?? codexBase,
    api: "codex",
    key: "codex-login",
    detected: true,
    models: models.map((one) => one.model),
  }
}
