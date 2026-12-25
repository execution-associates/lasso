import type { GatewayServer, GatewaySettings } from "@throne/protocol"
import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  extractWWWAuthenticateParams,
  refreshAuthorization,
  registerClient,
  startAuthorization,
  type OAuthServerInfo,
} from "@modelcontextprotocol/sdk/client/auth.js"
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js"
import {
  InvalidGrantError,
  InvalidClientError,
  UnauthorizedClientError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js"
import { checkResourceAllowed } from "@modelcontextprotocol/sdk/shared/auth-utils.js"
import { boundedBody, modernParams, mirrors } from "./protocol.ts"
import { ActionError } from "../actions.ts"
import { resolveRef, writeSecret } from "../secrets.ts"
import { clientKey, keyOf, metadataPath, NeedsAuth, secureURL, type Registry } from "./registry.ts"

interface Registration {
  issuer: string
  metadata: NonNullable<OAuthServerInfo["authorizationServerMetadata"]>
  clientInformation: OAuthClientInformationMixed
  resource?: string
}
interface Stored extends Registration {
  tokens: OAuthTokens
  expires: number | null
  /** The throne that signed in (GatewayOptions.home); missing on a sign-in stored before it was kept. */
  home?: string
  /** Why the sign-in ended: throne no longer refreshes it until a sign-in or a retry from Settings. */
  ended?: string
}
interface Pending extends Registration {
  redirectUri: string
  codeVerifier: string
  user: string
  key: string
  id: string
  deadline: number
  /** When start began: an invalidate of its server or credential since then cancels it. */
  started: number
}
// A sign-in waiting for its callback is kept in the secrets table (its PKCE verifier is a
// secret), so a restart between the link and the approval does not lose it. The link often
// goes through a person or an agent before anyone opens it, so it lasts a day, not minutes.
const pendingPrefix = "oauth-pending:"
const pendingMs = 24 * 60 * 60 * 1000
// What an upstream says about a refused callback, cut to plain words: it is shown on the
// callback page and logged, so never a URL, markup or anything credential-like.
const plain = (v: unknown) =>
  typeof v === "string" &&
  /^[\w ,.;()'-]{1,200}$/.test(v) &&
  !/secret|bearer|password|[A-Za-z0-9_-]{32}/i.test(v)
    ? v
    : ""
const errorCode = (v: unknown) => (typeof v === "string" && /^[a-z_]{1,64}$/.test(v) ? v : "")
// Postgres may cast before it filters by name, so the cast only ever sees a pending row.
const pendingField = (field: string) =>
  `CASE WHEN name LIKE '${pendingPrefix}%' THEN value::jsonb->>'${field}' END`
export type CallbackResult = { ok: true } | { ok: false; reason: string; id?: string }

// Never forward an SDK exception, HTML, URLs or credential-like fields into the catalog.
async function registrationRefusal(response: Response) {
  const body = await response.json().catch(() => null)
  const details = [body?.error, body?.error_description]
    .filter(
      (v): v is string =>
        typeof v === "string" &&
        /^[a-zA-Z_., -]{1,160}$/.test(v) &&
        !/secret|bearer|password|token|[a-z]{25}/i.test(v),
    )
    .join(". ")
  const advice = /redirect/i.test(details)
    ? "Allow the callback URL shown in Settings."
    : "Add a registered OAuth client ID."
  return new ActionError(
    `Client registration refused (HTTP ${response.status}). ${details ? details + ". " : ""}${advice}`,
    409,
    "registration_refused",
  )
}
export class RetryError extends Error {
  constructor(readonly retryAfter: string | null = null) {
    super()
  }
  retryAt(now: number) {
    const value = this.retryAfter?.trim()
    if (!value) return 0
    const time = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value)
    return Number.isFinite(time) && time <= 8.64e15 ? time : 0
  }
}
export class TransientAuthError extends RetryError {}
export class SecretResolutionError extends TransientAuthError {}
/** The sign-in server refused a refresh, and throne will try again before it gives the sign-in up. */
export class RefreshRefused extends TransientAuthError {}
// A refusal can be a race (another throne on this database rotated the token first) or a
// blip, so it takes this many refusals of one refresh token, each after a growing wait, to end
// a sign-in. Calls inside the wait are refused without asking the server again.
const refusalsToEnd = 3
const refusalWaitMs = 5000
export class Credentials {
  private problems = new Map<string, string>()
  problem(s: GatewayServer, user: string) {
    return this.problems.get(keyOf(s, user))
  }
  private refs = new Map<string, { until: number; promise: Promise<string> }>()
  forgetRefs(id: string) {
    for (const key of this.refs.keys()) if (key.startsWith(id + ":")) this.refs.delete(key)
  }
  private resolve(id: string, value: string) {
    if (!value.startsWith("env:") && !value.startsWith("op://")) return Promise.resolve(value)
    const key = id + ":" + value,
      cached = this.refs.get(key)
    if (cached && cached.until > Date.now()) return cached.promise
    const promise = (this.registry.options.resolve ?? resolveRef)(value).catch(() => {
      throw new SecretResolutionError()
    })
    this.refs.set(key, { until: Date.now() + 30000, promise })
    void promise.catch(() => {
      if (this.refs.get(key)?.promise === promise) this.refs.delete(key)
    })
    return promise
  }
  private async client(id: string, info: OAuthClientInformationMixed) {
    const secret = await this.registry.secret(clientKey(id))
    return secret
      ? { client_id: info.client_id, client_secret: await this.resolve(id, secret) }
      : info
  }
  // Deletes of pending sign-ins that invalidate started: a callback waits for them first.
  private dropping: Promise<void> = Promise.resolve()
  // When each server (by id) and credential (by key) was last invalidated, in this process.
  private invalidated = new Map<string, number>()
  private refreshing = new Map<string, Promise<string>>()
  private refusals = new Map<string, { count: number; token: string; until: number }>()
  private generations = new Map<string, AbortController>()
  constructor(
    private registry: Registry,
    private changed: (id: string, key: string) => void,
  ) {}
  invalidate(id: string, credential?: string) {
    this.forgetRefs(id)
    const matches = (key: string) =>
      credential ? key === credential : key.startsWith(`gateway:${id}:`)
    for (const key of this.problems.keys()) if (matches(key)) this.problems.delete(key)
    for (const key of this.refusals.keys()) if (matches(key)) this.refusals.delete(key)
    for (const [key, controller] of this.generations)
      if (matches(key)) {
        controller.abort()
        this.generations.delete(key)
      }
    this.invalidated.set(credential ?? id, Date.now())
    const drop = this.registry.db
      .run(
        `DELETE FROM secrets WHERE name LIKE '${pendingPrefix}%' AND ${pendingField(credential ? "key" : "id")} = ?`,
        credential ?? id,
      )
      .catch((error) => console.warn(`gateway: ${id}: could not drop pending sign-ins: ${error}`))
    this.dropping = Promise.all([this.dropping, drop]).then(() => {})
    for (const key of this.refreshing.keys()) if (matches(key)) this.refreshing.delete(key)
  }
  private generation(id: string) {
    let controller = this.generations.get(id)
    if (!controller) {
      controller = new AbortController()
      this.generations.set(id, controller)
    }
    return controller.signal
  }
  private fetchFn = async (url: string | URL, init?: RequestInit) => {
    const response = await fetch(secureURL(String(url), this.registry.options.allowLocalHttp), {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    })
    return response.body
      ? new Response(boundedBody(response), { headers: response.headers, status: response.status })
      : response
  }
  private async registration(
    s: GatewayServer,
    { issuer, metadata, resource }: Omit<Registration, "clientInformation">,
    scope: string,
    signal: AbortSignal,
    { callbackUrl: redirectUri, cimd, clientMetadataUrl }: GatewaySettings,
  ): Promise<OAuthClientInformationMixed> {
    if (s.clientId) return { client_id: s.clientId }
    const supportsDocument = metadata.client_id_metadata_document_supported === true
    if (cimd && supportsDocument) {
      const id = clientMetadataUrl || new URL(metadataPath, redirectUri).href
      secureURL(id, this.registry.options.allowLocalHttp)
      return { client_id: id }
    }
    if (!metadata.registration_endpoint) {
      if (supportsDocument)
        throw new ActionError(
          "This server requires a published client metadata document for automatic registration. Turn on client metadata in Settings.",
          409,
          "needs_client_metadata",
        )
      throw new ActionError(
        "This server does not allow automatic registration. Add an OAuth client ID.",
        409,
        "no_registration",
      )
    }
    const key = `gateway:${s.id}:registration`
    const fingerprint = JSON.stringify({ issuer, metadata, redirectUri, scope, resource })
    const saved = await this.registry.secret(key)
    if (saved) {
      const prior = JSON.parse(saved) as {
        fingerprint: string
        client: OAuthClientInformationMixed
      }
      if (prior.fingerprint === fingerprint) return prior.client
    }
    const clientMetadata = {
      client_name: "Throne",
      application_type: ["localhost", "127.0.0.1", "[::1]"].includes(new URL(redirectUri).hostname)
        ? "native"
        : "web",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }
    const client = await registerClient(issuer, {
      metadata,
      clientMetadata,
      ...(scope ? { scope } : {}),
      fetchFn: async (url, init) => {
        const response = await this.fetchFn(url, init).catch(() => {
          throw new ActionError(
            "Cannot reach the OAuth registration endpoint. Check network access.",
            409,
            "unreachable",
          )
        })
        if (!response.ok) throw await registrationRefusal(response)
        return response
      },
    }).catch((error) => {
      if (error instanceof ActionError && error.reason) throw error
      throw new ActionError(
        "The registration endpoint returned invalid client information. Add an OAuth client ID.",
        409,
        "registration_refused",
      )
    })
    signal.throwIfAborted()
    await this.registry.storeSecret(key, JSON.stringify({ fingerprint, client }))
    return client
  }
  // A pending sign-in that a change to its server or credential cancelled after it began. One in
  // the same millisecond as the start is caught by the start's own signal instead.
  private cancelled(p: Pending) {
    return (
      (this.invalidated.get(p.id) ?? -1) > p.started ||
      (this.invalidated.get(p.key) ?? -1) > p.started
    )
  }
  async start(s: GatewayServer, user: string) {
    if (s.auth !== "oauth" || !s.enabled) throw new ActionError("enable OAuth on this server first")
    const started = Date.now()
    const signal = this.generation(keyOf(s, user))
    const { options } = this.registry
    const settings = this.registry.settings()
    const redirectUri = settings.callbackUrl
    let failure = new ActionError(
      "Cannot reach the MCP server. Check its URL and network access.",
      409,
      "unreachable",
    )
    const fetchFn = this.fetchFn
    try {
      const headers = mirrors("server/discover", {})
      headers.set("Content-Type", "application/json")
      headers.set("Accept", "application/json, text/event-stream")
      const probe = await fetchFn(this.registry.upstream(s.url), {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "server/discover",
          params: modernParams({}),
        }),
      })
      failure = new ActionError(
        `No usable OAuth metadata found (MCP HTTP ${probe.status}). Check the server URL and authentication type.`,
        409,
        "no_metadata",
      )
      const challenge = extractWWWAuthenticateParams(probe)
      await probe.body?.cancel()
      const {
        authorizationServerUrl: issuer,
        authorizationServerMetadata: metadata,
        resourceMetadata,
      } = await discoverOAuthServerInfo(s.url, {
        fetchFn,
        ...(challenge.resourceMetadataUrl
          ? { resourceMetadataUrl: challenge.resourceMetadataUrl }
          : {}),
      })
      const resource = resourceMetadata?.resource
      // Compare whole path segments, including an optional final slash. Preserve the advertised audience verbatim.
      if (
        resource &&
        (resource.includes("#") ||
          !checkResourceAllowed({
            requestedResource: s.url.endsWith("/") ? s.url : s.url + "/",
            configuredResource: secureURL(resource, options.allowLocalHttp),
          }))
      )
        throw new ActionError(
          "The advertised OAuth resource does not match this server URL.",
          409,
          "resource_mismatch",
        )
      if (!metadata) throw failure
      if (new URL(metadata.issuer).href !== new URL(issuer).href)
        throw new ActionError(
          "OAuth issuer does not match the advertised authorization server.",
          409,
          "issuer_mismatch",
        )
      secureURL(metadata.authorization_endpoint, options.allowLocalHttp)
      const scope =
        s.scopes?.join(" ") ||
        challenge.scope ||
        resourceMetadata?.scopes_supported?.join(" ") ||
        ""
      const clientInformation = await this.registration(
        s,
        { issuer, metadata, ...(resource ? { resource } : {}) },
        scope,
        signal,
        settings,
      )
      signal.throwIfAborted()
      failure = new ActionError(
        "The authorization server must support authorization codes and S256 PKCE.",
        409,
        "unsupported_flow",
      )
      const state = crypto.randomUUID()
      const { authorizationUrl, codeVerifier } = await startAuthorization(issuer, {
        metadata,
        clientInformation,
        ...(resource ? { resource } : {}),
        scope,
        state,
        redirectUrl: redirectUri,
      })
      signal.throwIfAborted()
      for (const [name, value] of Object.entries(s.authParams ?? {}))
        authorizationUrl.searchParams.set(name, value)
      this.problems.delete(keyOf(s, user))
      const pending: Pending = {
        id: s.id,
        user,
        key: keyOf(s, user),
        issuer,
        metadata,
        clientInformation,
        ...(resource ? { resource } : {}),
        redirectUri,
        codeVerifier,
        deadline: Date.now() + pendingMs,
        started,
      }
      const { db } = this.registry
      await db
        .run(
          `DELETE FROM secrets WHERE name LIKE '${pendingPrefix}%' AND (${pendingField("deadline")})::bigint < ?`,
          Date.now(),
        )
        .catch((error) =>
          console.warn(`gateway: ${s.id}: could not drop expired sign-ins: ${error}`),
        )
      await writeSecret(db, pendingPrefix + state, JSON.stringify(pending))
      // An invalidate while the row was being written may have missed it.
      if (signal.aborted || this.cancelled(pending)) {
        await writeSecret(db, pendingPrefix + state, "")
        throw new ActionError(
          "The server's settings changed while the sign-in started. Start it again.",
          409,
          "changed",
        )
      }
      return { authorizationUrl: authorizationUrl.href }
    } catch (error) {
      if (error instanceof ActionError && error.reason) failure = error
      if (!signal.aborted) this.problems.set(keyOf(s, user), failure.message)
      throw failure
    }
  }
  private async store(
    key: string,
    { issuer, metadata, clientInformation, resource }: Registration,
    tokens: OAuthTokens,
  ): Promise<void> {
    const expires = tokens.expires_in === undefined ? null : Date.now() + tokens.expires_in * 1000
    const { home } = this.registry.options
    await this.registry.storeSecret(
      key,
      JSON.stringify({ issuer, metadata, clientInformation, resource, tokens, expires, home }),
    )
  }
  private now() {
    return this.registry.options.now?.() ?? Date.now()
  }
  // Ending a sign-in never deletes it: the refresh token stays stored, so a retry from Settings
  // can still use it, and only a new sign-in replaces it. The reason is stored with it, so a
  // restart neither asks the server again nor logs it again.
  private async end(
    s: GatewayServer,
    key: string,
    data: Stored,
    message: string,
    client = false,
  ): Promise<never> {
    if (client) await this.registry.storeSecret(`gateway:${s.id}:registration`, "")
    await this.registry.storeSecret(key, JSON.stringify({ ...data, ended: message }))
    this.refusals.delete(key)
    this.problems.set(key, message)
    console.warn(`gateway: ${s.id}: sign-in ended, credential kept: ${message}`)
    throw new NeedsAuth()
  }
  /** An upstream request with this credential worked: earlier refusals were a blip. */
  ok(s: GatewayServer, user: string) {
    const key = keyOf(s, user)
    this.refusals.delete(key)
    this.problems.delete(key)
  }
  /** A retry from Settings: try an ended sign-in's refresh token again. */
  async retry(s: GatewayServer, user: string): Promise<void> {
    const key = keyOf(s, user)
    this.refusals.delete(key)
    this.problems.delete(key)
    const raw = s.auth === "oauth" ? await this.registry.secret(key) : undefined
    if (!raw) return
    const { ended, ...data } = JSON.parse(raw) as Stored
    if (ended !== undefined) await this.registry.storeSecret(key, JSON.stringify(data))
  }
  async callback(query: URLSearchParams, email?: string): Promise<boolean> {
    return (await this.complete(query, email)).ok
  }
  /**
   * Finishes a sign-in from its callback, saying why when it cannot. With `server`, another
   * server's sign-in is left waiting rather than taken.
   */
  async complete(query: URLSearchParams, email?: string, server?: string): Promise<CallbackResult> {
    const result = await this.completing(query, email, server)
    if (!result.ok)
      console.warn(`gateway: ${result.id ?? "?"}: sign-in callback failed: ${result.reason}`)
    return result
  }
  private async completing(
    query: URLSearchParams,
    email?: string,
    server?: string,
  ): Promise<CallbackResult> {
    const state = query.get("state") ?? ""
    const again = "Start a new connection in Throne."
    await this.dropping
    // Taken and removed in one statement, so a code is exchanged at most once.
    const raw = state
      ? (
          await this.registry.db.get<{ value: string }>(
            `DELETE FROM secrets WHERE name = ?${server ? ` AND ${pendingField("id")} = ?` : ""} RETURNING value`,
            pendingPrefix + state,
            ...(server ? [server] : []),
          )
        )?.value
      : undefined
    if (!raw)
      return {
        ok: false,
        reason: `This sign-in link is unknown, was already used, or was cancelled by a change to the server in Throne. ${again}`,
      }
    const p = JSON.parse(raw) as Pending
    const id = p.id
    const changed = {
      ok: false as const,
      id,
      reason: `The server's settings in Throne changed during the sign-in. ${again}`,
    }
    const signal = this.generation(p.key)
    if (this.cancelled(p)) return changed
    if (p.deadline <= Date.now())
      return { ok: false, id, reason: `This sign-in link expired. ${again}` }
    if (query.has("error")) {
      const detail = [errorCode(query.get("error")), plain(query.get("error_description"))]
        .filter(Boolean)
        .join(": ")
      return {
        ok: false,
        id,
        reason: `The sign-in server did not approve the connection${detail ? ` (${detail})` : ""}. ${again}`,
      }
    }
    const authorizationCode = query.get("code")
    if (!authorizationCode)
      return { ok: false, id, reason: `The sign-in server sent no authorization code. ${again}` }
    if (query.has("iss") && query.get("iss") !== p.issuer)
      return {
        ok: false,
        id,
        reason: `The callback names a different sign-in server than the one this connection started with. ${again}`,
      }
    if (p.user !== "local-owner" && email !== p.user)
      return {
        ok: false,
        id,
        reason: `This sign-in was started by another person. ${again}`,
      }
    let tokens: OAuthTokens
    try {
      tokens = await exchangeAuthorization(p.issuer, {
        ...p,
        clientInformation: await this.client(p.id, p.clientInformation),
        authorizationCode,
        fetchFn: this.fetchFn,
      })
    } catch (error) {
      this.forgetRefs(p.id)
      if (error instanceof SecretResolutionError)
        return {
          ok: false,
          id,
          reason:
            "The OAuth client secret could not be read. Check it in Settings, then start a new connection.",
        }
      const code = errorCode((error as { errorCode?: unknown })?.errorCode)
      // A refusal the SDK could not parse has a message that quotes the raw body: leave it out.
      const said = String((error as Error)?.message ?? "")
      const quotes =
        /Invalid OAuth error response|Raw body/i.test(said) || said.includes(authorizationCode)
      const message = quotes ? "" : plain(said)
      return {
        ok: false,
        id,
        reason: code
          ? `The sign-in server refused the authorization code (${code}${message ? `: ${message}` : ""}). ${again}`
          : `Could not exchange the authorization code with the sign-in server${message ? ` (${message})` : ""}. ${again}`,
      }
    }
    if (signal.aborted || this.cancelled(p)) return changed
    try {
      await this.registry.db.tx(async () => {
        await this.store(p.key, p, tokens)
        // An interactive sign-in can select a different account. A token refresh cannot.
        await this.registry.db.run(
          "UPDATE gateway_servers SET event_generation=nextval('mcp_source_generation') WHERE id=?",
          p.id,
        )
      })
    } catch (error) {
      console.warn(`gateway: ${id}: could not save the sign-in: ${(error as Error)?.message}`)
      return { ok: false, id, reason: `Throne could not save the sign-in. ${again}` }
    }
    this.invalidate(p.id, p.key)
    this.changed(p.id, p.key)
    return { ok: true }
  }
  private async oauth(s: GatewayServer, user: string, key: string, raw: string, rejected?: string) {
    const data: Stored = JSON.parse(raw)
    const token = data.tokens.access_token
    if (
      rejected
        ? rejected !== `Bearer ${token}`
        : data.expires === null || data.expires > Date.now() + 30000
    )
      return token
    const running = this.refreshing.get(key)
    if (running) return running
    const signal = this.generation(key)
    const refresh = async () => {
      if (data.ended !== undefined) {
        this.problems.set(key, data.ended)
        throw new NeedsAuth()
      }
      const { home } = this.registry.options
      // A copy of lasso.db (a dev server, a migration trial) holds the same refresh tokens.
      // Refreshing there rotates them out from under the throne that signed in, whose next
      // refresh is then refused: only the throne that signed in refreshes. The copy stores
      // nothing, so the original is untouched. A sign-in stored before throne kept its home
      // names no throne, so none refreshes it: a new sign-in replaces it. (Adopting one on a
      // refresh would let a copy's "Refresh all" claim it.)
      if (home && data.home !== home) {
        this.problems.set(
          key,
          data.home
            ? "Signed in from another throne's state. Sign in again here."
            : "Signed in before throne recorded which throne signed in. Sign in again here.",
        )
        throw new NeedsAuth()
      }
      const refreshToken = data.tokens.refresh_token
      if (!refreshToken)
        return await this.end(
          s,
          key,
          data,
          "The sign-in expired and the server gave no refresh token. Sign in again.",
        )
      const prior = this.refusals.get(key)
      if (prior?.token === refreshToken && this.now() < prior.until) throw new RefreshRefused()
      let retryAfter: string | null = null
      try {
        const tokens = await refreshAuthorization(data.issuer, {
          ...data,
          clientInformation: await this.client(s.id, data.clientInformation),
          refreshToken,
          fetchFn: async (url, init) => {
            const response = await this.fetchFn(url, init)
            retryAfter = response.headers.get("retry-after")
            if (response.status >= 500 || response.status === 429) {
              await response.body?.cancel()
              throw new TransientAuthError()
            }
            return response
          },
        })
        signal.throwIfAborted()
        if (s.clientId) data.clientInformation = { client_id: s.clientId }
        await this.store(key, data, { refresh_token: refreshToken, ...tokens })
        this.ok(s, user)
        return tokens.access_token
      } catch (error) {
        this.forgetRefs(s.id)
        const client =
          error instanceof InvalidClientError || error instanceof UnauthorizedClientError
        if (!(client || error instanceof InvalidGrantError) || signal.aborted)
          throw new TransientAuthError(retryAfter)
        // Another throne process on this database may have refreshed first: use what it stored.
        const stored = await this.registry.secret(key)
        if (stored && stored !== raw) {
          const fresh = JSON.parse(stored) as Stored
          if (
            fresh.ended === undefined &&
            fresh.tokens.refresh_token !== refreshToken &&
            (fresh.expires === null || fresh.expires > Date.now() + 30000)
          ) {
            this.ok(s, user)
            return fresh.tokens.access_token
          }
        }
        const count = (prior?.token === refreshToken ? prior.count : 0) + 1
        if (count < refusalsToEnd) {
          this.refusals.set(key, {
            count,
            token: refreshToken,
            until: this.now() + refusalWaitMs * 2 ** (count - 1),
          })
          if (count === 1)
            console.warn(`gateway: ${s.id}: the sign-in server refused a refresh; retrying`)
          throw new RefreshRefused()
        }
        return await this.end(
          s,
          key,
          data,
          client
            ? "The sign-in server no longer accepts throne's client registration. Sign in again."
            : "The sign-in server refused the refresh token (invalid_grant). Sign in again.",
          client,
        )
      }
    }
    const promise = refresh()
    this.refreshing.set(key, promise)
    try {
      return await promise
    } finally {
      if (this.refreshing.get(key) === promise) this.refreshing.delete(key)
    }
  }
  // A token the server still refuses right after a refresh ends the call, never the sign-in:
  // the row shows needs_auth until a retry, and the next upstream success clears the message.
  async reject(s: GatewayServer, user: string, token: string | null): Promise<void> {
    const key = keyOf(s, user)
    const raw = await this.registry.secret(key)
    if (raw && `Bearer ${(JSON.parse(raw) as Stored).tokens.access_token}` === token)
      this.problems.set(key, "The server refused a freshly refreshed token. Sign in again.")
  }
  async headers(s: GatewayServer, user: string, rejected?: string) {
    this.registry.upstream(s.url)
    const headers = new Headers()
    if (s.auth === "none") return headers
    const key = keyOf(s, user),
      raw = await this.registry.secret(key)
    if (!raw) throw new NeedsAuth()
    try {
      if (s.auth === "headers") {
        for (const [name, value] of Object.entries(JSON.parse(raw) as Record<string, string>))
          headers.set(name, await this.resolve(s.id, value))
      } else
        headers.set(
          "authorization",
          `Bearer ${s.auth === "oauth" ? await this.oauth(s, user, key, raw, rejected) : await this.resolve(s.id, raw)}`,
        )
      return headers
    } catch (e) {
      if (e instanceof TransientAuthError) throw e
      throw new NeedsAuth()
    }
  }
}
