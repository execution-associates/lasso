// A push source that is an MCP event: its subscription, kept by the gateway
// like any other (gateway/events/), whose events the source's routes take on.
import { ActionError } from "../actions.ts"
import { resolveOffer } from "../gateway/events/catalog.ts"
import { type Runtime, type Subscription, subject } from "../gateway/events/model.ts"
import { sourceGeneration } from "../gateway/events/policy.ts"
import { validateArguments } from "../gateway/events/protocol.ts"
import { get, insert, remove } from "../gateway/events/store.ts"
import { RpcError } from "../gateway/protocol.ts"
import { type Caller, NeedsAuth, owner } from "../gateway/registry.ts"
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
    const { signal: _signal, ...who } = caller.principal?.startsWith("agent:") ? owner : caller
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
