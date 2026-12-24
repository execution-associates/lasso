// The model gateway for a session that cannot reach throne's loopback: a Claude
// Code session in the cloud, whose throne mod reaches throne only through the
// connector (`/mcp` behind Access). The mod sends each of a subagent's model
// requests as a call of `model_gateway`, and takes the answer whole.
//
// A model may take minutes and a tunnel cuts a request that says nothing for
// long, so a call waits a short while and answers `done: false` with an id; the
// mod asks again with the id until the answer is there. A request nobody asks
// after is stopped, and its answer forgotten.
import type { Tool } from "../mcp.ts"

export interface RelayOptions {
  /** The longest one call waits, in seconds (default 25). */
  readonly maxWaitSeconds?: number
  /** How long a request lives with nobody asking after it, in ms (default 90 s). */
  readonly idleMs?: number
  /** How many requests may be in flight at once (default 32). */
  readonly limit?: number
}

interface Flight {
  readonly stop: AbortController
  settled: Promise<void>
  answer?: { status: number; headers: Record<string, string>; text: string }
  idle?: ReturnType<typeof setTimeout>
}

const PATHS =
  /^\/v1\/(?:models(?:\/[^?\s]{1,200})?|messages(?:\/count_tokens)?)(?:\?[^\s]{0,200})?$/
// What the body's own framing said; the answer is carried as text.
const DROPPED = new Set(["content-length", "content-encoding", "transfer-encoding", "connection"])

/** `model_gateway`, over the gateway's entry point (`serveLlm`). */
export function gatewayRelay(
  serve: (request: Request, path: string) => Promise<Response>,
  options: RelayOptions = {},
): Tool {
  const maxWait = options.maxWaitSeconds ?? 25
  const idleMs = options.idleMs ?? 90_000
  const limit = options.limit ?? 32
  const flights = new Map<string, Flight>()

  const start = (path: string, body: string | undefined, handOff: boolean): string => {
    let waiting = 0
    for (const one of flights.values()) if (!one.answer) waiting += 1
    if (waiting >= limit) throw new Error("too many model requests are in flight")
    const id = `mg_${crypto.randomUUID().replaceAll("-", "")}`
    const stop = new AbortController()
    const flight: Flight = { stop, settled: Promise.resolve() }
    flight.settled = (async () => {
      try {
        const response = await serve(
          new Request(`http://throne/llm${path}`, {
            method: body === undefined ? "GET" : "POST",
            headers: {
              ...(body === undefined ? {} : { "content-type": "application/json" }),
              ...(handOff ? { "x-throne-can-hand-off": "1" } : {}),
            },
            ...(body === undefined ? {} : { body }),
            signal: stop.signal,
          }),
          path,
        )
        const headers: Record<string, string> = {}
        response.headers.forEach((value, name) => {
          if (!DROPPED.has(name.toLowerCase())) headers[name.toLowerCase()] = value
        })
        flight.answer = { status: response.status, headers, text: await response.text() }
      } catch (error) {
        flight.answer = {
          status: 502,
          headers: { "content-type": "application/json", "x-should-retry": "false" },
          text: JSON.stringify({
            type: "error",
            error: {
              type: "api_error",
              message: `throne's model gateway failed: ${(error as Error).message}`,
            },
          }),
        }
      }
    })()
    flights.set(id, flight)
    return id
  }

  const wait = async (id: string, seconds: number) => {
    const flight = flights.get(id)
    if (!flight) throw new Error(`no model request ${id}: nobody asked after it in time`)
    clearTimeout(flight.idle)
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      flight.settled,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, seconds * 1000)
      }),
    ])
    clearTimeout(timer)
    // Nobody asking after it for a while ends it. An answer is kept as long, so
    // a call whose own answer was lost on the way can be made again.
    clearTimeout(flight.idle)
    flight.idle = setTimeout(
      () => {
        flights.delete(id)
        flight.stop.abort()
      },
      flight.answer ? Math.min(idleMs, 30_000) : idleMs,
    )
    return flight.answer ? { id, done: true, ...flight.answer } : { id, done: false }
  }

  return {
    name: "model_gateway",
    description:
      "The throne mod's own, not for a model to call: carries one request of a Claude Code session's subagent to throne's model gateway (a model from the pool that is not Anthropic's) and answers with the gateway's response. `path` and `body` start a request; while the answer says `done: false`, call again with its `id`.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description:
            "What follows /llm: /v1/messages, /v1/messages/count_tokens or /v1/models. Starts a request.",
        },
        body: { type: "string", description: "The request's JSON body, as text. None reads." },
        hand_off: {
          type: "boolean",
          description:
            "Whether the session can ask a subscription model itself when a fallback chain names one.",
        },
        id: { type: "string", description: "A started request's id, to wait for it again." },
        wait_seconds: {
          type: "number",
          description: `How long this call waits for the answer (default 20, at most ${maxWait}).`,
        },
      },
    },
    run: async (args) => {
      const asked = Number(args.wait_seconds ?? 20)
      const seconds = Number.isFinite(asked) ? Math.min(Math.max(asked, 0), maxWait) : 20
      if (typeof args.id === "string" && args.id !== "") {
        return JSON.stringify(await wait(args.id, seconds))
      }
      if (typeof args.path !== "string" || !PATHS.test(args.path)) {
        throw new Error("path is /v1/messages, /v1/messages/count_tokens or /v1/models")
      }
      if (args.body !== undefined && typeof args.body !== "string") {
        throw new Error("body is the request's JSON, as text")
      }
      return JSON.stringify(
        await wait(start(args.path, args.body, args.hand_off === true), seconds),
      )
    },
  }
}
