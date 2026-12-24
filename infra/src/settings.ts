// What this install is, from deploy.env (deploy.env.example lists it all):
// the machine throne runs on, where it is installed, and the lines of its
// /etc/throne.env. A value may be an op:// reference, which the deploy scripts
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

/** The account throne runs as on the host: its name, home and uid. */
export const account = {
  user: optional("THRONE_HOST_USER") ?? me.username,
  home: optional("THRONE_HOST_HOME") ?? me.homedir,
  uid: Number(optional("THRONE_HOST_UID") ?? me.uid),
}

/** The machine, over ssh: this one through its loopback unless THRONE_HOST names another. */
export const host: Host.Host = {
  host: optional("THRONE_HOST") ?? "127.0.0.1",
  user: account.user,
  ...(optional("THRONE_SSH_PORT") ? { port: Number(optional("THRONE_SSH_PORT")) } : {}),
  identityFile: optional("THRONE_SSH_KEY") ?? `${me.homedir}/.ssh/alchemy_localhost`,
}

/** Where throne is installed on the host: a unit's ExecStart takes it unquoted, so no spaces. */
export const installDir = optional("THRONE_INSTALL_DIR") ?? `${account.home}/.local/share/throne`
if (/\s/.test(installDir))
  throw new Error(`THRONE_INSTALL_DIR ${JSON.stringify(installDir)} has a space`)

/**
 * /etc/throne.env's lines, in the order THRONE_ENV_KEYS gives, each from
 * `THRONE_ENV_<NAME>`. The content is always Redacted (a secret among them is
 * one), so Alchemy's state keeps it only encrypted. `overrides` (the
 * database's url, the runtime token) take the place of their names' values.
 */
export const envLines = (overrides: Record<string, string> = {}) => {
  const keys = (optional("THRONE_ENV_KEYS") ?? "").split(/[\s,]+/).filter((one) => one !== "")
  // An empty list would write an /etc/throne.env without where throne listens or its database.
  if (keys.length === 0)
    throw new Error(
      "THRONE_ENV_KEYS is not set: it names /etc/throne.env's lines (deploy.env.example)",
    )
  for (const name of Object.keys(overrides)) if (!keys.includes(name)) keys.push(name)
  const text = keys
    .map((name) => {
      if (!/^[A-Z_][A-Z0-9_]*$/.test(name))
        throw new Error(`${name} is not an environment variable name`)
      const value = overrides[name] ?? process.env[`THRONE_ENV_${name}`]
      if (value === undefined)
        throw new Error(`THRONE_ENV_${name} is not set, and THRONE_ENV_KEYS names ${name}`)
      // systemd's EnvironmentFile would read these as something else: a line
      // continued, quotes taken away, spaces trimmed.
      if (/[\r\n\\]/.test(value) || /^\s|\s$/.test(value) || /^["']/.test(value))
        throw new Error(
          `THRONE_ENV_${name} has a newline, a backslash, edge spaces or a leading quote`,
        )
      return `${name}=${value}\n`
    })
    .join("")
  return { keys, content: Redacted.make(text) }
}
