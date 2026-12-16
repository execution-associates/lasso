// Loaded only by Miniflare. No mail or clock controls enter the upload bundle.
import worker, { Share as Base } from "./worker.mjs"
export default worker
export class Share extends Base {
  constructor(ctx, env) {
    super(ctx, {
      ...env,
      MAIL: {
        send: (message) =>
          env.SINK.fetch("https://sink.invalid/", {
            method: "POST",
            body: JSON.stringify(message),
          }),
      },
    })
  }
  now() {
    return this.clock ?? Date.now()
  }
  async fetch(req) {
    if (req.headers.has("test-drop")) {
      for (const ws of this.ctx.getWebSockets("guest")) ws.close(4000)
      return new Response(null, { status: 204 })
    }
    // Exercise the real SQL implementation without thousands of network round trips.
    if (req.headers.has("test-store")) {
      const { at, steps = [] } = await req.json()
      this.clock = at
      this.store.prune()
      const results = []
      for (const {
        viewer = "d.test",
        count = 1,
        op = "set",
        scope = "mine",
        key = "k",
        value = 1,
        distinct = false,
        link = false,
        rev,
      } of steps) {
        let accepted = 0,
          last
        for (let i = 0; i < count; i++) {
          const name = key + (distinct ? i : "")
          if (op === "ack") {
            this.store.acknowledge(name, rev)
            continue
          }
          if (op === "event") {
            if (
              this.store.event(
                { name: "pick" },
                viewer,
                "anonymous",
                { deliver: { pick: "hold" } },
                "192.0.2.1",
              )
            )
              accepted++
            continue
          }
          last = this.store.state(
            { key: name, scope, op, value, rev: rev + i },
            viewer,
            viewer,
            link,
            true,
          )
          if (last.ok) accepted++
        }
        results.push({ accepted, error: last?.error, rev: last?.rev })
      }
      return Response.json({
        results,
        burst: this.store.flush(),
        snapshot: [...this.store.snapshot()].length,
      })
    }
    if (!req.headers.has("test-expired")) return super.fetch(req)
    const now = Date.now
    try {
      Date.now = () => now() + 8 * 86400000
      return await super.fetch(req)
    } finally {
      Date.now = now
    }
  }
}
