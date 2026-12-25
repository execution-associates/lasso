// Throne's ⌘/Ctrl shortcuts and the person's own keys for them (Settings ›
// Appearance › Keyboard shortcuts). A combo is "mod+shift+o": mod is ⌘ on a
// Mac and Ctrl elsewhere, so a Mac keeps Ctrl for the Emacs keys of its text
// fields. "" is no key. The choices are kept with the appearance; App's view
// holds them here (`holdShortcuts`) so every label reads the same ones.

export const mac = (): boolean =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "")

export const shortcutActions = [
  { id: "palette", title: "Jump to an agent, a bot or a setting", keys: "mod+k" },
  { id: "git-agent", title: "New Git agent", keys: "mod+o" },
  { id: "scratch-agent", title: "New Scratch agent", keys: "mod+shift+o" },
  { id: "terminal", title: "New terminal", keys: "mod+i" },
  { id: "pane-terminal", title: "A new terminal, a tab beside the agent", keys: "mod+d" },
  { id: "turn-tabs", title: "The agent's tabs: beside it or below it", keys: "mod+shift+d" },
  { id: "expand", title: "Expand the tabs, or hide or show the pane", keys: "mod+shift+Enter" },
  { id: "agent-view", title: "Chat or Terminal", keys: "mod+shift+j" },
  { id: "inbox", title: "The inbox", keys: "mod+j" },
  { id: "now", title: "Now", keys: "mod+u" },
  // No key outside a Mac: Ctrl+E is the end of the line in a text field.
  { id: "new-task", title: "New task", keys: "mod+e" },
  { id: "sidebar", title: "Hide or show the sidebar", keys: "mod+b" },
  { id: "pane", title: "Hide or show the pane beside an agent or a bot", keys: "mod+\\" },
  { id: "mode", title: "Appearance: System, Light, Dark", keys: "mod+shift+l" },
  { id: "help", title: "Keyboard shortcuts", keys: "mod+shift+?" },
] as const

export type ShortcutId = (typeof shortcutActions)[number]["id"]
export type ShortcutKeys = Readonly<Record<string, string>>

export const defaultKeys = (id: ShortcutId, onMac = mac()): string =>
  id === "new-task" && !onMac ? "" : shortcutActions.find((one) => one.id === id)!.keys

export const keysFor = (id: ShortcutId, chosen: ShortcutKeys = held): string =>
  chosen[id] ?? defaultKeys(id)

let held: ShortcutKeys = {}

export const holdShortcuts = (chosen: ShortcutKeys | undefined): void => {
  held = chosen ?? {}
}

const parse = (combo: string) => {
  const parts = combo.split("+")
  const key = parts.pop() ?? ""
  return { key, has: (modifier: string) => parts.includes(modifier) }
}

/** The press a combo asks for on a Mac or elsewhere, to tell two combos apart. */
const pressOf = (combo: string, onMac: boolean): string => {
  const { key, has } = parse(combo)
  return [
    has("ctrl") || (has("mod") && !onMac),
    has("meta") || (has("mod") && onMac),
    has("alt"),
    has("shift"),
    key,
  ].join(" ")
}

/**
 * The other shortcuts whose key is this one's, on a Mac or elsewhere: the
 * choices follow the person to every browser, so both are looked at.
 */
export const takenBy = (id: ShortcutId, chosen: ShortcutKeys) =>
  shortcutActions.filter(
    (one) =>
      one.id !== id &&
      [true, false].some((onMac) => {
        const mine = chosen[id] ?? defaultKeys(id, onMac)
        const theirs = chosen[one.id] ?? defaultKeys(one.id, onMac)
        return mine !== "" && theirs !== "" && pressOf(mine, onMac) === pressOf(theirs, onMac)
      }),
  )

/** The rows a combo matches, as HtmlSubscription.keySequences takes them. */
export const rowsFor = (combo: string) => {
  if (combo === "") return []
  const { key, has } = parse(combo)
  const mod = has("mod")
  const shape = {
    ctrl: has("ctrl") || (mod && !mac()),
    meta: has("meta") || (mod && mac()),
    alt: has("alt"),
    shift: has("shift"),
  }
  // Shift changes what a key types: a letter's capital, and / to ?.
  const typed = !shape.shift
    ? [key === "Plus" ? "+" : key]
    : key === "Plus"
      ? ["+"]
      : key === "?"
        ? ["?", "/"]
        : [...new Set([key, key.toUpperCase()])]
  return typed.map((one) => ({ key: one, ...shape }))
}

/** The combo a key press makes; null for a modifier alone, or with no ⌘, Ctrl or Alt. */
export const comboOf = (press: {
  readonly key: string
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey: boolean
  readonly shiftKey: boolean
}): string | null => {
  if (["Control", "Meta", "Alt", "Shift", "Dead", "AltGraph"].includes(press.key)) return null
  if (!press.ctrlKey && !press.metaKey && !press.altKey) return null
  const primary = mac() ? press.metaKey : press.ctrlKey
  const key =
    press.shiftKey && press.key === "/"
      ? "?"
      : press.key.length === 1
        ? press.key.toLowerCase()
        : press.key
  return [
    primary && "mod",
    !mac() && press.metaKey && "meta",
    mac() && press.ctrlKey && "ctrl",
    press.altKey && "alt",
    press.shiftKey && "shift",
    key === " " ? "Space" : key === "+" ? "Plus" : key,
  ]
    .filter(Boolean)
    .join("+")
    .replace(/Space$/, " ")
}

/** How a combo reads: ⌘⇧O. Empty for no key. */
export const comboLabel = (combo: string): string => {
  if (combo === "") return ""
  const { key, has } = parse(combo)
  // Shift is part of typing ?, so ⌘? says it alone.
  return [
    has("mod") ? "⌘" : "",
    has("ctrl") ? "⌃" : "",
    has("meta") ? "Meta+" : "",
    has("alt") ? "⌥" : "",
    has("shift") && key !== "?" ? "⇧" : "",
    key === " " ? "Space" : key === "Plus" ? "+" : key.length === 1 ? key.toUpperCase() : key,
  ].join("")
}

export const keyLabel = (id: ShortcutId): string => comboLabel(keysFor(id))

/** "Now · ⌘U", or "Now" with no key. */
export const withKey = (text: string, id: ShortcutId): string => {
  const label = keyLabel(id)
  return label === "" ? text : `${text} · ${label}`
}

/** "New terminal (⌘D)", or without the brackets with no key. */
export const withKeyInBrackets = (text: string, id: ShortcutId): string => {
  const label = keyLabel(id)
  return label === "" ? text : `${text} (${label})`
}

/** The aria-keyshortcuts value; undefined with no key. */
export const ariaKeys = (id: ShortcutId): string | undefined => {
  const combo = keysFor(id)
  if (combo === "") return undefined
  const { key, has } = parse(combo)
  const rest = [
    has("alt") && "Alt",
    has("shift") && "Shift",
    key === "\\" ? "Backslash" : key === " " ? "Space" : key.length === 1 ? key.toUpperCase() : key,
  ].filter(Boolean)
  const firsts = has("mod")
    ? ["Meta", "Control"]
    : [has("ctrl") ? "Control" : has("meta") ? "Meta" : null]
  return firsts.map((first) => [first, ...rest].filter(Boolean).join("+")).join(" ")
}

/** The choices once `id` has `keys` ("" for none, null for its default), and what lost its key to it. */
export const withShortcut = (id: ShortcutId, keys: string | null, chosen: ShortcutKeys) => {
  const next: Record<string, string> = { ...chosen }
  // Left out only when it is the default everywhere: a Mac's can be another than elsewhere.
  if (keys === null || [true, false].every((onMac) => defaultKeys(id, onMac) === keys))
    delete next[id]
  else next[id] = keys
  // One key does one thing: whatever had it before loses it.
  const taken = takenBy(id, next)
  for (const one of taken) next[one.id] = ""
  return { next, taken }
}
