// Lasso's doors to its two companions. The browser talks to lasso only;
// lasso adds the credential and passes the request on, so a token never
// reaches a page. Each door is a fixed base URL on loopback and a bearer
// token named by a secret reference.
import { resolveRef } from "./secrets.ts"

export interface Upstream {
  /** The path prefix on lasso, such as `/api/parley`. */
  readonly prefix: string
  /** Where requests go, such as `http://127.0.0.1:8787/v1`. */
  readonly base: string
  /** A secret reference for the bearer token. */
  readonly token: string
}

const passedRequest = ["accept", "content-type", "last-event-id"]
const passedResponse = ["content-type", "cache-control", "content-disposition", "etag"]

/** The doors the environment describes. One that is not configured is absent. */
export function upstreamsFromEnv(env: Record<string, string | undefined>): Array<Upstream> {
  const doors: Array<Upstream> = []
  const add = (prefix: string, base: string | undefined, token: string | undefined) => {
    if (!base || !token) return
    const url = new URL(base)
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
      throw new Error(`${prefix} must be on loopback, not ${url.hostname}`)
    }
    doors.push({ prefix, base: base.replace(/\/+$/, ""), token })
  }
  add("/api/parley", env.LASSO_PARLEY_URL, env.LASSO_PARLEY_TOKEN)
  add("/api/gate", env.LASSO_GATE_URL, env.LASSO_GATE_TOKEN)
  return doors
}

/**
 * Passes a request through its door, or answers undefined when the path is
 * no door's. Only the path below the prefix is the caller's to choose: the
 * host, the credential and the headers that travel are lasso's.
 */
export async function passThrough(
  request: Request,
  doors: ReadonlyArray<Upstream>,
): Promise<Response | undefined> {
  const url = new URL(request.url)
  const door = doors.find(
    (one) => url.pathname === one.prefix || url.pathname.startsWith(`${one.prefix}/`),
  )
  if (!door) return undefined
  const rest = url.pathname.slice(door.prefix.length)
  // A path that climbs would leave the door's own API.
  if (rest.split("/").some((part) => part === ".." || part === ".")) {
    return new Response("not found", { status: 404 })
  }
  let token: string
  try {
    token = await resolveRef(door.token)
  } catch {
    return Response.json({ error: "lasso could not read this door's credential" }, { status: 502 })
  }
  const headers = new Headers({ authorization: `Bearer ${token}` })
  for (const name of passedRequest) {
    const value = request.headers.get(name)
    if (value !== null) headers.set(name, value)
  }
  const body = request.method === "GET" || request.method === "HEAD" ? null : request.body
  let answer: Response
  try {
    answer = await fetch(`${door.base}${rest}${url.search}`, {
      method: request.method,
      headers,
      body,
      signal: request.signal,
      redirect: "manual",
    })
  } catch {
    return Response.json(
      { error: "the service behind this door is not answering" },
      { status: 502 },
    )
  }
  const out = new Headers()
  for (const name of passedResponse) {
    const value = answer.headers.get(name)
    if (value !== null) out.set(name, value)
  }
  return new Response(answer.body, { status: answer.status, headers: out })
}
