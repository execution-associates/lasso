// Loaded only by Miniflare. No mail or clock controls enter the upload bundle.
import worker, { Share as Base } from "./worker.mjs"
export default worker
export class Share extends Base {
  constructor(ctx, env) {
    super(ctx, {
      ...env,
      HOSTS: new Proxy(env.HOSTS, {
        get: (hosts, host) => hosts[host] ?? { from: "share@mail.example.test" },
      }),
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
    if (req.headers.has("test-doc-cost")) {
      const snapshot = this.room.read("")
      const current = this.room.current
      const same = current === this.previous
      this.previous = current
      return Response.json({ same, snapshot: Array.from(snapshot) })
    }
    if (req.headers.has("test-doc-burst")) {
      const guest = this.ctx.getWebSockets("guest")[0]
      const link = this.ctx.getWebSockets("link")[0]
      let code = 0,
        count = 0
      const ws = {
        deserializeAttachment: () => guest.deserializeAttachment(),
        send: () => count++,
        close: (c) => {
          code = c
        },
      }
      const now = Date.now
      const at = now()
      try {
        Date.now = () => at
        for (let i = 0; i < 300; i++) {
          this.room.guest(ws, Uint8Array.of(0, 0, 0).buffer)
          if (code) break
          this.room.owner(
            link,
            JSON.stringify({ type: "docAck", id: link.deserializeAttachment().inflight, ok: true }),
          )
        }
      } finally {
        Date.now = now
      }
      return Response.json({ code, count })
    }
    if (req.headers.has("test-reload-room")) {
      this.room = new this.room.constructor(this.ctx, this.guests)
      return new Response(null, { status: 204 })
    }
    if (req.headers.has("test-object")) return new Response(this.ctx.id.toString())
    if (req.headers.has("test-slow")) {
      const now = Date.now
      let calls = 0
      try {
        Date.now = () => now() + (calls++ ? 65000 : 0)
        return await super.fetch(req)
      } finally {
        Date.now = now
      }
    }
    if (req.headers.has("test-failure")) {
      const original = this.guests.config
      try {
        this.guests.config = () => {
          throw new TypeError("private test input")
        }
        return await super.fetch(req)
      } finally {
        this.guests.config = original
      }
    }
    if (req.headers.has("test-requests")) {
      const sql = this.ctx.storage.sql
      if (req.headers.get("test-requests") === "daily") {
        const bucket = "email:" + req.headers.get("test-email")
        for (let i = 0; i < 10; i++)
          sql.exec("INSERT INTO requests VALUES(?,?)", bucket, Date.now() - 7200000)
      }
      if (req.headers.get("test-requests") === "fill")
        sql.exec(
          "WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM ids WHERE i<1024) INSERT INTO requests SELECT 'ip:'||i,?+i FROM ids",
          Date.now() - 10000,
        )
      return Response.json(
        sql
          .exec(
            "SELECT count(DISTINCT bucket) n,min(at) oldest FROM requests WHERE bucket LIKE 'ip:%'",
          )
          .one(),
      )
    }
    if (req.headers.has("test-rejected")) {
      let code = 0,
        reply
      const ws = {
        send: (text) => {
          reply = JSON.parse(text)
        },
        readyState: 1,
        deserializeAttachment: () => ({ kind: "guest" }),
        close: (c) => {
          code = c
        },
      }
      for (let i = 0; i < 721; i++) this.webSocketMessage(ws, i % 2 ? "{" : new ArrayBuffer(1))
      this.webSocketMessage(ws, JSON.stringify({ type: "state", id: "busy" }))
      const initial = code
      for (let i = 0; i < 1100; i++) this.webSocketMessage(ws, "{")
      return Response.json({ reply, initial, code })
    }
    if (req.headers.has("test-sockets"))
      return Response.json(
        this.ctx
          .getWebSockets("guest")
          .filter((s) => s.readyState === 1)
          .map((s) => s.deserializeAttachment().ip),
      )
    if (req.headers.has("test-stats")) {
      if (!this.active)
        return Response.json({ active: false, slug: !!this.ctx.storage.kv.get("slug") })
      const count = (table) => this.ctx.storage.sql.exec(`SELECT count(*) n FROM ${table}`).one().n
      return Response.json({
        active: true,
        sessions: count("sessions"),
        capabilities: count("capabilities"),
        usage: count("usage"),
      })
    }
    if (req.headers.has("test-early")) {
      const headers = new Headers(req.headers)
      headers.set("content-length", String(26 * 1024 * 1024))
      const request = {
        headers,
        method: req.method,
        url: req.url,
        get body() {
          throw new Error("body accessed")
        },
      }
      try {
        await this.signer.admin(request)
        return new Response(null, { status: 401 })
      } catch (error) {
        return error instanceof Response ? error : new Response(null, { status: 500 })
      }
    }
    if (req.headers.has("test-drop")) {
      for (const ws of this.ctx.getWebSockets("guest"))
        ws.close(req.headers.get("test-drop") === "capacity" ? 4003 : 4000)
      return new Response(null, { status: 204 })
    }
    // Exercise the real SQL implementation without thousands of network round trips.
    if (req.headers.has("test-store")) {
      const { at, steps = [] } = await req.json()
      this.clock = at
      this.store.prune()
      const results = []
      for (const {
        ip = "192.0.2.1",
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
              ).accepted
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
            ip,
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
