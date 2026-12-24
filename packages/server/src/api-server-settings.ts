// Throne's own settings (server-settings.ts) as actions. The Access settings decide
// who reaches throne, so they have an action of their own, which main.ts serves
// only on the local listener and never offers as a tool behind Access: a
// person who reaches throne through Access cannot widen who else does.
import { Schema } from "effect"
import { action, ActionError, apiSegments, type ThroneAction, matchAction } from "./actions.ts"
import { AccessError } from "./cloudflare.ts"
import {
  importSecretsTool,
  linkVaultTool,
  removeSecretTool,
  setSecretTool,
  unlinkVaultTool,
} from "./api-agent-secrets.ts"
import { exportPlanDocsTool } from "./plan-export.ts"
import { SettingError, serverSettings } from "./server-settings.ts"

const S = Schema

export interface ServerSettingDeps {
  readonly view: () => Promise<unknown>
  /** Changes settings (name → value, "" unsets); answers the names changed. */
  readonly set: (change: Readonly<Record<string, string>>) => Promise<ReadonlyArray<string>>
  /**
   * Finds or makes throne's own Access application through the Cloudflare API,
   * then sets the team, its audience and (when none is set) the listener's port.
   */
  readonly connect: () => Promise<unknown>
}

/** The action that changes the Access settings: local listener only (main.ts). */
export const accessSettingsPath = "server-settings/access"
export const accessSettingsTool = "set_access_settings"
export const connectAccessPath = `${accessSettingsPath}/connect`
export const connectAccessTool = "connect_access"
// Changing a secret too: it decides what every session can use, and which host receives it.
const localOnlyTools = new Set([
  accessSettingsTool,
  connectAccessTool,
  "set_mcp_event_policy",
  setSecretTool,
  removeSecretTool,
  importSecretsTool,
  linkVaultTool,
  unlinkVaultTool,
  exportPlanDocsTool,
])

/** Whether this listener may not run the action: off the local listener, the local-only ones. */
export const refusedOffLocal = (role: "local" | "access" | "bots", action: string): boolean =>
  role !== "local" && localOnlyTools.has(action)

/**
 * The local-only action an `/api` request would reach on a listener that may
 * not run it, or undefined. It is decided on the action the router matches,
 * from the same decoded segments (`apiSegments`), so no spelling of its path
 * (`//`, `%2D`, a trailing slash) gets past it.
 */
export function refusedRoute(
  role: "local" | "access" | "bots",
  method: string,
  pathname: string,
  actions: ReadonlyArray<ThroneAction>,
): string | undefined {
  if (role === "local") return undefined
  const segments = apiSegments(pathname)
  if (!segments) return undefined
  const found = matchAction(actions, method, segments)
  return found && refusedOffLocal(role, found.action.name) ? found.action.name : undefined
}

/** The tools a listener offers: behind Access, never those that change the Access settings or the secrets. */
export const toolsFor = <T extends { readonly name: string }>(
  role: "local" | "access" | "bots",
  tools: ReadonlyArray<T>,
): ReadonlyArray<T> =>
  role === "local" ? tools : tools.filter((tool) => !localOnlyTools.has(tool.name))

const localOnly = new Set(serverSettings.filter((one) => one.localOnly).map((one) => one.name))

export function serverSettingActions(deps: ServerSettingDeps): ReadonlyArray<ThroneAction> {
  const change = async (settings: Readonly<Record<string, string>>, access: boolean) => {
    for (const name of Object.keys(settings)) {
      if (localOnly.has(name) !== access) {
        throw new ActionError(
          access
            ? `${name} is not an Access setting: set_server_settings changes it`
            : `${name} decides who reaches throne: it changes only from this machine (set_access_settings, on the local listener)`,
          access ? 400 : 403,
        )
      }
    }
    try {
      const changed = await deps.set(settings)
      return { changed, ...((await deps.view()) as object) }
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
        "Throne's own settings (Settings), kept in throne's database: each one's value (a secret's only as set or not), its section, and whether a change applies at once or when throne restarts (live). Also the Access listener's state (accessListener: its address, whether it listens, and why not), and the process's own, read-only: the port and the listeners set in /etc/throne.env.",
      method: "GET",
      path: "server-settings",
      run: () => deps.view(),
    }),
    action({
      name: "set_server_settings",
      description:
        'Change throne\'s own settings other than Access: settings maps a name (THRONE_…, as get_server_settings lists them) to its value; "" unsets one. A switch is "1" or "0". Refused whole when one is unknown, wrong, or an Access setting.',
      method: "PUT",
      path: "server-settings",
      input,
      run: ({ settings }) => change(settings, false),
    }),
    action({
      name: accessSettingsTool,
      description:
        "Change the Access settings, which decide who reaches throne (admins, team, audiences, the Access listener's port, service tokens, host names, the Cloudflare token and account): settings maps a name to its value; \"\" unsets one. Only on this machine's local listener; refused through Access.",
      method: "PUT",
      path: accessSettingsPath,
      input,
      run: ({ settings }) => change(settings, true),
    }),
    action({
      name: connectAccessTool,
      description:
        "Set up throne's own Cloudflare Access application with throne's Cloudflare API token: finds the self-hosted application at the public host name, or makes one whose one policy admits the admins (and keeps it in step with them), then sets the Access team, adds its audience, and sets the Access listener's port to 8096 when none is set. Needs the admins, the public host name, the token and the account. Only on this machine's local listener; refused through Access.",
      method: "POST",
      path: connectAccessPath,
      run: async () => {
        try {
          return await deps.connect()
        } catch (error) {
          if (error instanceof AccessError) throw new ActionError(error.message, error.status)
          if (error instanceof SettingError) throw new ActionError(error.message)
          throw error
        }
      },
    }),
  ]
}
