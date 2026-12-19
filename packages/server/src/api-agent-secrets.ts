// Secrets (agent-secrets.ts) as actions: which secrets lasso keeps, adding,
// changing or removing one, and reading one. Everything that reaches lasso's
// actions is trusted (its own agents and bots, the person, claude.ai), so a
// value is not kept from who asks but from where it would end up: read_secret
// answers ⟨secret NAME⟩ unless asked to reveal it, and lasso's tap masks every
// value in what a session on this machine sends its model unless that session
// unmasked it. Adding, changing or removing one decides what every session can
// use, so, like the other settings that change secrets, it is the local
// listener's only (api-server-settings.ts): never through Access.
import { Schema } from "effect"
import { action, ActionError, type LassoAction } from "./actions.ts"
import { AgentSecretError, type AgentSecrets } from "./agent-secrets.ts"
import { maskOf } from "./tap.ts"

const S = Schema
const optional = Schema.optionalKey

export const setSecretTool = "set_secret"
export const removeSecretTool = "remove_secret"
export const secretsPath = "secrets"
/** Where `lasso secret` reads values: a route of its own on the local listener, never an action. */
export const secretValuesPath = "secrets/values"

const refused = (error: unknown): never => {
  if (error instanceof AgentSecretError) throw new ActionError(error.message, error.status)
  throw error
}

export interface SecretActionDeps {
  readonly secrets: AgentSecrets
  /** The Claude Code session a terminal on this machine runs, for the tap to unmask in. */
  readonly sessionOf?: (terminal: string) => Promise<string | undefined>
  /** The tap stops masking a secret in one session (network-secrets.ts). */
  readonly unmask?: (session: string, name: string) => Promise<void>
  /** Who called, for the read log: an Access email or the owner. */
  readonly caller?: () => string
  /** The jobs whose settings name each secret. */
  readonly usedBy?: () => Promise<ReadonlyMap<string, ReadonlyArray<string>>>
  /** After a change: the tap is handed the secrets again. */
  readonly changed?: () => Promise<void>
}

const Terminal = S.String.annotate({
  description:
    "Your own terminal ($HC_TERMINAL_ID), so lasso's tap stops masking the secret in your session.",
})

export function agentSecretActions(
  deps: SecretActionDeps | AgentSecrets,
): ReadonlyArray<LassoAction> {
  const { secrets, sessionOf, unmask, caller, usedBy, changed } =
    "secrets" in deps ? deps : ({ secrets: deps } as SecretActionDeps)
  const answer = async () => {
    const jobs = (await usedBy?.()) ?? new Map<string, ReadonlyArray<string>>()
    return {
      secrets: (await secrets.list()).map((one) => ({
        ...one,
        usedBy: jobs.get(one.name) ?? [],
      })),
    }
  }
  const unmasked = async (terminal: string | undefined, name: string) => {
    if (!terminal || !sessionOf || !unmask) return false
    const session = await sessionOf(terminal)
    if (!session) return false
    await unmask(session, name)
    return true
  }
  return [
    action({
      name: "list_secrets",
      description:
        "The secrets lasso keeps (Settings › Secrets): each one's name, note, where its value comes from (onePassword: a 1Password reference, shown as written; else kept in lasso), the host the tap sends it to as a header (send), the jobs that read it (usedBy), when lasso last served it, to whom (readBy) and how often. Never a value. To use one: `lasso secret exec NAME -- command` runs a command with it in its environment (its value reaches the command, not your model); a secret with send reaches its host on its own; read_secret reads one. Every value is masked as ⟨secret NAME⟩ in what you send your model.",
      method: "GET",
      path: secretsPath,
      run: answer,
    }),
    action({
      name: "read_secret",
      description:
        "One secret's value. Masked by default: answers ⟨secret NAME⟩, which says it is set without putting the value in your transcript. reveal: true answers the value itself, logged as read by you; on this machine give terminal too, so lasso's tap stops masking it in your session (else the tap masks the answer again before your model reads it). Prefer `lasso secret exec NAME -- command`, which hands the value to a command and never to a model.",
      method: "POST",
      path: "secrets/read",
      input: S.Struct({
        name: S.String,
        reveal: optional(S.Boolean),
        terminal: optional(Terminal),
      }),
      run: async ({ name, reveal, terminal }) => {
        if (reveal !== true) {
          const known = (await secrets.entries()).some((one) => one.name === name)
          if (!known) throw new ActionError(`no secret ${name}`, 404)
          return { name, value: maskOf(name), masked: true }
        }
        const by = terminal ?? caller?.() ?? "an MCP caller"
        const got = await secrets.values([name], false, by)
        const value = got.values[name]
        if (value === undefined)
          throw new ActionError(got.missing[name] ?? `no secret ${name}`, 404)
        return { name, value, masked: false, unmaskedHere: await unmasked(terminal, name) }
      },
    }),
    action({
      name: "unmask_secret",
      description:
        "Stop lasso's tap masking one secret in your own session from now on (until lasso restarts): its value then reaches your model wherever it shows up (a command's output, a file). Logged as read by you. terminal: your $HC_TERMINAL_ID. Only for a session lasso started on this machine; anywhere else nothing masks it but read_secret.",
      method: "POST",
      path: "secrets/unmask",
      input: S.Struct({ name: S.String, terminal: Terminal }),
      run: async ({ name, terminal }) => {
        const known = (await secrets.entries()).some((one) => one.name === name)
        if (!known) throw new ActionError(`no secret ${name}`, 404)
        if (!(await unmasked(terminal, name))) {
          throw new ActionError(
            `${terminal} is no Claude Code session lasso started on this machine; nothing masks it there`,
            409,
          )
        }
        // The read log says who now sees it, as for a value served.
        await secrets.values([name], false, `${terminal} (unmasked)`)
        return { name, unmasked: true }
      },
    }),
    action({
      name: setSecretTool,
      description:
        "Add a secret, or change one by its name; what is not given stays. name: an environment variable's (STRIPE_API_KEY), which is also the variable `lasso secret exec` sets. value: the secret itself, kept in lasso (sealed) and never returned, or an op://vault/item/field reference lasso reads from 1Password (cached an hour); a new secret needs one, \"\" keeps the saved one. note: what it is for. send: {host, header, template?} has lasso's tap set that header on every HTTPS request a session lasso started on this machine makes to that one host (template `Bearer {secret}`, default `{secret}`), so the session calls the API without the key; null stops it. A session started before a host was added must be restarted to trust it. Only on this machine's local listener; refused through Access.",
      method: "PUT",
      path: secretsPath,
      input: S.Struct({
        name: S.String,
        value: optional(S.String),
        note: optional(S.String),
        send: optional(
          S.NullOr(S.Struct({ host: S.String, header: S.String, template: optional(S.String) })),
        ),
      }),
      run: async (change) => {
        try {
          await secrets.set(change)
        } catch (error) {
          refused(error)
        }
        await changed?.()
        return answer()
      },
    }),
    action({
      name: removeSecretTool,
      description:
        "Remove a secret by its name, its value with it: lasso stops serving it, the tap stops sending and masking it. Only on this machine's local listener; refused through Access.",
      method: "DELETE",
      path: `${secretsPath}/:name`,
      input: S.Struct({ name: S.String }),
      run: async ({ name }) => {
        try {
          await secrets.remove(name)
        } catch (error) {
          refused(error)
        }
        await changed?.()
        return answer()
      },
    }),
  ]
}
