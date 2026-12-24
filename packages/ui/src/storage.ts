// What this browser remembers between visits. Storage can be missing or
// refuse (a private window), and the app works the same without it.

import { formerName } from "@throne/protocol"

/** A choice remembered under throne's former name counts until it is made again. */
export const remembered = (key: string): string | null => {
  try {
    const kept = globalThis.localStorage
    return kept?.getItem(key) ?? kept?.getItem(formerName(key)) ?? null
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
