// Lasso's model gateway in a process of its own: `lasso llm`, under
// lasso-llm.service. Sessions on a gateway model, and the subagents the mod
// routes to one (an Astra reviewer), talk to it straight, so a lasso restart
// or deploy never cuts a reply off. scripts/deploy.sh restarts it only when
// the gateway's own code changed.
//
// Lasso sends sessions here while it answers, and to the gateway it still
// serves itself at /llm when it does not (a host without the unit, the unit
// down): both read the same providers from the same database.
import { serveLlm } from "./llm/gateway.ts"
import { startSettings } from "./server-settings.ts"
import { openStore } from "./store.ts"

/** Its loopback port: `LASSO_LLM_PORT`, else this. */
export const defaultLlmPort = 8381
/** What its /healthz answers, so lasso never mistakes another server on the port for it. */
export const llmHealth = "lasso-llm"

export const llmServiceUrl = (): string =>
  `http://127.0.0.1:${Number(process.env.LASSO_LLM_PORT ?? defaultLlmPort)}`

export async function runLlm(): Promise<void> {
  // A reader beside the lasso that owns the database, as a dev server is.
  const store = await openStore({ owner: false }).catch((error: unknown) => {
    console.error(`lasso llm: ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  })
  // The settings it reads (LASSO_LLM_LOG, LASSO_LLM_CAPTURE, env: keys) are the database's.
  await startSettings(store, process.env, false)
  const url = new URL(llmServiceUrl())
  Bun.serve({
    hostname: "127.0.0.1",
    port: Number(url.port),
    // A reply may stream for as long as a model takes; the gateway pings it.
    idleTimeout: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      if (path === "/healthz") return new Response(llmHealth)
      if (path.startsWith("/llm/")) return serveLlm(request, path.slice(4), { db: store })
      return new Response("not found", { status: 404 })
    },
  })
  console.log(`lasso llm: the model gateway on ${url.origin}/llm`)
  // The listener keeps the process alive; main.ts goes no further.
  await new Promise(() => {})
}

/**
 * Whether `lasso llm` answers on this machine, checked now and then. Until the
 * first check, and whenever one fails, sessions go to lasso's own /llm.
 */
export class LlmService {
  private up = false
  constructor(
    readonly url: string = llmServiceUrl(),
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async check(): Promise<boolean> {
    try {
      const answer = await this.fetchFn(`${this.url}/healthz`, {
        signal: AbortSignal.timeout(1000),
      })
      this.up = answer.ok && (await answer.text()) === llmHealth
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

/** The gateway a session on this machine is pointed at: the service's while it answers, else lasso's own. */
export const sessionGateway = (
  own: string | undefined,
  service: string | undefined,
): string | undefined => (own === undefined ? undefined : service ? `${service}/llm` : own)
