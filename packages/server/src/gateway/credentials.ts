import type { GatewayServer } from "@lasso/protocol"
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
import { readSecret, resolveRef, writeSecret } from "../secrets.ts"
import { clientKey, keyOf, NeedsAuth, secureURL, type Registry } from "./registry.ts"

interface Registration {
  issuer: string
  metadata: NonNullable<OAuthServerInfo["authorizationServerMetadata"]>
  clientInformation: OAuthClientInformationMixed
  resource?: string
}
interface Stored extends Registration {
  tokens: OAuthTokens
  expires: number | null
}
interface Pending extends Registration {
  redirectUri: string
  codeVerifier: string
  user: string
  key: string
  id: string
  deadline: number
  signal: AbortSignal
}

export class TransientAuthError extends Error {}
export class Credentials {
  private refs = new Map<string, { until: number; promise: Promise<string> }>()
  forgetRefs(id: string) {
    for (const key of this.refs.keys()) if (key.startsWith(id + ":")) this.refs.delete(key)
  }
  private resolve(id: string, value: string) {
    if (!value.startsWith("env:") && !value.startsWith("op://")) return Promise.resolve(value)
    const key = id + ":" + value,
      cached = this.refs.get(key)
    if (cached && cached.until > Date.now()) return cached.promise
    const promise = resolveRef(value)
    this.refs.set(key, { until: Date.now() + 30000, promise })
    void promise.catch(() => {
      if (this.refs.get(key)?.promise === promise) this.refs.delete(key)
    })
    return promise
  }
  private async client(id: string, info: OAuthClientInformationMixed) {
    const secret = readSecret(this.registry.db, clientKey(id))
    return secret
      ? { client_id: info.client_id, client_secret: await this.resolve(id, secret) }
      : info
  }
  private pending = new Map<string, Pending>()
  private refreshing = new Map<string, Promise<string>>()
  private generations = new Map<string, AbortController>()
  constructor(
    private registry: Registry,
    private changed: (id: string, key: string) => void,
  ) {}
  invalidate(id: string, credential?: string) {
    this.forgetRefs(id)
    const matches = (key: string) =>
      credential ? key === credential : key.startsWith(`gateway:${id}:`)
    for (const [key, controller] of this.generations)
      if (matches(key)) {
        controller.abort()
        this.generations.delete(key)
      }
    for (const [state, p] of this.pending) if (matches(p.key)) this.pending.delete(state)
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
  async start(s: GatewayServer, user: string) {
    if (s.auth !== "oauth" || !s.enabled) throw new ActionError("enable OAuth on this server first")
    const signal = this.generation(keyOf(s, user))
    const { options, db } = this.registry
    const redirectUri = this.registry.settings().callbackUrl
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
      if (
        (resource &&
          !checkResourceAllowed({ requestedResource: s.url, configuredResource: resource })) ||
        !metadata ||
        new URL(metadata.issuer).href !== new URL(issuer).href
      )
        throw new NeedsAuth()
      secureURL(metadata.authorization_endpoint, options.allowLocalHttp)
      const scope =
        s.scopes?.join(" ") ||
        challenge.scope ||
        resourceMetadata?.scopes_supported?.join(" ") ||
        ""
      const registrationKey = `gateway:${s.id}:registration`
      const fingerprint = JSON.stringify({ issuer, metadata, redirectUri, scope, resource })
      const saved = readSecret(db, registrationKey)
      const prior = saved
        ? (JSON.parse(saved) as { fingerprint: string; client: OAuthClientInformationMixed })
        : undefined
      const clientInformation = s.clientId
        ? { client_id: s.clientId }
        : prior?.fingerprint === fingerprint
          ? prior.client
          : await registerClient(issuer, {
              metadata,
              fetchFn,
              scope,
              clientMetadata: {
                client_name: "Lasso",
                redirect_uris: [redirectUri],
                grant_types: ["authorization_code", "refresh_token"],
                response_types: ["code"],
                token_endpoint_auth_method: "none",
              },
            })
      signal.throwIfAborted()
      if (!s.clientId && prior?.fingerprint !== fingerprint)
        writeSecret(db, registrationKey, JSON.stringify({ fingerprint, client: clientInformation }))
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
      this.pending.set(state, {
        id: s.id,
        user,
        key: keyOf(s, user),
        issuer,
        metadata,
        clientInformation,
        ...(resource ? { resource } : {}),
        redirectUri,
        codeVerifier,
        deadline: Date.now() + 300000,
        signal,
      })
      setTimeout(() => this.pending.delete(state), 300000).unref()
      return { authorizationUrl: authorizationUrl.href }
    } catch {
      throw new ActionError("OAuth discovery or client registration failed", 502)
    }
  }
  private store(
    key: string,
    { issuer, metadata, clientInformation, resource }: Registration,
    tokens: OAuthTokens,
  ) {
    const expires = tokens.expires_in === undefined ? null : Date.now() + tokens.expires_in * 1000
    writeSecret(
      this.registry.db,
      key,
      JSON.stringify({ issuer, metadata, clientInformation, resource, tokens, expires }),
    )
  }
  async callback(query: URLSearchParams, email?: string) {
    const state = query.get("state") ?? ""
    const p = this.pending.get(state)
    this.pending.delete(state)
    const authorizationCode = query.get("code")
    if (
      !p ||
      p.deadline <= Date.now() ||
      !authorizationCode ||
      query.has("error") ||
      (query.has("iss") && query.get("iss") !== p.issuer) ||
      (p.user !== "local-owner" && email !== p.user)
    )
      return false
    try {
      const tokens = await exchangeAuthorization(p.issuer, {
        ...p,
        clientInformation: await this.client(p.id, p.clientInformation),
        authorizationCode,
        fetchFn: this.fetchFn,
      })
      p.signal.throwIfAborted()
      this.store(p.key, p, tokens)
      this.invalidate(p.id, p.key)
      this.changed(p.id, p.key)
      return true
    } catch {
      this.forgetRefs(p.id)
      return false
    }
  }
  private async oauth(s: GatewayServer, key: string, raw: string, rejected?: string) {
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
      try {
        const refreshToken = data.tokens.refresh_token
        if (!refreshToken) throw new NeedsAuth()
        const tokens = await refreshAuthorization(data.issuer, {
          ...data,
          clientInformation: await this.client(s.id, data.clientInformation),
          refreshToken,
          fetchFn: async (url, init) => {
            const response = await this.fetchFn(url, init)
            if (response.status >= 500) {
              await response.body?.cancel()
              throw new TransientAuthError()
            }
            return response
          },
        })
        signal.throwIfAborted()
        if (s.clientId) data.clientInformation = { client_id: s.clientId }
        this.store(key, data, { refresh_token: refreshToken, ...tokens })
        return tokens.access_token
      } catch (error) {
        this.forgetRefs(s.id)
        if (
          !(
            error instanceof NeedsAuth ||
            error instanceof InvalidGrantError ||
            error instanceof InvalidClientError ||
            error instanceof UnauthorizedClientError
          )
        )
          throw new TransientAuthError("OAuth refresh temporarily unavailable")
        if (
          !signal.aborted &&
          (error instanceof InvalidClientError || error instanceof UnauthorizedClientError)
        )
          writeSecret(this.registry.db, `gateway:${s.id}:registration`, "")
        if (!signal.aborted) writeSecret(this.registry.db, key, "")
        throw new NeedsAuth()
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
  async headers(s: GatewayServer, user: string, rejected?: string) {
    this.registry.upstream(s.url)
    const headers = new Headers()
    if (s.auth === "none") return headers
    const key = keyOf(s, user),
      raw = readSecret(this.registry.db, key)
    if (!raw) throw new NeedsAuth()
    try {
      if (s.auth === "headers") {
        for (const [name, value] of Object.entries(JSON.parse(raw) as Record<string, string>))
          headers.set(name, await this.resolve(s.id, value))
      } else
        headers.set(
          "authorization",
          `Bearer ${s.auth === "oauth" ? await this.oauth(s, key, raw, rejected) : await this.resolve(s.id, raw)}`,
        )
      return headers
    } catch (e) {
      if (e instanceof TransientAuthError) throw e
      throw new NeedsAuth()
    }
  }
}
