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
import { checkResourceAllowed } from "@modelcontextprotocol/sdk/shared/auth-utils.js"
import { modernParams, mirrors } from "./protocol.ts"
import { ActionError } from "../actions.ts"
import { readSecret, resolveRef, writeSecret } from "../secrets.ts"
import { clientKey, keyOf, NeedsAuth, secureURL, type Registry } from "./registry.ts"

interface Registration {
  issuer: string
  metadata: NonNullable<OAuthServerInfo["authorizationServerMetadata"]>
  clientInformation: OAuthClientInformationMixed
  resource: string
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

export class Credentials {
  private pending = new Map<string, Pending>()
  private refreshing = new Map<string, Promise<string>>()
  private generations = new Map<string, AbortController>()
  constructor(
    private registry: Registry,
    private changed: (id: string, key: string) => void,
  ) {}
  invalidate(id: string, credential?: string) {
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
  private fetchFn = (url: string | URL, init?: RequestInit) =>
    fetch(secureURL(String(url), this.registry.options.allowLocalHttp), {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    })
  async start(s: GatewayServer, user: string) {
    if (s.auth !== "oauth" || !s.enabled) throw new ActionError("enable OAuth on this server first")
    const signal = this.generation(keyOf(s, user))
    const { options, db } = this.registry
    const redirectUri = options.redirect?.() ?? `${options.origins()[0]}/gw/oauth/callback`
    const fetchFn = this.fetchFn
    try {
      const headers = mirrors("server/discover", {})
      headers.set("Content-Type", "application/json")
      headers.set("Accept", "application/json, text/event-stream")
      const probe = await fetchFn(s.url, {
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
      const resource = resourceMetadata?.resource ?? s.url
      if (
        !checkResourceAllowed({ requestedResource: s.url, configuredResource: resource }) ||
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
      const secret = readSecret(db, clientKey(s.id))
      const clientInformation = s.clientId
        ? { client_id: s.clientId, ...(secret ? { client_secret: await resolveRef(secret) } : {}) }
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
      const state = crypto.randomUUID()
      const { authorizationUrl, codeVerifier } = await startAuthorization(issuer, {
        metadata,
        clientInformation,
        resource,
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
        resource,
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
        authorizationCode,
        fetchFn: this.fetchFn,
      })
      p.signal.throwIfAborted()
      this.store(p.key, p, tokens)
      this.invalidate(p.id, p.key)
      this.changed(p.id, p.key)
      return true
    } catch {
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
          refreshToken,
          fetchFn: this.fetchFn,
        })
        signal.throwIfAborted()
        this.store(key, data, { refresh_token: refreshToken, ...tokens })
        return tokens.access_token
      } catch {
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
    const headers = new Headers()
    if (s.auth === "none") return headers
    const key = keyOf(s, user),
      raw = readSecret(this.registry.db, key)
    if (!raw) throw new NeedsAuth()
    try {
      if (s.auth === "headers") {
        for (const [name, value] of Object.entries(JSON.parse(raw) as Record<string, string>))
          headers.set(name, await resolveRef(value))
      } else
        headers.set(
          "authorization",
          `Bearer ${s.auth === "oauth" ? await this.oauth(s, key, raw, rejected) : await resolveRef(raw)}`,
        )
      return headers
    } catch {
      throw new NeedsAuth()
    }
  }
}
