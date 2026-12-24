import { headerOf } from "@throne/protocol"
// The editor calls out to its own Throne. Never persist a draft or put it on the fleet.
type Job = { id: string; expected?: string; text?: string; cursor?: number }
type Reply = {
  status: "ok" | "conflict" | "unavailable"
  text: string
  cursor: number
  noBridge?: boolean
}
const unavailable: Reply = { status: "unavailable", text: "", cursor: 0 }
// After a restart a polling mod can be backing off for 15 seconds. Give it
// several chances to reconnect before treating a local editor as absent.
const reconnectMs = 60_000
const absent: Reply = { ...unavailable, noBridge: true }
const POLL_MS = 20_000
const EXCHANGE_MS = 5000
const FIRST_CONTACT_MS = 400
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } })

export class Drafts {
  private readonly seen = new Set<string>()
  private readonly readyAt: number
  constructor(
    private readonly composer?: (address: string, typing: boolean) => void,
    private readonly now: () => number = Date.now,
  ) {
    this.readyAt = now() + reconnectMs
  }
  // The native editor clears without sending keystrokes. For the duration of
  // herdr-core's draft hold, paste through that editor instead of terminal.send.
  private readonly cleared = new Map<string, NodeJS.Timeout>()

  read(terminal: string, options?: { delivery?: boolean }): Promise<Reply> {
    return this.exchange(terminal, { id: crypto.randomUUID() }, options?.delivery)
  }

  write(
    terminal: string,
    change: { expected: string; text: string; cursor: number },
    options?: { delivery?: boolean },
  ): Promise<Reply> {
    return this.exchange(terminal, { ...change, id: crypto.randomUUID() }, options?.delivery)
  }

  async fillForSend(terminal: string, text: string): Promise<Reply | undefined> {
    if (!this.cleared.has(terminal)) return undefined
    return this.exchange(terminal, {
      id: crypto.randomUUID(),
      expected: "",
      text,
      cursor: text.length,
    })
  }
  private readonly listeners = new Map<string, (job?: Job) => void>()
  // A live editor is briefly between polls after every timeout and every reply.
  private readonly recent = new Map<string, NodeJS.Timeout>()
  private readonly pending = new Map<
    string,
    {
      job: Job
      delivery: boolean
      delivered: boolean
      timer: NodeJS.Timeout
      finish: (reply: Reply) => void
    }
  >()

  private listen(terminal: string, signal: AbortSignal): Promise<Response> {
    this.seen.add(terminal)
    // Two copies (e.g. during plugin reload) must not wake each other's poll in a loop.
    if (this.listeners.has(terminal)) return Promise.resolve(json({}, 409))
    if (signal.aborted) return Promise.resolve(json({}))
    const recent = this.recent.get(terminal)
    if (recent) recent.refresh()
    else {
      this.recent.set(
        terminal,
        setTimeout(() => this.recent.delete(terminal), POLL_MS + EXCHANGE_MS).unref(),
      )
    }
    const pending = this.pending.get(terminal)
    if (pending && !pending.delivered) {
      // The first-contact cutoff is for finding the editor, not reading it.
      clearTimeout(pending.timer)
      pending.timer = setTimeout(() => pending.finish(unavailable), EXCHANGE_MS)
      pending.delivered = true
      return Promise.resolve(json(pending.job))
    }
    const { promise, resolve } = Promise.withResolvers<Response>()
    const abort = () => {
      clearTimeout(this.recent.get(terminal))
      this.recent.delete(terminal)
      finish()
    }
    const timer = setTimeout(() => finish(), POLL_MS)
    const finish = (job?: Job) => {
      clearTimeout(timer)
      signal.removeEventListener("abort", abort)
      this.listeners.delete(terminal)
      resolve(json(job ?? {}))
    }
    this.listeners.set(terminal, finish)
    signal.addEventListener("abort", abort, { once: true })
    return promise
  }

  private exchange(terminal: string, job: Job, delivery = false): Promise<Reply> {
    // Only a local editor can poll this bridge.
    if (delivery && terminal.includes("/")) return Promise.resolve(absent)
    // Chat takes priority. A late answer for a cancelled job cannot match the new id.
    const previous = this.pending.get(terminal)
    if (!delivery && previous?.delivery) previous.finish(unavailable)
    const listener = this.listeners.get(terminal)
    if (this.pending.has(terminal)) return Promise.resolve({ ...unavailable, status: "conflict" })
    const { promise, resolve } = Promise.withResolvers<Reply>()
    const finish = (reply: Reply) => {
      clearTimeout(pending.timer)
      this.pending.delete(terminal)
      resolve(reply)
    }
    // Claude can throttle the next poll between read, clear and an immediate
    // Send. Only a first contact with no known editor needs a short cutoff.
    const connected =
      delivery || this.recent.has(terminal) || job.text === "" || this.cleared.has(terminal)
    const pending = {
      job,
      delivery,
      delivered: !!listener,
      finish,
      timer: setTimeout(
        () => {
          const missing = delivery && !this.seen.has(terminal) && this.now() >= this.readyAt
          finish(missing ? absent : unavailable)
        },
        connected ? EXCHANGE_MS : FIRST_CONTACT_MS,
      ),
    }
    this.pending.set(terminal, pending)
    listener?.(job)
    return promise
  }

  async serve(
    request: Request,
    path: string,
    local: boolean,
    ready: (terminal: string) => boolean,
  ): Promise<Response> {
    if (request.method !== "POST") return json({}, 405)
    if (path === "/api/draft/mine" || path === "/api/draft/mine/result") {
      if (!local) return json({}, 403)
      const terminal = headerOf(request.headers, "x-throne-terminal") ?? ""
      if (!/^t[0-9a-z]{1,32}$/.test(terminal)) return json({}, 400)
      if (path === "/api/draft/mine") return this.listen(terminal, request.signal)
      const body = (await request.json().catch(() => null)) as (Reply & { id: string }) | null
      const pending = this.pending.get(terminal)
      if (!pending?.delivered || body?.id !== pending.job.id) return json({}, 409)
      if (
        typeof body.text !== "string" ||
        !Number.isInteger(body.cursor) ||
        !["ok", "conflict", "unavailable"].includes(body.status)
      )
        return json({}, 400)
      pending.finish({ status: body.status, text: body.text, cursor: body.cursor })
      return json({})
    }
    const terminal = /^\/api\/draft\/(t[0-9a-z]{1,32})$/.exec(path)?.[1]
    if (!terminal) return json({}, 404)
    if (!ready(terminal)) return json(unavailable)
    const body = (await request.json().catch(() => null)) as Partial<Job> | null
    if (!body || typeof body !== "object") return json({}, 400)
    const job: Job = { id: crypto.randomUUID() }
    if (body.expected !== undefined || body.text !== undefined) {
      if (
        typeof body.expected !== "string" ||
        typeof body.text !== "string" ||
        !Number.isInteger(body.cursor)
      )
        return json({}, 400)
      job.expected = body.expected
      job.text = body.text
      job.cursor = body.cursor!
      this.composer?.(terminal, job.text !== "")
    }
    const reply = await this.exchange(terminal, job)
    // Only a clear from Chat prepares a later Chat send. Delivery restores its own draft.
    if (job.expected && job.text === "" && reply.status === "ok" && reply.text === "") {
      clearTimeout(this.cleared.get(terminal))
      this.cleared.set(terminal, setTimeout(() => this.cleared.delete(terminal), 60_000).unref())
    }
    return json(reply)
  }
}
