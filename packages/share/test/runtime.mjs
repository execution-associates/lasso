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
  async fetch(req) {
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
