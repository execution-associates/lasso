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
        "The secrets lasso keeps for agents (Settings › Server › Secrets for agents): each one's name, note, when it was changed, when lasso last served it and how often. Never a value. A secret set to be read from 1Password shows its op:// reference (onePassword) and, when 1Password could not give it, why (problem). An agent on this machine reads one with `lasso secret get NAME`, or runs a command with some in its environment with `lasso secret exec NAME… -- command`.",
      method: "GET",
      path: secretsPath,
      run: answer,
    }),
    action({
      name: setSecretTool,
      description:
        'Add a secret for agents, or change one by its name; what is not given stays. name: an environment variable\'s (STRIPE_API_KEY), which is also the variable `lasso secret exec` sets. value: the secret itself, kept in lasso and never returned; a new secret needs one, "" keeps the saved one. onePassword: optional, instead of a value, an op://vault/item/field reference lasso reads from 1Password (cached an hour); "" stops that, and a value given does too. note: what it is for. Only on this machine\'s local listener; refused through Access.',
      method: "PUT",
      path: secretsPath,
      input: S.Struct({
        name: S.String,
        value: optional(S.String),
        onePassword: optional(S.String),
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
