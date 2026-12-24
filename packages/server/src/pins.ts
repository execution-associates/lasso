// What the person pinned to the sidebar, in the order they put it in, shared
// by every device: kv `pins`, a list of keys. A terminal's key is its address
// (t7, macmini/t2); a bot's is `bot:<name>`. A terminal's pin goes when its
// terminal does (closed, or marked done: a resumed one is a new terminal); a
// bot's when the bot is deleted.
import type { Db } from "@throne/chat-server/pg"

/** A bot's pin key. Addresses never hold a colon, so the two never meet. */
export const botPin = (name: string): string => `bot:${name}`

/** The bot a pin key names, or undefined for a terminal's. */
export const botOfPin = (key: string): string | undefined =>
  key.startsWith("bot:") ? key.slice(4) : undefined

export class Pins {
  constructor(private readonly db: Db) {}

  async all(): Promise<ReadonlyArray<string>> {
    const row = await this.db.get<{ value: string }>("SELECT value FROM kv WHERE key = 'pins'")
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
   * `gone` says which pins are of things that no longer exist, so they drop:
   * for a terminal, only one on a machine throne can see now, since a machine
   * that is out of reach for a moment still has its terminals.
   */
  set(
    key: string,
    pinned: boolean,
    gone: (key: string) => boolean = () => false,
  ): Promise<ReadonlyArray<string>> {
    return this.db.tx(async () => {
      const before = (await this.all()).filter((one) => one === key || !gone(one))
      return this.write(
        pinned
          ? before.includes(key)
            ? before
            : [...before, key]
          : before.filter((one) => one !== key),
      )
    })
  }

  /** Hands a pin on to another key, in the same place. */
  replace(from: string, to: string): Promise<ReadonlyArray<string>> {
    return this.db.tx(async () =>
      this.write((await this.all()).map((one) => (one === from ? to : one))),
    )
  }

  /**
   * Puts the pins in a new order: the keys given first, in that order, then
   * every pin they leave out (one made meanwhile) in the order it had. A key
   * that is not pinned is passed over: it pins nothing.
   */
  reorder(
    keys: ReadonlyArray<string>,
    gone: (key: string) => boolean = () => false,
  ): Promise<ReadonlyArray<string>> {
    return this.db.tx(async () => {
      const before = (await this.all()).filter((one) => !gone(one))
      const given = [...new Set(keys)].filter((one) => before.includes(one))
      return this.write([...given, ...before.filter((one) => !given.includes(one))])
    })
  }

  private async write(next: ReadonlyArray<string>): Promise<ReadonlyArray<string>> {
    await this.db.run(
      "INSERT INTO kv (key, value) VALUES ('pins', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      JSON.stringify(next),
    )
    return next
  }
}
