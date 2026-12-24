import type { Caller } from "../registry.ts"
import { RpcError, type Fields } from "../protocol.ts"
import { aggregate, hash, subject, type Runtime } from "./model.ts"
import { nativeTypes } from "./native.ts"
import { catalogAccess, openTo } from "./policy.ts"
import { modes } from "./source.ts"
import type { EventType, EventDeliveryMode } from "./beta/schema.ts"

export interface Offer {
  server: string | null
  type: EventType
  name: string
  sourceModes: EventDeliveryMode[]
  delivery: EventDeliveryMode[]
}

function offered(
  server: string | null,
  type: EventType,
  sourceModes: EventDeliveryMode[],
  webhook: boolean,
  managed: boolean,
  direct?: string,
): Offer | undefined {
  if (!sourceModes.length) return
  // A managed webhook points back to Throne. A wire webhook points to a
  // caller-selected destination and requires a separate grant.
  const delivery: EventDeliveryMode[] = managed
    ? sourceModes
    : sourceModes.filter((mode) => mode !== "webhook")
  if (!managed && webhook) delivery.push("webhook")
  if (delivery.length)
    return {
      server,
      type,
      name: direct ? type.name : aggregate(server, type.name),
      sourceModes,
      delivery,
    }
}

export async function offers(rt: Runtime, caller: Caller, direct?: string, managed = false) {
  const { gateway } = rt
  const { settings, allows } = await catalogAccess(rt, caller)
  const grants = caller.principal
    ? settings.grants.filter((g) => g.principal === caller.principal)
    : undefined
  const servers = gateway.registry
    .all()
    .filter(
      (s) =>
        s.enabled &&
        (!direct || s.id === direct) &&
        gateway.registry.allowed(caller, s.id) &&
        (!caller.principal ||
          openTo(settings, caller.principal) ||
          grants?.some((g) => g.name.startsWith(s.id + "_"))),
    )
  const sources: (string | null)[] = servers.map((s) => s.id)
  if (!direct) sources.push(null)
  const lists = await Promise.all(
    sources.map(async (server) => {
      try {
        const types = server ? await gateway.events(caller, server) : nativeTypes
        const result: Offer[] = []
        for (const type of types) {
          if (!allows(server, type.name)) continue
          const sourceModes = await modes(rt, server, type, settings)
          const offer = offered(
            server,
            type,
            sourceModes,
            allows(server, type.name, true),
            managed,
            direct,
          )
          if (offer) result.push(offer)
        }
        return result
      } catch (error) {
        if (direct) throw error
        return []
      }
    }),
  )
  return lists.flat().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

export async function resolveOffer(
  rt: Runtime,
  caller: Caller,
  name: string,
  direct?: string,
  managed = false,
): Promise<Offer> {
  // Resolve one source only. A slow or broken sibling must not delay a poll.
  const server =
    direct ??
    (nativeTypes.some((t) => t.name === name)
      ? null
      : rt.gateway.registry.all().find((s) => s.enabled && name.startsWith(s.id + "_"))?.id)
  if (server !== undefined) {
    const raw = server && !direct ? name.slice(server.length + 1) : name
    const { settings, allows } = await catalogAccess(rt, caller)
    if (!allows(server, raw)) throw new RpcError(-32024, "Forbidden")
    const type = (server ? await rt.gateway.events(caller, server) : nativeTypes).find(
      (t) => t.name === raw,
    )
    const offer =
      type &&
      offered(
        server,
        type,
        await modes(rt, server, type, settings),
        allows(server, raw, true),
        managed,
        direct,
      )
    if (offer) return offer
  }
  throw new RpcError(-32023, "Unknown event", { kind: "event" })
}

export async function listEvents(
  rt: Runtime,
  caller: Caller,
  cursor: unknown,
  direct?: string,
): Promise<Fields> {
  const entries = await offers(rt, caller, direct)
  if (!entries.length) throw new RpcError(-32601, "Method not found")
  const events = entries.map(({ type, name, delivery }) => ({
    name,
    delivery,
    description: type.description,
    inputSchema: type.inputSchema,
    payloadSchema: type.payloadSchema,
    ...(type.title === undefined ? {} : { title: type.title }),
    ...(type._meta === undefined ? {} : { _meta: type._meta }),
  }))
  const revision = await rt.db.get<{ revision: number }>(
    "SELECT revision FROM mcp_event_policy WHERE id=1",
  )
  const scope = hash([subject(caller), direct ?? null, revision?.revision, events])
  const token = (offset: number) =>
    Buffer.from(`${offset}:${hash([scope, offset])}`).toString("base64url")
  let offset = 0
  if (cursor !== undefined) {
    if (typeof cursor !== "string" || cursor.length > 128)
      throw new RpcError(-32602, "Invalid list cursor")
    offset = Number(Buffer.from(cursor, "base64url").toString().split(":")[0])
    if (
      !Number.isSafeInteger(offset) ||
      offset <= 0 ||
      offset % 100 ||
      offset >= events.length ||
      cursor !== token(offset)
    )
      throw new RpcError(-32602, "Stale list cursor")
  }
  return {
    resultType: "complete",
    events: events.slice(offset, offset + 100),
    ...(offset + 100 < events.length ? { nextCursor: token(offset + 100) } : {}),
  }
}
