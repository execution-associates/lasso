import type { Files } from "./files.ts"
import { stateViewer, type StateAddress } from "./page-state.ts"

// One subscription per UI on the existing Files stream. Count only frames
// the shell actually posted to, even when a UI has no such tab mounted.
export class PageMessages {
  edge?: (
    page: string,
    id: string,
  ) =>
    | { send(frame: object): void; write(key: string, value: unknown, rev: number): void }
    | undefined
  private readonly viewers = new Map<(payload: string) => void, string>()
  private readonly pending = new Map<string, (count: number) => void>()

  watch(send: (payload: string) => void, viewer: string = stateViewer) {
    this.viewers.set(send, viewer)
    return () => this.viewers.delete(send)
  }

  change(at: StateAddress, key: string, value: unknown, rev: number, by: string, origin?: string) {
    const { page, id, scope, viewer } = at
    if (scope === "shared" && origin !== "edge" && rev)
      this.edge?.(page, id)?.write(key, value, rev)
    const load = value !== undefined && Buffer.byteLength(JSON.stringify(value)) > 16 * 1024
    const payload = JSON.stringify({
      type: "state.change",
      page,
      id,
      scope,
      key,
      ...(load ? { load: true } : { value }),
      rev,
      by,
      origin,
    })
    for (const [send, who] of this.viewers) {
      if (scope === "mine" && viewer !== who) continue
      try {
        send(payload)
      } catch {
        this.viewers.delete(send)
      }
    }
  }

  acknowledge(receipt: string, count: number) {
    this.pending.get(receipt)?.(count)
  }

  async send(page: string, id: string, data: unknown): Promise<number> {
    this.edge?.(page, id)?.send({ type: "send_page", data })
    const counts = await Promise.all(
      Array.from(
        this.viewers.keys(),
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

// A stopped reader must not retain an unbounded history of opens, receipts,
// changes or heartbeats. EventSource reconnects after the stream closes.
export function openFileStream(request: Request, files: Files, messages: PageMessages): Response {
  const encoder = new TextEncoder()
  let stop = () => {}
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        const send = (text: string) => {
          const bytes = encoder.encode(text)
          if ((controller.desiredSize ?? 0) < bytes.byteLength) {
            stop()
            controller.close()
            return
          }
          controller.enqueue(bytes)
        }
        const unwatch = files.watch((one) => send(`data: ${JSON.stringify(one)}\n\n`))
        const unwatchPages = messages.watch((payload) =>
          send(`event: page-message\ndata: ${payload}\n\n`),
        )
        const beat = setInterval(() => send(": beat\n\n"), 15000)
        stop = () => {
          unwatch()
          unwatchPages()
          clearInterval(beat)
          request.signal.removeEventListener("abort", stop)
        }
        request.signal.addEventListener("abort", stop)
        // Flush the response now, even if no agent opens anything before the first beat.
        send(": ready\n\n")
      },
      cancel() {
        stop()
      },
    },
    { highWaterMark: 256 * 1024, size: (chunk) => chunk?.byteLength ?? 0 },
  )
  return new Response(body, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
  })
}
