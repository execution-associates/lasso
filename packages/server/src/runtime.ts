// Throne's production startup resources, each acquired as a scoped Effect Layer
// and released in reverse acquisition order. main.ts composes these layers with
// the rest of the server's wiring; tests and the e2e harness can build the same
// resources against their own process environment.
import { Context, Effect, Layer, ManagedRuntime } from "effect"
import type { Db } from "@throne/chat-server/pg"
import { mkdirSync, realpathSync } from "node:fs"
import { accessFromEnv, type AccessIdentity, type AccessVerifier } from "./access.ts"
import {
  AccessListener,
  accessListenerWant,
  loopback,
  type AccessListenerStatus,
  type Opened,
} from "./access-listener.ts"
import { Access, publicHostname, type CloudflareSettings } from "./cloudflare.ts"
import type { ClaudeUpdates } from "./claude-updates.ts"
import { startDurable, type DurableWork, type ShareStep } from "./durable.ts"
import type { JobWorkService } from "./jobs/workflow.ts"
import { Gateway } from "./gateway/catalog.ts"
import type { StdioOptions } from "./gateway/stdio.ts"
import type { Role } from "./http.ts"
import { Lease } from "./lease.ts"
import { type Started, startSettings } from "./server-settings.ts"
import { openStore, stateDir } from "./store.ts"

export class Database extends Context.Service<Database, Db>()("throne/Database") {}
export class ServerSettings extends Context.Service<
  ServerSettings,
  {
    readonly started: Started
    readonly runsLoops: boolean
  }
>()("throne/Settings") {}
export class RunnerLease extends Context.Service<RunnerLease, Lease>()("throne/RunnerLease") {}

const asError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)))

// DBOS and the pool have a bounded drain on SIGTERM. Don't leave a timer
// running when a resource shuts down promptly.
function drain(label: string, close: () => Promise<void>, ms: number) {
  return Effect.tryPromise({ try: close, catch: asError }).pipe(
    Effect.timeout(ms),
    Effect.catch((error) => Effect.logError(`${label} shutdown failed`, error)),
  )
}

const databaseLive = Layer.effect(
  Database,
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        openStore({
          owner: process.env.THRONE_RUNNER !== "0",
          lost: (why) => {
            console.error(`throne: lost the database's owner lock (${why}); exiting to start again`)
            process.exit(1)
          },
        }),
      catch: asError,
    }),
    (db) => drain("Database", () => db.close(), 5000),
  ),
)

const settingsLive = Layer.effect(
  ServerSettings,
  Effect.gen(function* () {
    const store = yield* Database
    const runsLoops = process.env.THRONE_RUNNER !== "0"
    const started = yield* Effect.tryPromise({
      try: () => startSettings(store, process.env, runsLoops),
      catch: asError,
    })
    return { started, runsLoops }
  }),
)

const runnerLeaseLive = Layer.effect(
  RunnerLease,
  Effect.gen(function* () {
    const store = yield* Database
    const { runsLoops } = yield* ServerSettings
    const lease = new Lease(store, "runner", 30_000, runsLoops)
    yield* Effect.tryPromise({ try: () => lease.hold(), catch: asError })
    yield* Effect.addFinalizer(() => Effect.promise(() => lease.release()))
    return lease
  }),
)

export const startupLive = runnerLeaseLive.pipe(
  Layer.provideMerge(settingsLive),
  Layer.provideMerge(databaseLive),
)

export async function startRuntime() {
  const runtime = ManagedRuntime.make(startupLive)
  const context = await runtime.context()
  const { started: settingsStart, runsLoops } = Context.get(context, ServerSettings)
  return {
    runtime,
    settingsStart,
    runsLoops,
    store: Context.get(context, Database),
    runner: Context.get(context, RunnerLease),
  }
}

/** Attach later resources to the same sequential scope and memoized services. */
export function buildLayer<ROut, E>(
  runtime: ManagedRuntime.ManagedRuntime<Database | ServerSettings | RunnerLease, Error>,
  layer: Layer.Layer<ROut, E, Database | ServerSettings | RunnerLease>,
): Promise<Context.Context<ROut>> {
  return runtime.runPromise(Layer.buildWithMemoMap(layer, runtime.memoMap, runtime.scope))
}

export class FrontDoor extends Context.Service<FrontDoor, Access>()("throne/FrontDoor") {}

export interface FrontDoorOptions {
  readonly bots: () => ReadonlyArray<string>
  readonly env?: Record<string, string | undefined>
}

export function frontDoorLive(options: FrontDoorOptions): Layer.Layer<FrontDoor, Error, Database> {
  return Layer.effect(
    FrontDoor,
    Effect.gen(function* () {
      const store = yield* Database
      const env = options.env ?? process.env
      const settings: CloudflareSettings = {
        get token() {
          return env.THRONE_CLOUDFLARE_API_TOKEN || undefined
        },
        get account() {
          return env.THRONE_CLOUDFLARE_ACCOUNT_ID || undefined
        },
        get hostname() {
          return publicHostname(env)
        },
        get envAdmins() {
          return (env.THRONE_ACCESS_EMAILS ?? "")
            .split(",")
            .map((one) => one.trim())
            .filter((one) => one !== "")
        },
      }
      return yield* Effect.tryPromise({
        try: () => Access.open(store, settings, options.bots),
        catch: asError,
      })
    }),
  )
}

export class ModelGateway extends Context.Service<ModelGateway, Gateway>()("throne/Gateway") {}

export interface GatewayOptions {
  readonly port: number
  readonly listeners: () => HttpListenersResource | undefined
  readonly env?: Record<string, string | undefined>
  readonly home?: string
  /** What stdio upstreams need from the rest of throne (gateway/stdio.ts). */
  readonly stdio?: StdioOptions
}

export function gatewayLive(options: GatewayOptions): Layer.Layer<ModelGateway, Error, Database> {
  return Layer.effect(
    ModelGateway,
    Effect.gen(function* () {
      const store = yield* Database
      const env = options.env ?? process.env
      const opened = yield* Effect.tryPromise({
        try: async () => {
          // A first start has no state folder yet.
          mkdirSync(stateDir(), { recursive: true, mode: 0o700 })
          const gateway = await Gateway.open(store, {
            ...(options.stdio ? { stdio: options.stdio } : {}),
            home: options.home ?? realpathSync(stateDir()),
            origins: () => {
              const hostname = publicHostname(env)
              const extra = env.THRONE_LISTEN_BOTS
              // The registry opens before the listeners. Once bound, port zero
              // must resolve to the actual callback and self-origin addresses.
              const bound = options.listeners()
              const ports = [
                bound?.local.port ?? options.port,
                accessListenerWant(env, true, true).at?.port,
                bound?.bots?.port ?? (extra ? loopback(extra).port : undefined),
              ]
              return [
                ...(hostname ? [`https://${hostname}`] : []),
                ...(env.THRONE_HOSTNAMES ?? "")
                  .split(",")
                  .map((h) => h.trim())
                  .filter(Boolean)
                  .map((h) => `https://${h}`),
                ...ports.flatMap((p) =>
                  p ? [`http://127.0.0.1:${p}`, `http://localhost:${p}`, `http://[::1]:${p}`] : [],
                ),
              ]
            },
          })
          await gateway.skills.warm()
          return gateway
        },
        catch: asError,
      })
      yield* Effect.acquireRelease(
        Effect.sync(() => opened.start()),
        (interval) =>
          Effect.sync(() => {
            clearInterval(interval)
            opened.stop()
          }),
      )
      return opened
    }),
  )
}

export interface AccessResource {
  readonly verify: (token: string | null) => Promise<AccessIdentity | undefined>
  readonly reconcile: () => AccessListenerStatus
  readonly reload: () => AccessListenerStatus
  readonly status: () => AccessListenerStatus
}

/** Cloudflare Access verification and the dynamic Access listener. */
export class ServerAccess extends Context.Service<ServerAccess, AccessResource>()(
  "throne/ServerAccess",
) {}

export interface AccessOptions {
  readonly env?: Record<string, string | undefined>
  readonly listen: (hostname: string, port: number) => Opened
}

export function accessLive(
  options: AccessOptions,
): Layer.Layer<ServerAccess, never, FrontDoor | ServerSettings> {
  return Layer.effect(
    ServerAccess,
    Effect.gen(function* () {
      const frontDoor = yield* FrontDoor
      const { runsLoops } = yield* ServerSettings
      const env = options.env ?? process.env
      let verifier: AccessVerifier | undefined = accessFromEnv(env, () => frontDoor.admins())
      const listener = new AccessListener(options.listen, (line) => console.log(line))
      yield* Effect.addFinalizer(() => Effect.sync(() => listener.close()))
      const reconcile = () =>
        listener.reconcile(accessListenerWant(env, verifier !== undefined, runsLoops))
      return {
        verify: (token) => (verifier ? verifier.verify(token) : Promise.resolve(undefined)),
        reconcile,
        reload: () => {
          verifier = accessFromEnv(env, () => frontDoor.admins())
          return reconcile()
        },
        status: () => listener.status(),
      }
    }),
  )
}

export interface BoundServer {
  readonly hostname: string | undefined
  readonly port: number | undefined
  stop(closeActiveConnections?: boolean): unknown
}

export interface HttpListenersResource {
  readonly local: BoundServer
  readonly bots: BoundServer | undefined
}

/** The local and bot HTTP listeners, stopped before the database closes. */
export class HttpListeners extends Context.Service<HttpListeners, HttpListenersResource>()(
  "throne/HttpListeners",
) {}

export interface HttpListenersOptions {
  readonly port: number
  readonly env?: Record<string, string | undefined>
  readonly listen: (role: Role, hostname: string, port: number) => BoundServer
}

export function httpListenersLive(options: HttpListenersOptions): Layer.Layer<HttpListeners> {
  return Layer.effect(
    HttpListeners,
    Effect.gen(function* () {
      const env = options.env ?? process.env
      const stop = (server: BoundServer) =>
        Effect.promise(async () => {
          await server.stop(true)
        })
      const local = yield* Effect.acquireRelease(
        Effect.sync(() => options.listen("local", "127.0.0.1", options.port)),
        stop,
      )
      let bots: BoundServer | undefined
      const botsAddress = env.THRONE_LISTEN_BOTS
      if (botsAddress) {
        const at = loopback(botsAddress)
        bots = yield* Effect.acquireRelease(
          Effect.sync(() => options.listen("bots", at.hostname, at.port)),
          stop,
        )
      }
      return { local, bots }
    }),
  )
}

export interface DurableOptions {
  readonly enabled: boolean
  readonly brief: (at: number, updates: boolean) => Promise<void>
  readonly share?: ShareStep
  readonly url: string
  readonly updates: ClaudeUpdates
  /** What a job's run does on this machine (jobs/runner.ts). */
  readonly runner: JobWorkService
  readonly onStarted?: (work: DurableWork) => void
  readonly log?: (line: string) => void
}

export interface DurableResource {
  readonly starting: Promise<DurableWork | undefined>
  readonly current: () => DurableWork | undefined
}

/** DBOS durable work; closed before the database its steps write to. */
export class Durable extends Context.Service<Durable, DurableResource>()("throne/Durable") {}

export function durableLive(options: DurableOptions): Layer.Layer<Durable> {
  const log = options.log ?? ((line: string) => console.log(line))
  return Layer.effect(
    Durable,
    Effect.gen(function* () {
      let work: DurableWork | undefined
      const starting: Promise<DurableWork | undefined> = options.enabled
        ? startDurable({
            brief: options.brief,
            ...(options.share ? { share: options.share } : {}),
            url: options.url,
            updates: options.updates,
            runner: options.runner,
            log,
          })
            .then((started) => {
              work = started
              options.onStarted?.(started)
              return started
            })
            .catch((error: unknown) => {
              log(`durable: not started, so nothing is durable: ${error}`)
              return undefined
            })
        : Promise.resolve(undefined)
      yield* Effect.addFinalizer(() =>
        drain(
          "DBOS",
          async () => {
            await (await starting)?.close()
          },
          8000,
        ),
      )
      return { starting, current: () => work }
    }),
  )
}

/**
 * Registers a finalizer for resources that main.ts still owns directly
 * (commands, browsers, docs, page-event delivery), in the shutdown position
 * acquired here: before DBOS closes, after the listeners stop.
 */
export function shutdownLive(stop: () => Promise<void>): Layer.Layer<never> {
  return Layer.effectDiscard(Effect.addFinalizer(() => Effect.promise(stop)))
}
