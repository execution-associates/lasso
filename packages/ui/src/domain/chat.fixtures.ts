import type { Ask } from "./chat.ts"

/** When the fixtures' clocks start: asks are written seconds after it. */
export const epoch = Date.parse("2026-11-28T10:00:00Z")

export const at = (seconds: number): string => new Date(epoch + seconds * 1000).toISOString()

/** An open ask from `stub`, written `seconds` after the epoch; pass what the test is about. */
export const ask = (id: string, seconds: number, fields: Partial<Ask> = {}): Ask => ({
  id,
  bot: "stub",
  question: `Question ${id}?`,
  category: "other",
  options: [
    { id: "yes", label: "Yes" },
    { id: "no", label: "No" },
  ],
  allow_other: true,
  state: "open",
  revision: 1,
  created_at: at(seconds),
  ...fields,
})
