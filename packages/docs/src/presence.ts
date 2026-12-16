import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const natural = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
const validId = (value: unknown) =>
  record(value) && natural(value.client) && value.client <= 0xffffffff && natural(value.clock)
function position(value: unknown) {
  return (
    record(value) &&
    (value.type == null ? value.tname === "rich" : value.tname == null && validId(value.type)) &&
    (value.item == null || validId(value.item)) &&
    (value.assoc === undefined || Number.isSafeInteger(value.assoc))
  )
}
export function validPresence(value: unknown) {
  if (!record(value)) return false
  const { user, cursor } = value
  if (
    !record(user) ||
    typeof user.name !== "string" ||
    user.name.length > 100 ||
    !user.name.trim() ||
    typeof user.color !== "string" ||
    !/^#[0-9a-f]{6}$/i.test(user.color)
  )
    return false
  // y-tiptap publishes null on blur. Both ends of a visible selection must
  // be complete relative positions before another editor can render it.
  return cursor == null || (record(cursor) && position(cursor.anchor) && position(cursor.head))
}

/** Accept exactly one cursor. Identity, client id, and clock belong to the
 * authenticated connection. Never forward arbitrary awareness fields. */
export function stampGuestAwareness(data: Uint8Array, email: string, id: number, clock: number) {
  if (data.length > 16384) throw Error("Oversize presence")
  const decoder = decoding.createDecoder(data)
  if (decoding.readVarUint(decoder) !== 1) throw Error("Expected one cursor")
  decoding.readVarUint(decoder)
  decoding.readVarUint(decoder)
  const state: unknown = JSON.parse(decoding.readVarString(decoder))
  if (decoding.hasContent(decoder) || (state !== null && !record(state)))
    throw Error("Invalid cursor")
  const user = {
    name: (email || "Guest").slice(0, 100),
    color: ["#00796b", "#b45309", "#7c3aed", "#be185d", "#2563eb"][id % 5],
  }
  const value = state === null ? null : { user, cursor: state.cursor ?? null }
  if (value !== null && !validPresence(value)) throw Error("Invalid cursor")
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, 1)
  encoding.writeVarUint(encoder, id)
  encoding.writeVarUint(encoder, clock)
  encoding.writeVarString(encoder, JSON.stringify(value))
  const out = encoding.toUint8Array(encoder)
  if (out.length > 16384) throw Error("Oversize presence")
  return out
}
