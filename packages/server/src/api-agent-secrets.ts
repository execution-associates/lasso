// Secrets for agents (agent-secrets.ts) as actions: which secrets lasso
// keeps, and adding, changing or removing one. No action returns a value:
// agents read values with `lasso secret` on this machine, through
// `/api/secrets/values` on the local listener (main.ts). Adding or changing
// one decides what every local caller can read, so, like the network secrets,
// it is the local listener's only (api-server-settings.ts): never through Access.
import { Schema } from "effect"
import { action, ActionError, type LassoAction } from "./actions.ts"
import { AgentSecretError, type AgentSecrets } from "./agent-secrets.ts"

const S = Schema
const optional = Schema.optionalKey

export const setSecretTool = "set_secret"
export const removeSecretTool = "remove_secret"
export const secretsPath = "secrets"
/** Where values are read: a route of its own, never an action. */
export const secretValuesPath = "secrets/values"

const refused = (error: unknown): never => {
  if (error instanceof AgentSecretError) throw new ActionError(error.message, error.status)
  throw error
}

export function agentSecretActions(secrets: AgentSecrets): ReadonlyArray<LassoAction> {
  const answer = async () => ({ secrets: await secrets.list() })
  return [
    action({
      name: "list_secrets",
      description:
        "The secrets lasso keeps for agents (Settings › Server › Secrets for agents): each one's name, note, whether it is typed or a reference (op://vault/item/field or env:NAME, shown as written), when lasso last read it, how often it served it and, when it could not be read, why (problem). Never a value. An agent on this machine reads one with `lasso secret get NAME`, runs a command with some as its environment with `lasso secret exec NAME… -- command`, and reads any op:// reference, cached, with `lasso secret read op://…`.",
      method: "GET",
      path: secretsPath,
      run: answer,
    }),
    action({
      name: setSecretTool,
      description:
        "Add a secret for agents, or change one by its name; what is not given stays. name: an environment variable's (STRIPE_API_KEY), which is also the variable `lasso secret exec` sets. value: the secret typed, kept in lasso's secrets and never returned, or a reference read when it is asked for (op://vault/item/field from 1Password, env:NAME from lasso's own environment); required for a new secret, \"\" keeps the saved one. note: what it is for. Only on this machine's local listener; refused through Access.",
      method: "PUT",
      path: secretsPath,
      input: S.Struct({
        name: S.String,
        value: optional(S.String),
        note: optional(S.String),
      }),
      run: async (change) => {
        try {
          await secrets.set(change)
        } catch (error) {
          refused(error)
        }
        return answer()
      },
    }),
    action({
      name: removeSecretTool,
      description:
        "Remove a secret for agents by its name, its value with it: `lasso secret` stops serving it at once. Only on this machine's local listener; refused through Access.",
      method: "DELETE",
      path: `${secretsPath}/:name`,
      input: S.Struct({ name: S.String }),
      run: async ({ name }) => {
        try {
          await secrets.remove(name)
        } catch (error) {
          refused(error)
        }
        return answer()
      },
    }),
  ]
}
