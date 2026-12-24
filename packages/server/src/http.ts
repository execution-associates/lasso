import { Context, Effect } from "effect"
import { FindMyWay, HttpRouter, HttpServerResponse } from "effect/http"
import type { AccessIdentity } from "./access.ts"
import {
  apiSegments,
  serveAction,
  serveMatchedAction,
  type ThroneAction,
  type Method,
} from "./actions.ts"
import { refusedOffLocal, refusedRoute } from "./api-server-settings.ts"

export type Role = "local" | "access" | "bots"

export interface Admitted {
  readonly request: Request
  readonly url: URL
  readonly caller: AccessIdentity | undefined
}

// Never reconstruct the caller from headers inside a route. The native listener
// admits the request once, before either a WebSocket upgrade or HTTP dispatch.
const Admission = Context.Service<Admitted>("throne/Admission")
export type Handler = (entry: Admitted) => Response | Promise<Response>

type Route = HttpRouter.Route<never, Admitted>
type Params = Readonly<Record<string, string | undefined>>

export function route(
  path: HttpRouter.PathInput,
  handle: (entry: Admitted, params: Params) => Response | Promise<Response>,
  method: "*" | Method = "*",
): Route {
  return HttpRouter.route(
    method,
    path,
    Effect.gen(function* () {
      const entry = yield* Admission
      const params = yield* HttpRouter.params
      const result = handle(entry, params)
      const response = result instanceof Response ? result : yield* Effect.promise(() => result)
      // Keep Bun.file, multipart headers and long-lived streams on the original
      // Response. Going through a byte stream here loses Bun's file fast path.
      return HttpServerResponse.raw(response, { status: response.status })
    }),
  )
}

const missing = () => Response.json({ error: "not found" }, { status: 404 })
const denied = (name: string) =>
  Response.json(
    {
      error: name.includes("network_secret")
        ? "the network secrets change only from this machine"
        : name.endsWith("_secret")
          ? "the secrets for agents change only from this machine"
          : "the Access settings change only from this machine",
    },
    { status: 403 },
  )

/** Register the shared action table once. A path using encoded literals or
 * extra slashes must use the same normalized match for admission and execution. */
export function actionRoutes(
  role: Exclude<Role, "bots">,
  actions: readonly ThroneAction[],
  withCaller: <A>(entry: Admitted, run: () => Promise<A>) => Promise<A>,
) {
  const alternate: Handler = async (entry) => {
    const { request, url } = entry
    const decoded = apiSegments(url.pathname)
    if (!decoded) return missing()
    const refused = refusedRoute(role, request.method, url.pathname, actions)
    if (refused) return denied(refused)
    return (await withCaller(entry, () => serveAction(request, url, decoded, actions))) ?? missing()
  }
  const routes = [route("/api/*", alternate)]
  for (const one of actions) {
    // Fleet also negotiates a live response on this exact path.
    if (one.path === "fleet") continue
    const forbidden = refusedOffLocal(role, one.name)
    routes.push(
      route(
        `/api/${one.path}`,
        (entry, params) => {
          const { request, url } = entry
          // An encoded literal or an empty segment may match a parameter.
          if (url.pathname.includes("%") || url.pathname.includes("//")) return alternate(entry)
          if (forbidden) return denied(one.name)
          return withCaller(entry, () => serveMatchedAction(request, url, one, params))
        },
        one.method,
      ),
    )
  }
  return { routes, alternate }
}

/** One immutable route table per role, independent of the Access port's lifetime. */
export function httpHandler(routes: ReadonlyArray<Route>) {
  const app = HttpRouter.toWebHandler(HttpRouter.addAll(routes), {
    disableLogger: true,
    // The guard and the special routes compare literal paths. Only the action
    // registry normalizes alternate spellings, for both policy and execution.
    routerConfig: { ...FindMyWay.strictConfig, maxParamLength: Number.MAX_SAFE_INTEGER },
  })
  return (entry: Admitted) => app.handler(entry.request, Context.make(Admission, entry))
}
