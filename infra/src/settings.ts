// What this install is, from deploy.env (deploy.env.example lists it all):
// the machine lasso runs on, where it is installed, and the lines of its
// /etc/lasso.env. A value may be an op:// reference, which the deploy scripts
// resolve (`op run`) before Alchemy starts.
import { userInfo } from "node:os"
import type * as Host from "@execution-associates/alchemy-host"
import * as Redacted from "effect/Redacted"

export const optional = (name: string): string | undefined => process.env[name]?.trim() || undefined
export const required = (name: string): string => {
  const value = optional(name)
  if (!value)
    throw new Error(`${name} is not set: copy deploy.env.example to deploy.env and fill it in`)
  return value
}

const me = userInfo()

/** The account lasso runs as on the host: its name, home and uid. */
export const account = {
  user: optional("LASSO_HOST_USER") ?? me.username,
  home: optional("LASSO_HOST_HOME") ?? me.homedir,
  uid: Number(optional("LASSO_HOST_UID") ?? me.uid),
}

/** The machine, over ssh: this one through its loopback unless LASSO_HOST names another. */
export const host: Host.Host = {
  host: optional("LASSO_HOST") ?? "127.0.0.1",
  user: account.user,
  ...(optional("LASSO_SSH_PORT") ? { port: Number(optional("LASSO_SSH_PORT")) } : {}),
  identityFile: optional("LASSO_SSH_KEY") ?? `${me.homedir}/.ssh/alchemy_localhost`,
}

/** Where lasso is installed on the host. */
export const installDir = optional("LASSO_INSTALL_DIR") ?? `${account.home}/.local/share/lasso`

/**
 * /etc/lasso.env's lines, in the order LASSO_ENV_KEYS gives, each from
 * `LASSO_ENV_<NAME>`. A name in LASSO_ENV_SECRETS is kept Redacted, so the
 * file's content is never in state or a log. `overrides` (the database's url)
 * take the place of their names' values.
 */
export const envLines = (overrides: Record<string, string> = {}) => {
  const keys = (optional("LASSO_ENV_KEYS") ?? "").split(/[\s,]+/).filter((one) => one !== "")
  const secrets = new Set(
    (optional("LASSO_ENV_SECRETS") ?? "").split(/[\s,]+/).filter((one) => one !== ""),
  )
  for (const name of Object.keys(overrides)) if (!keys.includes(name)) keys.push(name)
  const text = keys
    .map((name) => {
      const value = overrides[name] ?? process.env[`LASSO_ENV_${name}`]
      if (value === undefined)
        throw new Error(`LASSO_ENV_${name} is not set, and LASSO_ENV_KEYS names ${name}`)
      if (/[\r\n]/.test(value)) throw new Error(`LASSO_ENV_${name} spans lines`)
      return `${name}=${value}\n`
    })
    .join("")
  return { keys, content: keys.some((name) => secrets.has(name)) ? Redacted.make(text) : text }
}
