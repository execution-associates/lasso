// Keep only activity and the likelihood of an unsent prompt, never the keys.
export class HumanInput {
  private readonly activity = new Map<string, { lastKeyAt: number; typing: boolean }>()

  constructor(private readonly now: () => number = Date.now) {}

  read(address: string) {
    return this.activity.get(address) ?? { lastKeyAt: null, typing: false }
  }

  keys(address: string, bytes: Uint8Array): void {
    const last = bytes.at(-1)
    if (last !== undefined) this.composer(address, last !== 13 && last !== 3 && last !== 21)
  }

  composer(address: string, typing: boolean): void {
    this.activity.set(address, { lastKeyAt: this.now(), typing })
  }

  prune(live: ReadonlySet<string>): void {
    for (const address of this.activity.keys())
      if (!live.has(address)) this.activity.delete(address)
  }
}
