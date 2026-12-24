// Throne's model gateway in a process of its own: `throne llm`, under
// throne-llm.service. Sessions on a gateway model, and the subagents the mod
// routes to one (an Astra reviewer), talk to it straight, so a throne restart
// or deploy never cuts a reply off. infra/deploy.ts restarts it only when
// the gateway's own code changed.
//
// Throne sends sessions here while it answers, and to the gateway it still
// serves itself at /llm when it does not (a host without the unit, the unit
// down): both read the same providers from the same database.
import { createHash } from "node:crypto"
import { refuse } from "./guard.ts"
import { serveLlm } from "./llm/gateway.ts"
import { startSettings } from "./server-settings.ts"
import { databaseUrl, openStore } from "./store.ts"

/** Its loopback port: `THRONE_LLM_PORT`, else this. */
export const defaultLlmPort = 8381

/**
 * What its /healthz answers: its name and which database it reads, so throne
 * never sends sessions to another server on the port, nor to a gateway of
 * another throne's (another THRONE_DATABASE_URL) with that throne's keys.
 */
export const llmHealth = (url: string | undefined = databaseUrl()): string =>
  `throne-llm ${createHash("sha256")
    .update(url ?? "")
    .digest("hex")
    .slice(0, 16)}`

export const llmServiceUrl = (): string =>
  `http://127.0.0.1:${Number(process.env.THRONE_LLM_PORT ?? defaultLlmPort)}`

export async function runLlm(): Promise<void> {
  // A reader beside the throne that owns the database, as a dev server is.
  const store = await openStore({ owner: false }).catch((error: unknown) => {
    console.error(`throne llm: ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  })
  // The settings it reads (THRONE_LLM_LOG, THRONE_LLM_CAPTURE, env: keys) are the
  // database's, read again each minute: Settings changes them while throne runs.
  await startSettings(store, process.env, false)
  setInterval(() => void startSettings(store, process.env, false).catch(() => undefined), 60_000)
  const health = llmHealth()
  const port = Number(process.env.THRONE_LLM_PORT ?? defaultLlmPort)
  Bun.serve({
    hostname: "127.0.0.1",
    port,
    // A reply may stream for as long as a model takes; the gateway pings it.
    idleTimeout: 0,
    fetch(request) {
      // The local guard throne's own listener runs first: this machine's names
      // only, and no request a browser sends from another site.
      const refusal = refuse(request, true)
      if (refusal) return refusal
      const path = new URL(request.url).pathname
      if (path === "/healthz") return new Response(health)
      if (path.startsWith("/llm/")) return serveLlm(request, path.slice(4), { db: store })
      return new Response("not found", { status: 404 })
    },
  })
  console.log(`throne llm: the model gateway on ${llmServiceUrl()}/llm`)
  // The listener keeps the process alive; main.ts goes no further.
  await new Promise(() => {})
}

/**
 * Whether `throne llm` answers on this machine, checked now and then. Until the
 * first check, and whenever one fails, sessions go to throne's own /llm.
 */
export class LlmService {
  private up = false
  constructor(
    readonly url: string = llmServiceUrl(),
    private readonly fetchFn: typeof fetch = fetch,
    /** The answer of a gateway on this throne's database. */
    private readonly expected: string = llmHealth(),
  ) {}

  async check(): Promise<boolean> {
    try {
      const answer = await this.fetchFn(`${this.url}/healthz`, {
        signal: AbortSignal.timeout(1000),
      })
      this.up = answer.ok && (await answer.text()) === this.expected
    } catch {
      this.up = false
    }
    return this.up
  }

  /** Checks every `everyMs` from now on. */
  watch(everyMs = 5000): void {
    setInterval(() => void this.check(), everyMs).unref()
  }

  /** The service's address while it answers. */
  current(): string | undefined {
    return this.up ? this.url : undefined
  }
}

/** The gateway a session on this machine is pointed at: the service's while it answers, else throne's own. */
export const sessionGateway = (
  own: string | undefined,
  service: string | undefined,
): string | undefined => (own === undefined ? undefined : service ? `${service}/llm` : own)
