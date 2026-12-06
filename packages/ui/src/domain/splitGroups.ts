// An agent's children sit in groups beside (or below) it: each group one pane,
// its terminals that pane's tabs. The person makes them with a pane's + (a tab
// in that pane) and its split (a pane of its own). Until they do, the children
// are dealt as lasso always has: two or fewer each in a pane, more as tabs of one.

export interface Group {
  readonly kids: ReadonlyArray<string>
  /** The tab showing, by address. */
  readonly on: string | null
}

/** Where a shell on its way goes: a tab of group `group`, or a group of its own after it. */
export interface Adding {
  readonly group: number
  readonly as: "tab" | "split"
}

const dealt = (kids: ReadonlyArray<string>, tab: number): ReadonlyArray<Group> =>
  kids.length <= 2
    ? kids.map((kid) => ({ kids: [kid], on: kid }))
    : [{ kids, on: kids[Math.min(Math.max(tab, 0), kids.length - 1)] ?? null }]

/**
 * The groups as drawn, for the children there are (by address, oldest first):
 * the person's groups kept to the children still there, with any the person
 * has not placed (an agent's own, say) as tabs of the last; with no groups of
 * the person's, dealt. `tab` is the one tab showing when they are dealt as one.
 */
export const groupsOf = (
  kids: ReadonlyArray<string>,
  kept: ReadonlyArray<Group> | undefined,
  tab = 0,
): ReadonlyArray<Group> => {
  if (kept === undefined) return dealt(kids, tab)
  const there = new Set(kids)
  const groups = kept
    .map((group) => ({ ...group, kids: group.kids.filter((kid) => there.has(kid)) }))
    .filter((group) => group.kids.length > 0)
  const placed = new Set(groups.flatMap((group) => group.kids))
  const newcomers = kids.filter((kid) => !placed.has(kid))
  const all =
    newcomers.length === 0
      ? groups
      : groups.length === 0
        ? dealt(newcomers, 0)
        : [
            ...groups.slice(0, -1),
            { ...groups.at(-1)!, kids: [...groups.at(-1)!.kids, ...newcomers] },
          ]
  // A closed tab that was showing: its group shows its last.
  return all.map((group) =>
    group.on !== null && group.kids.includes(group.on)
      ? group
      : { ...group, on: group.kids.at(-1) ?? null },
  )
}

/** The groups with `shell` where it was asked for, showing. */
export const placeShell = (
  groups: ReadonlyArray<Group>,
  shell: string,
  adding: Adding,
): ReadonlyArray<Group> => {
  // It may already be drawn as a newcomer: it moves.
  const without = groups
    .map((group) => ({ ...group, kids: group.kids.filter((kid) => kid !== shell) }))
    .map((group) => (group.on === shell ? { ...group, on: group.kids.at(-1) ?? null } : group))
  const at = Math.min(Math.max(adding.group, 0), without.length - 1)
  if (at < 0) return [{ kids: [shell], on: shell }]
  const placed =
    adding.as === "tab"
      ? without.map((group, index) =>
          index === at ? { kids: [...group.kids, shell], on: shell } : group,
        )
      : [...without.slice(0, at + 1), { kids: [shell], on: shell }, ...without.slice(at + 1)]
  return placed.filter((group) => group.kids.length > 0)
}

/** The groups with the tab `address` showing in its group. */
export const pickTab = (groups: ReadonlyArray<Group>, address: string): ReadonlyArray<Group> =>
  groups.map((group) => (group.kids.includes(address) ? { ...group, on: address } : group))
