// Settings › Server (server-settings.ts) as actions. The Access settings decide
// who reaches lasso, so they have an action of their own, which main.ts serves
// only on the local listener and never offers as a tool behind Access: a
// person who reaches lasso through Access cannot widen who else does.
import { Schema } from "effect"
import { action, ActionError, type LassoAction } from "./actions.ts"
import { SettingError, serverSettings } from "./server-settings.ts"

const S = Schema

export interface ServerSettingDeps {
  readonly view: () => unknown
  /** Changes settings (name → value, "" unsets); answers the names changed. */
  readonly set: (change: Readonly<Record<string, string>>) => ReadonlyArray<string>
}

/** The action that changes the Access settings: local listener only (main.ts). */
export const accessSettingsPath = "server-settings/access"
export const accessSettingsTool = "set_access_settings"

/** Whether a request on this listener is refused for touching the Access settings. */
export const refusedOffLocal = (role: "local" | "access" | "bots", pathname: string): boolean =>
  role !== "local" && pathname.replace(/\/+$/, "") === `/api/${accessSettingsPath}`

/** The tools a listener offers: behind Access, never the one that changes the Access settings. */
export const toolsFor = <T extends { readonly name: string }>(
  role: "local" | "access" | "bots",
  tools: ReadonlyArray<T>,
): ReadonlyArray<T> =>
  role === "local" ? tools : tools.filter((tool) => tool.name !== accessSettingsTool)

const localOnly = new Set(serverSettings.filter((one) => one.localOnly).map((one) => one.name))

export function serverSettingActions(deps: ServerSettingDeps): ReadonlyArray<LassoAction> {
  const change = (settings: Readonly<Record<string, string>>, access: boolean) => {
    for (const name of Object.keys(settings)) {
      if (localOnly.has(name) !== access) {
        throw new ActionError(
          access
            ? `${name} is not an Access setting: set_server_settings changes it`
            : `${name} decides who reaches lasso: it changes only from this machine (set_access_settings, on the local listener)`,
          access ? 400 : 403,
        )
      }
    }
    try {
      return { changed: deps.set(settings), ...(deps.view() as object) }
    } catch (error) {
      if (error instanceof SettingError) throw new ActionError(error.message)
      throw error
    }
  }
  const input = S.Struct({ settings: S.Record(S.String, S.String) })
  return [
    action({
      name: "get_server_settings",
      description:
        "Lasso's own settings (Settings › Server), kept in lasso.db: each one's value (a secret's only as set or not), its section, and whether a change applies at once or when lasso restarts (live). Also the Access listener's state (accessListener: its address, whether it listens, and why not), and the process's own, read-only: the port and the listeners set in /etc/lasso.env.",
      method: "GET",
      path: "server-settings",
      run: () => deps.view(),
    }),
    action({
      name: "set_server_settings",
      description:
        'Change lasso\'s own settings other than Access: settings maps a name (LASSO_…, as get_server_settings lists them) to its value; "" unsets one. A switch is "1" or "0". Refused whole when one is unknown, wrong, or an Access setting.',
      method: "PUT",
      path: "server-settings",
      input,
      run: ({ settings }) => change(settings, false),
    }),
    action({
      name: accessSettingsTool,
      description:
        "Change the Access settings, which decide who reaches lasso (admins, team, audiences, the Access listener's port, service tokens, host names, the Cloudflare token and account): settings maps a name to its value; \"\" unsets one. Only on this machine's local listener; refused through Access.",
      method: "PUT",
      path: accessSettingsPath,
      input,
      run: ({ settings }) => change(settings, true),
    }),
  ]
}
