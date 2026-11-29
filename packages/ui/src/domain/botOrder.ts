// The order of the bots' list, as the person sets it: dragging a row or
// Alt+↑/↓ on it. The server keeps the order (reorder_bots), so every device
// lists them so; these are the pure steps the view and the update share.

/** How far a press moves before it is a drag, in CSS pixels; less is a click. */
export const dragThreshold = 4

/** Things with names, in `order`; any it leaves out after, as they were. */
export const inOrder = <A extends { readonly name: string }>(
  items: ReadonlyArray<A>,
  order: ReadonlyArray<string>,
): ReadonlyArray<A> => {
  const rank = new Map(order.map((name, at) => [name, at]))
  return items
    .map((item, at) => ({ item, at, rank: rank.get(item.name) ?? order.length + at }))
    .toSorted((a, b) => a.rank - b.rank)
    .map(({ item }) => item)
}

/** `names` with `name` moved `by` places, held at the ends. */
export const movedBy = (
  names: ReadonlyArray<string>,
  name: string,
  by: number,
): ReadonlyArray<string> => {
  const from = names.indexOf(name)
  if (from < 0) return names
  const to = Math.max(0, Math.min(names.length - 1, from + by))
  if (to === from) return names
  const rest = names.filter((one) => one !== name)
  return [...rest.slice(0, to), name, ...rest.slice(to)]
}

export interface RowBox {
  readonly name: string
  readonly top: number
  readonly height: number
}

/**
 * Where a drag would put its row: the new order, and the row the line shows
 * at (above it, or below the last). Its slot is how many of the other rows
 * have their middle above the pointer. Null when it would land where it is.
 */
export const dropOf = (
  names: ReadonlyArray<string>,
  drag: { readonly name: string; readonly y: number; readonly rows: ReadonlyArray<RowBox> },
): {
  readonly order: ReadonlyArray<string>
  readonly at: string
  readonly side: "before" | "after"
} | null => {
  if (!names.includes(drag.name)) return null
  const box = new Map(drag.rows.map((row) => [row.name, row]))
  const others = names.filter((one) => one !== drag.name)
  const slot = others.filter((one) => {
    const row = box.get(one)
    return row !== undefined && row.top + row.height / 2 < drag.y
  }).length
  const order = [...others.slice(0, slot), drag.name, ...others.slice(slot)]
  if (order.every((one, at) => one === names[at])) return null
  return slot < others.length
    ? { order, at: others[slot] as string, side: "before" }
    : { order, at: others[others.length - 1] as string, side: "after" }
}
