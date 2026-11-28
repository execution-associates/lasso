// The fallback chain: which model a step asks first, which failures move it to the
// next one, and the walk itself. Pure (no `$`), so tests run it directly.
import type { Profile } from "./config"

/** A model request that failed, as the mod's `http.fetch` hook saw it. */
export type Failure = {
  /** The HTTP status; 0 when no answer came at all (the connection failed). */
  status: number
  /** The error's text where the hook could read it; "" for an engine request's streamed body. */
  message: string
}

const CONTEXT =
  /prompt is too long|context[ _-]?(length|window|limit)|maximum context|too many (input )?tokens|input is too long|request too large|exceeds? the (model'?s? )?(maximum|max)/i

/**
 * Whether another model could survive this failure, and the word the status line
 * gives for it. Falls through: no answer, a timeout, a rate limit, an overload, any
 * 5xx, and a refusal to serve this model (403, 404). Never: a request the API calls
 * malformed or too long (400, 413, 422: a context-length error and a content policy
 * refusal are among them), a login that failed (401), or a failure nobody recorded.
 */
export function classify(f: Failure | null): { fallThrough: boolean; why: string } {
  if (!f) return { fallThrough: false, why: "failed" }
  if (CONTEXT.test(f.message)) return { fallThrough: false, why: "context too long" }
  const s = f.status
  if (s === 0) return { fallThrough: true, why: "unreachable" }
  if (s === 529) return { fallThrough: true, why: "overloaded" }
  if (s === 429) return { fallThrough: true, why: "rate-limited" }
  if (s === 408) return { fallThrough: true, why: "timed out" }
  if (s === 403 || s === 404) return { fallThrough: true, why: "not served" }
  if (s >= 500) return { fallThrough: true, why: `HTTP ${s}` }
  return { fallThrough: false, why: `HTTP ${s}` }
}

/**
 * Whether a request's model id is the one a chain entry asked for. The engine
 * resolves an alias (`haiku`) and a context suffix (`[1m]`) before it sends, and an
 * API id may carry a date the entry leaves out.
 */
export function sameModel(entry: string, id: string): boolean {
  const k = entry.replace(/\[[^\]]*\]$/, "")
  return (
    id === k ||
    id === entry ||
    (id.startsWith(`${k}-`) && /^\d{6,8}$/.test(id.slice(k.length + 1))) ||
    (!k.includes("-") && !k.includes("/") && id.includes(k))
  )
}

/**
 * The models a request walks: the one it was about to ask, always first and never
 * replaced, then the fallbacks. When that model is in the profile's chain, the
 * fallbacks are the entries after it; when it is not, the whole chain from its
 * start. No model appears twice.
 */
export function fallbackChain(own: string, fallbacks: readonly string[]): string[] {
  const at = fallbacks.findIndex((m) => sameModel(m, own))
  const out = [own]
  for (const m of at >= 0 ? fallbacks.slice(at + 1) : fallbacks)
    if (!out.some((x) => sameModel(m, x) || sameModel(x, m))) out.push(m)
  return out
}

/**
 * The chain a step walks: its own model, then the profile's `session` fallbacks on
 * the main loop, its `subagent` fallbacks in any subagent (a `lasso:<name>` agent's
 * own model is the one its config names, which is the one the engine asks).
 */
export function chainFor(p: Profile, step: { agentId?: string; model: string }): string[] {
  return fallbackChain(step.model, step.agentId === undefined ? p.session : p.subagent)
}

export type Attempt = { model: string; canFall: boolean }

export type Walk<C, R> = {
  chain: readonly string[]
  /** Where in the chain this step begins: 0, or where an earlier step of the turn ended up. */
  start: number
  /** One request on one model: the stream beneath. Called once per model at most. */
  send: (a: Attempt) => AsyncGenerator<C, R>
  /** True for a chunk that shows the person part of a response (text, thinking, a tool call). */
  isContent: (chunk: C) => boolean
  /** True when the result is a response: the model stopped for a reason of its own. */
  isResponse: (result: R | undefined) => boolean
  /** The failure recorded for the attempt just made, if any. */
  failureOf: (a: Attempt) => Failure | null
  isAborted: () => boolean
  /** The step moved on: `index` is the chain position now in use. */
  onFallback: (from: string, to: string, why: string, index: number) => void
}

/**
 * Runs one step down its chain: each model once, in order from `start`, moving on
 * only for a failure another model could survive, and only while nothing of the
 * failed response has been shown. What it yields is the one response that stands.
 */
export async function* walk<C, R>(w: Walk<C, R>): AsyncGenerator<C, R> {
  let i = Math.max(0, Math.min(w.start, w.chain.length - 1))
  for (;;) {
    const attempt: Attempt = { model: w.chain[i]!, canFall: i < w.chain.length - 1 }
    // The engine's own chunks (the envelope, a retry marker) are held until the
    // response shows something, so a failed attempt leaves nothing behind.
    const held: C[] = []
    let isShown = false
    let result: R | undefined
    let thrown: { error: unknown } | null = null
    try {
      const stream = w.send(attempt)
      for (;;) {
        const n = await stream.next()
        if (n.done) {
          result = n.value
          break
        }
        if (isShown) {
          yield n.value
          continue
        }
        if (!w.isContent(n.value)) {
          held.push(n.value)
          continue
        }
        isShown = true
        yield* held.splice(0)
        yield n.value
      }
    } catch (error) {
      thrown = { error }
    }
    const failed = thrown !== null || !w.isResponse(result)
    if (failed && !isShown && attempt.canFall && !w.isAborted()) {
      const verdict = classify(w.failureOf(attempt))
      if (verdict.fallThrough) {
        i += 1
        w.onFallback(attempt.model, w.chain[i]!, verdict.why, i)
        continue
      }
    }
    yield* held.splice(0)
    if (thrown) throw thrown.error
    return result as R
  }
}
