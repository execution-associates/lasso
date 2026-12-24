import type { Db } from "@throne/chat-server/pg"
import type { Gateway } from "../catalog.ts"
import type { EventLog } from "../../log/log.ts"
import type { PushItem } from "../../push/model.ts"
import type { Caller } from "../registry.ts"
import type { Fields } from "../protocol.ts"
import type { EventDeliveryMode, EventOccurrence, DeliveryStatus } from "./beta/schema.ts"
import { createHash, randomBytes } from "node:crypto"
import { canonicalize } from "json-canonicalize"

export type Target =
  | { kind: "agent"; address: string; createdMs: number; program: string; owner: string }
  | { kind: "bot"; name: string; id: string }
  | { kind: "webhook"; url: string; name: string }
  /** A push source (push/), whose routes take it on. */
  | { kind: "source"; id: string }
export interface Subscription {
  id: string
  key_hash: string
  owner: string
  caller: Caller
  server: string | null
  source_generation: string | null
  name: string
  args: Fields
  mode: EventDeliveryMode
  requested: string
  max_age: number | null
  target: Target
  state: "starting" | "active" | "paused" | "blocked" | "terminated" | "cleanup"
  generation: number
  cursor: string | null
  due: number
  failures: number
  lease_until: number
  started: number | null
  route: string | null
  callback: string | null
  upstream_id: string | null
  upstream_expiry: number | null
  upstream_status: DeliveryStatus | null
  ack_cursor: string | null
  expires: number | null
  rotation: number
  previous_until: number | null
  last_gap: number | null
  last_error: string | null
  last_delivery: number | null
  failed_since: number | null
  delivery_error: string | null
}
export interface Item {
  seq: number
  subscription: string
  kind: "event" | "gap" | "terminated" | "barrier"
  event_id: string | null
  occurrence: EventOccurrence | null
  checkpoint: string | null
  lease_until: number
  due: number
  attempts: number
  message_id: string
  delivered: number | null
  abandoned: number | null
  read_at: number | null
  batch: string | null
}
export interface Policy {
  callbackOrigin?: string
  allowedUrls: string[]
  grants: { principal: string; name: string; webhook: boolean }[]
  pollFloorMs: number
  /** Whether agents and bots may take any event of the servers they may use; all when unset. */
  agentsDefault?: "all" | "custom"
  botsDefault?: "all" | "custom"
  /** Servers whose events nobody takes. */
  serversOff?: string[]
}
export interface Runtime {
  db: Db
  log?: EventLog
  /** Takes an event for a push source, in the transaction that acknowledges it. */
  push?: (source: string, item: PushItem) => Promise<unknown>
  gateway: Gateway
  admins: () => readonly string[]
  held: () => boolean
  target: (principal: string) => Promise<Target | undefined>
  connected: () => boolean
  poke: () => void
  abort: (id: string) => void
}
export const aggregate = (server: string | null, name: string) =>
  server ? `${server}_${name}` : name
export const hash = (value: unknown) =>
  createHash("sha256").update(canonicalize(value)).digest("base64url")
export const nonce = () => randomBytes(32).toString("base64url")
export const secretKey = (id: string, direction: "in" | "out", rotation = 0) =>
  `mcp-events:${id}:${direction}:${rotation}`
export const subject = (caller: Caller) =>
  caller.principal ?? (caller.email ? `access:${caller.email}` : caller.user)
