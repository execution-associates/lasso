// What this browser remembers between visits. Storage can be missing or
// refuse (a private window), and the app works the same without it.

export const remembered = (key: string): string | null => {
  try {
    return globalThis.localStorage?.getItem(key) ?? null
  } catch {
    return null
  }
}

export const remember = (key: string, value: string): void => {
  try {
    globalThis.localStorage?.setItem(key, value)
  } catch {
    // Not remembered; nothing else changes.
  }
}
