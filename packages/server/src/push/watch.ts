// A push source that is an MCP event: its subscription, kept by the gateway
// like any other (gateway/events/), whose events the source's routes take on.
import { ActionError } from "../actions.ts"
import { resolveOffer } from "../gateway/events/catalog.ts"
import { type Runtime, secretKey, type Subscription, subject } from "../gateway/events/model.ts"
import { permitted, sourceGeneration } from "../gateway/events/policy.ts"
import { validateArguments } from "../gateway/events/protocol.ts"
import { get, insert, remove } from "../gateway/events/store.ts"
import { RpcError } from "../gateway/protocol.ts"
import { type Caller, NeedsAuth, owner } from "../gateway/registry.ts"
import { writeSecret } from "../secrets.ts"
import type { Source } from "./model.ts"

const idOf = (source: Source) => `push_${source.id}`

/** Subscribes the source to its event, by what the one who made it may use. */
export async function watch(rt: Runtime, caller: Caller, source: Source): Promise<void> {
  const { name, arguments: given } = source.event!
  try {
    const { server, type, sourceModes } = await resolveOffer(rt, caller, name, undefined, true)
    const mode = sourceModes[0]
    if (!mode) throw new ActionError(`${name} cannot be delivered`)
    const args = await validateArguments(type, given)
    // An agent's is the person's: it goes on once the agent has ended.
    // A bot's is the bot's whatever token it has: a new one does not end it.
    const {
      signal: _signal,
      credential: _token,
      ...who
    } = caller.principal?.startsWith("agent:") ? owner : caller
    await insert(rt, {
      id: idOf(source),
      owner: subject(who),
      caller: who,
      server,
      source_generation: await sourceGeneration(rt, server),
      name: type.name,
      args,
      mode,
      requested: "auto",
      max_age: null,
      target: { kind: "source", id: source.id },
      cursor: null,
      expires: null,
    })
    rt.db.afterCommit(rt.poke)
  } catch (error) {
    if (error instanceof NeedsAuth)
      throw new ActionError(`the server of ${name} needs signing in to`, 403)
    if (error instanceof RpcError)
      throw new ActionError(
        error.code === -32023
          ? `there is no event ${name} (list_mcp_events)`
          : error.code === -32024
            ? `${name} is not for this caller`
            : `${name}: ${error.message}`,
        error.code === -32023 ? 404 : error.code === -32024 ? 403 : 400,
      )
    throw error
  }
}

/** Whether the caller may take the source's event itself. */
export async function mayTake(rt: Runtime, caller: Caller, source: Source): Promise<boolean> {
  try {
    await resolveOffer(rt, caller, source.event!.name, undefined, true)
    return true
  } catch {
    return false
  }
}

const retryAt = new Map<string, { at: number; wait: number }>()

/**
 * Subscribes again what stopped: a server's events turned off and on, signed
 * in to again, or changed; one that ended by itself later and later, ten
 * minutes at most. What may still not be taken is left as it is.
 */
export async function resume(
  rt: Runtime,
  sources: ReadonlyArray<Source>,
  now = Date.now(),
): Promise<void> {
  for (const source of sources) {
    if (source.kind !== "event" || !source.enabled) continue
    const sub = await get(rt, idOf(source))
    if (!sub || !["blocked", "terminated", "paused"].includes(sub.state)) {
      if (sub?.state === "active") retryAt.delete(source.id)
      continue
    }
    const held = retryAt.get(source.id)
    if (held && held.at > now) continue
    if (!(await permitted(rt, sub.caller, sub.server, sub.name))) continue
    // Another server under the same id is not the one that was agreed to.
    if (sub.server !== null && rt.gateway.registry.get(sub.server).createdAt > source.created)
      continue
    const wait = Math.min(600_000, (held?.wait ?? 15_000) * 2)
    retryAt.set(source.id, { at: now + wait, wait })
    const generation = await sourceGeneration(rt, sub.server)
    await rt.db.run(
      `UPDATE mcp_event_subscriptions SET state='starting',generation=generation+1,due=0,lease_until=0,
         failures=0,last_error=NULL,cursor=CASE WHEN source_generation IS NOT DISTINCT FROM ? THEN cursor END,
         source_generation=? WHERE id=? AND state=?`,
      generation,
      generation,
      sub.id,
      sub.state,
    )
    // One delivered to an address of throne's registers anew: the peer may name it otherwise now.
    if (sub.mode === "webhook") {
      await writeSecret(rt.db, secretKey(sub.id, "in"), "")
      await rt.db.run(
        `UPDATE mcp_event_subscriptions SET route=NULL,callback=NULL,upstream_id=NULL,
           upstream_expiry=NULL,upstream_status=NULL WHERE id=?`,
        sub.id,
      )
    }
    rt.abort(sub.id)
    rt.poke()
  }
}

export async function unwatch(rt: Runtime, source: Source): Promise<void> {
  const sub = await get(rt, idOf(source))
  if (sub) await remove(rt, sub)
}

const words: Partial<Record<Subscription["state"], string>> = {
  blocked: "stopped: no longer allowed",
  terminated: "ended by its server",
}
/** How the subscription stands, in a word or a few. */
export async function watching(rt: Runtime, source: Source): Promise<string> {
  const sub = await get(rt, idOf(source))
  if (!sub) return "not subscribed"
  const state = words[sub.state] ?? sub.state
  return sub.last_error && sub.state !== "active" ? `${state} (${sub.last_error})` : state
}
