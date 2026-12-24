// Cloudflare Access assertions. Behind a tunnel, Access forwards each request
// it admitted with a signed JWT in Cf-Access-Jwt-Assertion. Verifying it here,
// instead of trusting that a request came through Access, is what makes a
// request that reached the port some other way fail: a second tunnel, a local
// process, a hostname with no Access app.
//
// RS256 only. Keys come from the team's certs URL, are cached for an hour,
// refetched when an unknown key id appears, and refetched at most once a
// minute, so made-up key ids cannot become a flood of requests to Cloudflare.

export const accessHeader = "cf-access-jwt-assertion"

const keysTtlMs = 60 * 60 * 1000
const refetchEveryMs = 60 * 1000
const leewaySeconds = 60

export interface AccessIdentity {
  /** A person's email, or empty for a service token. */
  readonly email: string
  /** A service token's client id, or empty for a person. */
  readonly commonName: string
}

export interface AccessOptions {
  readonly team: string
  readonly audiences: ReadonlyArray<string>
  /**
   * When set and not empty, only these people are admitted, and a service
   * token only when it is one of `serviceTokens`. A function is read on every request, so a change takes at once.
   */
  readonly emails?: ReadonlyArray<string> | (() => ReadonlyArray<string>)
  /**
   * Service tokens admitted beside those people, by client id
   * (THRONE_ACCESS_SERVICE_TOKENS): how an agent's headless browser verifies the
   * deployed UI. Only read while `emails` limits who is admitted.
   */
  readonly serviceTokens?: ReadonlyArray<string>
  readonly fetchKeys?: (url: string) => Promise<unknown>
  readonly now?: () => number
}

interface Jwk {
  readonly kid?: string
  readonly kty?: string
  readonly n?: string
  readonly e?: string
}

const decodePart = (part: string): Uint8Array<ArrayBuffer> => {
  const padded = part.replace(/-/g, "+").replace(/_/g, "/")
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4))
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

const decodeJson = (part: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(decodePart(part)))
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

export class AccessVerifier {
  private readonly issuer: string
  private readonly certsUrl: string
  private readonly audiences: ReadonlySet<string>
  private readonly emails: () => ReadonlySet<string> | undefined
  private readonly serviceTokens: ReadonlySet<string>
  private readonly fetchKeys: (url: string) => Promise<unknown>
  private readonly now: () => number
  private keys = new Map<string, CryptoKey>()
  private fetchedAt = 0
  private triedAt = 0

  constructor(options: AccessOptions) {
    this.issuer = `https://${options.team}.cloudflareaccess.com`
    this.certsUrl = `${this.issuer}/cdn-cgi/access/certs`
    this.audiences = new Set(options.audiences)
    this.serviceTokens = new Set(options.serviceTokens ?? [])
    const emails = options.emails
    this.emails = () => {
      const list = typeof emails === "function" ? emails() : emails
      return list && list.length > 0 ? new Set(list.map((email) => email.toLowerCase())) : undefined
    }
    this.fetchKeys =
      options.fetchKeys ??
      (async (url) => {
        const response = await fetch(url, { signal: AbortSignal.timeout(10_000) })
        if (!response.ok) throw new Error(`certs answered ${response.status}`)
        return response.json()
      })
    this.now = options.now ?? Date.now
  }

  /** The verified caller, or undefined for anything that does not verify. */
  async verify(token: string | null): Promise<AccessIdentity | undefined> {
    if (!token) return undefined
    const parts = token.split(".")
    if (parts.length !== 3) return undefined
    const [headerPart, payloadPart, signaturePart] = parts as [string, string, string]
    const header = decodeJson(headerPart)
    const payload = decodeJson(payloadPart)
    if (!header || !payload) return undefined
    if (header.alg !== "RS256" || typeof header.kid !== "string") return undefined

    const key = await this.key(header.kid)
    if (!key) return undefined
    let signature: Uint8Array<ArrayBuffer>
    try {
      signature = decodePart(signaturePart)
    } catch {
      return undefined
    }
    const signed = new TextEncoder().encode(`${headerPart}.${payloadPart}`)
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, signed)
    if (!valid) return undefined

    const seconds = Math.floor(this.now() / 1000)
    if (payload.iss !== this.issuer) return undefined
    if (typeof payload.exp !== "number" || payload.exp + leewaySeconds < seconds) return undefined
    if (typeof payload.nbf === "number" && payload.nbf - leewaySeconds > seconds) return undefined
    const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
    if (!audience.some((one) => typeof one === "string" && this.audiences.has(one))) {
      return undefined
    }

    const email = typeof payload.email === "string" ? payload.email : ""
    const commonName = typeof payload.common_name === "string" ? payload.common_name : ""
    if (email === "" && commonName === "") return undefined
    const admitted = this.emails()
    if (admitted) {
      const ok =
        email !== "" ? admitted.has(email.toLowerCase()) : this.serviceTokens.has(commonName)
      if (!ok) return undefined
    }
    return { email, commonName }
  }

  private async key(kid: string): Promise<CryptoKey | undefined> {
    const now = this.now()
    const fresh = now - this.fetchedAt < keysTtlMs
    const known = this.keys.get(kid)
    if (known && fresh) return known
    if (now - this.triedAt < refetchEveryMs) return known
    this.triedAt = now
    try {
      const body = (await this.fetchKeys(this.certsUrl)) as { keys?: ReadonlyArray<Jwk> }
      const next = new Map<string, CryptoKey>()
      for (const jwk of body.keys ?? []) {
        if (jwk.kty !== "RSA" || !jwk.kid || !jwk.n || !jwk.e) continue
        next.set(
          jwk.kid,
          await crypto.subtle.importKey(
            "jwk",
            { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
            { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
            false,
            ["verify"],
          ),
        )
      }
      if (next.size > 0) {
        this.keys = next
        this.fetchedAt = now
      }
    } catch {
      // Keep what is cached; an unknown key id stays unknown until the next try.
    }
    return this.keys.get(kid)
  }
}

/** The verifier the environment describes, or undefined when Access is not set up. */
export function accessFromEnv(
  env: Record<string, string | undefined>,
  emails?: () => ReadonlyArray<string>,
): AccessVerifier | undefined {
  const team = env.THRONE_ACCESS_TEAM?.trim()
  const list = (value: string | undefined) =>
    (value ?? "")
      .split(",")
      .map((one) => one.trim())
      .filter((one) => one !== "")
  const audiences = list(env.THRONE_ACCESS_AUD)
  if (!team || audiences.length === 0) return undefined
  return new AccessVerifier({
    team,
    audiences,
    emails: emails ?? list(env.THRONE_ACCESS_EMAILS),
    serviceTokens: list(env.THRONE_ACCESS_SERVICE_TOKENS),
  })
}
