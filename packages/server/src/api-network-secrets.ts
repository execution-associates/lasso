// Network secrets (network-secrets.ts) as actions: Settings › Secrets'
// allow-list of hosts whose requests lasso's tap gives a credential. A rule
// decides which host receives a secret, so, like the Access settings, it
// changes only on the local listener (main.ts, api-server-settings.ts):
// never through Access. A secret is taken, kept in lasso's secrets and
// handed to the tap; no action ever returns it.
import { Schema } from "effect"
import { action, ActionError, type LassoAction } from "./actions.ts"
import {
  type NetworkRuleView,
  NetworkSecretError,
  removeRule,
  type RuleChange,
  saveRule,
} from "./network-secrets.ts"
import type { Db } from "@lasso/chat-server/pg"

const S = Schema
const optional = Schema.optionalKey

export interface NetworkSecretDeps {
  readonly db: Db
  /** The rules with whether each has a secret and why one could not be read; never a secret. */
  readonly view: () => Promise<ReadonlyArray<NetworkRuleView>>
  /** Whether the tap is up and the hosts it decrypts now. */
  readonly tap: () => Promise<{ readonly up: boolean; readonly hosts: ReadonlyArray<string> }>
  /** After a change: the tap is handed the rules again. */
  readonly changed: () => Promise<void>
}

export const setNetworkSecretTool = "set_network_secret"
export const removeNetworkSecretTool = "remove_network_secret"
export const networkSecretsPath = "network-secrets"

/** A refusal of the rules' own, as the action's; anything else as it came. */
const refused = (error: unknown): never => {
  if (error instanceof NetworkSecretError) {
    throw new ActionError(error.message, error.message.startsWith("no network secret") ? 404 : 400)
  }
  throw error
}

export function networkSecretActions(deps: NetworkSecretDeps): ReadonlyArray<LassoAction> {
  const answer = async () => ({ rules: await deps.view(), tap: await deps.tap() })
  return [
    action({
      name: "get_network_secrets",
      description:
        "The network secrets (Settings › Secrets): hosts whose requests lasso's tap gives a credential, so an agent or bot calls the API without holding its key. Each rule's id, host, header and template (`{secret}` where the secret goes), whether a secret is saved (secretSet) and, when lasso could not read it, why (problem); the secret itself is never returned. Also whether the tap is up and the hosts it decrypts now.",
      method: "GET",
      path: networkSecretsPath,
      run: answer,
    }),
    action({
      name: setNetworkSecretTool,
      description:
        "Add a network secret, or change one by its id; what is not given stays. host: one exact host name (api.example.com), whose HTTPS requests from agents and bots lasso starts on this machine go out with the header set. header: the header that carries the key (Authorization, x-api-key). template: its value, `{secret}` where the secret goes (default `{secret}`; `Bearer {secret}` for a bearer token). secret: the key, kept in lasso's secrets and never returned; an op://vault/item/field or env:NAME reference in its place is read by lasso when it hands the rules to the tap. Required for a new rule; \"\" keeps the saved one. Sessions started before a host was added must be restarted to trust it. Only on this machine's local listener; refused through Access.",
      method: "PUT",
      path: networkSecretsPath,
      input: S.Struct({
        id: optional(S.String),
        host: optional(S.String),
        header: optional(S.String),
        template: optional(S.String),
        secret: optional(S.String),
      }),
      run: async (change: RuleChange) => {
        try {
          await saveRule(deps.db, change)
        } catch (error) {
          refused(error)
        }
        await deps.changed()
        return answer()
      },
    }),
    action({
      name: removeNetworkSecretTool,
      description:
        "Remove a network secret by its id, its secret with it: the tap stops giving that header, and once no rule names the host its requests pass through unread. Only on this machine's local listener; refused through Access.",
      method: "DELETE",
      path: `${networkSecretsPath}/:id`,
      input: S.Struct({ id: S.String }),
      run: async ({ id }) => {
        try {
          await removeRule(deps.db, id)
        } catch (error) {
          refused(error)
        }
        await deps.changed()
        return answer()
      },
    }),
  ]
}
