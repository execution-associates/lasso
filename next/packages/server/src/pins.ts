// The agents the person pinned to the top of the sidebar, in the order they
// were pinned, shared by every device: kv `pins`, a list of terminal
// addresses. A pin is of a terminal, so it goes when its terminal does
// (closed, or marked done: a resumed one is a new terminal).
import type { Database } from "bun:sqlite"

export class Pins {
  constructor(private readonly db: Database) {}

  all(): ReadonlyArray<string> {
    const row = this.db
      .query<{ value: string }, []>("SELECT value FROM kv WHERE key = 'pins'")
      .get()
    if (!row) return []
    try {
      const parsed: unknown = JSON.parse(row.value)
      return Array.isArray(parsed) ? parsed.filter((one) => typeof one === "string") : []
    } catch {
      return []
    }
  }

  /**
   * Pins one at the end, or unpins it; a pin already there keeps its place.
   * `gone` says which pins are of terminals that no longer exist, so they
   * drop: only those on a machine lasso can see now, since a machine that is
   * out of reach for a moment still has its terminals.
   */
  set(
    address: string,
    pinned: boolean,
    gone: (address: string) => boolean = () => false,
  ): ReadonlyArray<string> {
    const before = this.all().filter((one) => one === address || !gone(one))
    const next = pinned
      ? before.includes(address)
        ? before
        : [...before, address]
      : before.filter((one) => one !== address)
    this.db
      .query(
        "INSERT INTO kv (key, value) VALUES ('pins', $value) ON CONFLICT (key) DO UPDATE SET value = $value",
      )
      .run({ value: JSON.stringify(next) })
    return next
  }
}
