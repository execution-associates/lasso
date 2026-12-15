// One subscription per UI on the existing Files stream. Count only frames
// the shell actually posted to, even when a UI has no such tab mounted.
export class PageMessages {
  private readonly viewers = new Set<(payload: string) => void>()
  private readonly pending = new Map<string, (count: number) => void>()

  watch(send: (payload: string) => void) {
    this.viewers.add(send)
    return () => this.viewers.delete(send)
  }

  acknowledge(receipt: string, count: number) {
    this.pending.get(receipt)?.(count)
  }

  async send(page: string, id: string, data: unknown): Promise<number> {
    const counts = await Promise.all(
      Array.from(
        this.viewers,
        (send) =>
          new Promise<number>((resolve) => {
            const receipt = crypto.randomUUID()
            const finish = (count: number) => {
              clearTimeout(timeout)
              this.pending.delete(receipt)
              resolve(count)
            }
            const timeout = setTimeout(() => finish(0), 1500)
            this.pending.set(receipt, finish)
            try {
              send(JSON.stringify({ page, id, data, receipt }))
            } catch {
              finish(0)
            }
          }),
      ),
    )
    return counts.reduce((sum, count) => sum + count, 0)
  }
}
