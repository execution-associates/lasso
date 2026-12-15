// Browsers as actions: the Settings tab's Browsers section and the same tools
// over MCP. A browser's address is a credential, so a listing never carries
// one; browser_address hands the admin one, as an agent or bot gets theirs.
import { Schema } from "effect"
import { action, ActionError, type LassoAction } from "./actions.ts"
import {
  BrowserError,
  type BrowserManager,
  type BrowserSpec,
  type BrowserStore,
  type BrowserTokens,
} from "./browsers.ts"
import { cdpAddress } from "./cdp.ts"

export interface BrowserDeps {
  readonly store: BrowserStore
  readonly manager: BrowserManager
  readonly tokens: BrowserTokens
  /** lasso's own base on this machine, such as http://127.0.0.1:8390. */
  readonly localBase: () => string
  /** Where an agent launch's browser servers are written (0600), its tokens in them; none in tests. */
  readonly agentConfigDir?: string
  /** The chrome-devtools-mcp on PATH, else null (npx then). */
  readonly devtools?: () => string | null
}

const S = Schema
const optional = Schema.optionalKey

const fields = {
  name: optional(S.String),
  kind: optional(S.Literals(["launch", "remote"])),
  cdpUrl: optional(
    S.NullOr(
      S.String.annotate({
        description: "A remote browser's DevTools address, http(s)://host:port.",
      }),
    ),
  ),
  proxy: optional(
    S.NullOr(
      S.String.annotate({
        description:
          "socks5://host:port, socks4://, http:// or https://; no credentials (Chromium cannot sign in to a proxy).",
      }),
    ),
  ),
  proxyBypass: optional(S.NullOr(S.String)),
  headless: optional(S.Boolean),
  extraArgs: optional(S.Array(S.String)),
  idleStopMinutes: optional(S.Number),
  grants: optional(
    S.Array(S.String).annotate({
      description: 'Bot names that get it, and "agents" for agents started with it.',
    }),
  ),
  defaultForAgents: optional(S.Boolean),
}

const refusing = async <A>(run: () => A | Promise<A>): Promise<A> => {
  try {
    return await run()
  } catch (error) {
    if (error instanceof BrowserError) throw new ActionError(error.message, error.status)
    throw error
  }
}

/** Whether a remote browser answers at its DevTools address: /json/version within 1.5s. */
export const reachable = async (cdpUrl: string | null): Promise<boolean> => {
  if (!cdpUrl) return false
  try {
    const url = new URL("/json/version", cdpUrl.replace(/^ws/, "http"))
    const answer = await fetch(url, { signal: AbortSignal.timeout(1500) })
    return answer.ok
  } catch {
    return false
  }
}

const defined = <T extends Record<string, unknown>>(value: T): Partial<T> =>
  Object.fromEntries(Object.entries(value).filter(([, one]) => one !== undefined)) as Partial<T>

export function browserActions(deps: BrowserDeps): ReadonlyArray<LassoAction> {
  const { store, manager } = deps
  const view = (spec: BrowserSpec) => ({ ...spec, ...manager.state(spec.id) })
  const found = async (id: string): Promise<BrowserSpec> => {
    const spec = await store.get(id)
    if (!spec) throw new ActionError("no such browser", 404)
    return spec
  }

  return [
    action({
      name: "list_browsers",
      description:
        "The browsers lasso keeps for agents and bots: each launched by lasso (its own profile, optionally through a proxy) or a remote one reached by its DevTools address, with who may use it and whether it is running; a remote one says whether it answers at its address (reachable).",
      method: "GET",
      path: "browsers",
      run: async () => ({
        browsers: await Promise.all(
          (await store.list()).map(async (spec) =>
            spec.kind === "remote"
              ? { ...view(spec), reachable: await reachable(spec.cdpUrl) }
              : view(spec),
          ),
        ),
      }),
    }),
    action({
      name: "create_browser",
      description:
        'Add a browser. kind launch (default): lasso starts a Chromium with a profile of its own on first use, optionally through proxy. kind remote: one already running, at cdpUrl. grants names the bots that get it (as LASSO_BROWSER_URL and a chrome-devtools-mcp server, at their next start) and "agents" for agents started with it; defaultForAgents gives it to every new agent that names none.',
      method: "POST",
      path: "browsers",
      input: S.Struct({ ...fields, id: optional(S.String), name: S.String }),
      run: (input) =>
        refusing(async () =>
          view(
            await store.create({
              ...(input.id ? { id: input.id } : {}),
              name: input.name,
              kind: input.kind ?? "launch",
              cdpUrl: input.cdpUrl ?? null,
              proxy: input.proxy ?? null,
              proxyBypass: input.proxyBypass ?? null,
              headless: input.headless ?? true,
              extraArgs: input.extraArgs ?? [],
              idleStopMinutes: input.idleStopMinutes ?? 30,
              grants: input.grants ?? [],
              defaultForAgents: input.defaultForAgents ?? false,
            }),
          ),
        ),
    }),
    action({
      name: "update_browser",
      description:
        "Change a browser's settings; what is not given stays. A running launched browser takes a new proxy or flags at its next start (stop_browser). Bots take a new grant at their next start.",
      method: "PATCH",
      path: "browsers/:id",
      input: S.Struct({ ...fields, id: S.String }),
      run: ({ id, ...change }) =>
        refusing(async () => {
          await found(id)
          return view(await store.update(id, defined(change)))
        }),
    }),
    action({
      name: "delete_browser",
      description:
        "Remove a browser: stops it when lasso runs it, and every address handed out for it stops working. Its profile folder stays on disk.",
      method: "DELETE",
      path: "browsers/:id",
      input: S.Struct({ id: S.String }),
      run: ({ id }) =>
        refusing(async () => {
          await found(id)
          await manager.stop(id)
          await store.remove(id)
          return { ok: true }
        }),
    }),
    action({
      name: "start_browser",
      description: "Start a launched browser now rather than on its first client.",
      method: "POST",
      path: "browsers/:id/start",
      input: S.Struct({ id: S.String }),
      run: ({ id }) =>
        refusing(async () => {
          await manager.start(await found(id))
          return view(await found(id))
        }),
    }),
    action({
      name: "stop_browser",
      description:
        "Stop a launched browser; its profile (cookies, logins) stays, and the next client starts it again.",
      method: "POST",
      path: "browsers/:id/stop",
      input: S.Struct({ id: S.String }),
      run: ({ id }) =>
        refusing(async () => {
          await found(id)
          return { stopped: await manager.stop(id) }
        }),
    }),
    action({
      name: "browser_address",
      description:
        "The admin's address for a browser, for a CDP client on this machine (a script, chrome-devtools-mcp --browserUrl, Playwright's connectOverCDP). It is a credential: keep it out of logs and shared text.",
      method: "POST",
      path: "browsers/:id/address",
      input: S.Struct({ id: S.String }),
      run: async ({ id }) => {
        await found(id)
        return { url: cdpAddress(deps.localBase(), id, deps.tokens.token(id, "admin")) }
      },
    }),
  ]
}
