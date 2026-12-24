// Network secrets, the tap's side: a request an agent or bot sends to a host
// the person allow-listed (Settings › Connections › Secrets › Network secrets) goes on to
// that host with the rule's header set to the credential, which throne hands
// the tap in memory (network-secrets.ts). The session never holds the
// credential: not in its environment, its transcript or its requests. Whatever
// value of that header the client sent is dropped first, so a session cannot
// choose what is sent in its place.
//
// The request goes to https://<host> and nowhere else, whatever its Host
// header says, and redirects come back to the client as they are: one to
// another host is a new CONNECT, which gets a credential only when that host
// is allow-listed too. Nothing of a request is logged or kept.

/** One header the tap sets on requests to an allow-listed host. */
export interface TapRule {
  readonly host: string
  readonly header: string
  /** The header's whole value, the credential in it. Absent when it could not be read. */
  readonly value?: string
  /** Why the credential could not be read: answered instead of passing the request on. */
  readonly error?: string
}

/** Request headers that belong to this hop, not to the host. */
const hopHeaders = [
  "host",
  "connection",
  "content-length",
  "accept-encoding",
  "transfer-encoding",
  "proxy-authorization",
  "proxy-connection",
  "keep-alive",
  "upgrade",
  "te",
  "trailer",
]
/** Response headers that no longer hold once the body is passed on as read. */
const spentHeaders = ["content-encoding", "content-length", "transfer-encoding", "connection"]

/** A host throne may name in a rule: a DNS name with a dot, never an address or a wildcard. */
export const ruleHost =
  /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/
/** An HTTP header name (RFC 9110 token). */
export const ruleHeader = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/
/** Headers a rule may not set: the hop's own, which the tap decides. */
export const reservedHeaders: ReadonlySet<string> = new Set(hopHeaders)
/** The host the tap reads for the Chat (tap.ts): never one a rule names. */
export const anthropicHost = "api.anthropic.com"

/** Whether one rule the tap is handed is one it acts on. */
export function validRule(rule: TapRule): boolean {
  return (
    ruleHost.test(rule.host) &&
    rule.host !== anthropicHost &&
    ruleHeader.test(rule.header) &&
    !reservedHeaders.has(rule.header.toLowerCase()) &&
    (rule.value === undefined || !/[\r\n\0]/.test(rule.value)) &&
    (rule.value !== undefined || typeof rule.error === "string")
  )
}

/**
 * The headers a request goes on with: the hop's own dropped, every header a
 * rule names dropped as the client sent it, then each rule's set.
 */
export function injected(incoming: Headers, rules: ReadonlyArray<TapRule>): Headers {
  const headers = new Headers(incoming)
  for (const name of hopHeaders) headers.delete(name)
  for (const rule of rules) headers.delete(rule.header)
  for (const rule of rules) if (rule.value !== undefined) headers.set(rule.header, rule.value)
  return headers
}

/**
 * Passes one request for an allow-listed host on to it, with its rules'
 * headers, and answers with the host's response as it came. `origin` is
 * where it goes, https://<host>; a test points it elsewhere.
 */
export async function forwardInjected(
  request: Request,
  host: string,
  rules: ReadonlyArray<TapRule>,
  origin = `https://${host}`,
): Promise<Response> {
  const unread = rules.find((rule) => rule.value === undefined)
  if (unread) {
    return new Response(
      `throne's tap: the credential for ${host} (${unread.header}) could not be read: ${unread.error ?? "unknown"}\n`,
      { status: 502, headers: { "content-type": "text/plain; charset=utf-8" } },
    )
  }
  const url = new URL(request.url)
  const body =
    request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer()
  let upstream: Response
  try {
    upstream = await fetch(origin + url.pathname + url.search, {
      method: request.method,
      headers: injected(request.headers, rules),
      ...(body === undefined ? {} : { body }),
      redirect: "manual",
    })
  } catch {
    return new Response(`throne's tap could not reach ${host}\n`, {
      status: 502,
      headers: { "content-type": "text/plain; charset=utf-8" },
    })
  }
  const answer = new Headers(upstream.headers)
  for (const name of spentHeaders) answer.delete(name)
  return new Response(upstream.body, { status: upstream.status, headers: answer })
}

/** The rules by host, the ones the tap acts on: hosts in lower case. */
export function rulesByHost(
  rules: ReadonlyArray<TapRule>,
): ReadonlyMap<string, ReadonlyArray<TapRule>> {
  const byHost = new Map<string, Array<TapRule>>()
  for (const rule of rules) {
    const one = { ...rule, host: rule.host.toLowerCase() }
    if (!validRule(one)) continue
    const list = byHost.get(one.host) ?? []
    list.push(one)
    byHost.set(one.host, list)
  }
  return byHost
}
