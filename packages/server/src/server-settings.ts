// Lasso's own settings, kept in the database: the source of truth for every
// setting that is a choice about this lasso. Settings › Server changes them;
// a secret among them is kept in the `secrets` table (secrets.ts) and never
// served. What tells one running process where to listen and which state to
// open (the port, the bots' listener, LASSO_STATE_DIR, the dev and test knobs)
// is not here: it stays in that process's environment, since a dev server
// sharing this database must not take production's ports. The Access
// listener's port is the one listener kept here, so reaching lasso from
// anywhere is set up in Settings alone; a dev server never opens it from here
// (access-listener.ts).
//
// On start each setting comes into the database from the environment
// (/etc/lasso.env, or a release that writes there) when its value there is
// new: one it has not brought in before. A change made in Settings then
// stays, until the environment's line itself changes. The database's values
// are put back into the process's environment, so code reading
// `process.env.LASSO_…` reads the database; a change in Settings does the
// same, live.
import { createHash } from "node:crypto"
import type { Db } from "@lasso/chat-server/pg"
import { readSecret, writeSecret } from "./secrets.ts"

export type SettingSection = "access" | "notifications" | "browsers" | "machines" | "agents"

export interface ServerSetting {
  readonly name: string
  readonly section: SettingSection
  readonly label: string
  readonly hint: string
  /** `secret`: kept in the secrets table, never served; `switch`: "1" or "0", on when unset. */
  readonly kind: "text" | "secret" | "switch"
  /** Changed only from this machine (the local listener): it decides who reaches lasso. */
  readonly localOnly: boolean
  /** Read where it is used: a change applies at once; else when lasso restarts. */
  readonly live: boolean
  /** Why a value is refused, or null when it is fine ("" always is: unset). */
  readonly check?: (value: string) => string | null
}

const list = (value: string) =>
  value
    .split(",")
    .map((one) => one.trim())
    .filter((one) => one !== "")
const each =
  (test: RegExp, what: string) =>
  (value: string): string | null =>
    list(value).every((one) => test.test(one)) ? null : `each is ${what}`
const hostName = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i
const email = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/

const checkBriefTime = (value: string) =>
  /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? null : "a time in HH:MM (24-hour clock)"
export const serverSettings: ReadonlyArray<ServerSetting> = [
  {
    name: "LASSO_ACCESS_EMAILS",
    section: "access",
    label: "Admins",
    hint: "Who reaches everything through Cloudflare Access, comma-separated emails.",
    kind: "text",
    localOnly: true,
    live: true,
    check: each(email, "an email address"),
  },
  {
    name: "LASSO_ACCESS_TEAM",
    section: "access",
    label: "Access team",
    hint: "The Cloudflare Access team name (<team>.cloudflareaccess.com).",
    kind: "text",
    localOnly: true,
    live: true,
    check: (value) => (/^[a-z0-9-]+$/i.test(value.trim()) ? null : "a team name"),
  },
  {
    name: "LASSO_ACCESS_AUD",
    section: "access",
    label: "Application audiences",
    hint: "The Access applications' audience tags, comma-separated.",
    kind: "text",
    localOnly: true,
    live: true,
    check: each(/^[a-f0-9]{16,128}$/i, "an audience tag"),
  },
  {
    name: "LASSO_ACCESS_PORT",
    section: "access",
    label: "Access listener port",
    hint: "The loopback port your Cloudflare Tunnel points at, e.g. 8096; empty: none. It opens once the team and an audience are set.",
    kind: "text",
    localOnly: true,
    live: true,
    check: (value) => {
      const port = Number(value.trim())
      return /^\d+$/.test(value.trim()) && port >= 1024 && port <= 65535
        ? null
        : "a port from 1024 to 65535"
    },
  },
  {
    name: "LASSO_ACCESS_SERVICE_TOKENS",
    section: "access",
    label: "Service tokens",
    hint: "Access service tokens' client ids lasso admits, comma-separated.",
    kind: "secret",
    localOnly: true,
    live: true,
  },
  {
    name: "LASSO_HOSTNAMES",
    section: "access",
    label: "Host names",
    hint: "Names besides this machine's the local listener answers to, comma-separated.",
    kind: "text",
    localOnly: true,
    live: true,
    check: each(hostName, "a host name"),
  },
  {
    name: "LASSO_PUBLIC_HOSTNAME",
    section: "access",
    label: "Public host name",
    hint: "The name lasso is reached at from outside; else the first host name.",
    kind: "text",
    localOnly: true,
    live: true,
    check: each(hostName, "a host name"),
  },
  {
    name: "LASSO_CLOUDFLARE_API_TOKEN",
    section: "access",
    label: "Cloudflare API token",
    hint: "An account token limited to Access apps and policies, for bots' own Access apps.",
    kind: "secret",
    localOnly: true,
    live: true,
  },
  {
    name: "LASSO_CLOUDFLARE_ACCOUNT_ID",
    section: "access",
    label: "Cloudflare account",
    hint: "The account those apps are in.",
    kind: "text",
    localOnly: true,
    live: true,
    check: (value) => (/^[a-f0-9]{32}$/i.test(value.trim()) ? null : "a 32-character account id"),
  },
  {
    name: "LASSO_VAPID_SUBJECT",
    section: "notifications",
    label: "Push contact",
    hint: "A mailto: or https: address push services may reach about lasso's notifications.",
    kind: "text",
    localOnly: false,
    live: false,
    check: (value) =>
      /^(mailto:\S+@\S+|https:\/\/\S+)$/.test(value.trim()) ? null : "a mailto: or https: address",
  },
  {
    name: "LASSO_ASK_PUSH",
    section: "notifications",
    label: "Type answers into terminals",
    hint: "Off: an answer to an agent's ask is never typed into its terminal; agents pull it.",
    kind: "switch",
    localOnly: false,
    live: false,
  },
  {
    name: "LASSO_ASK_EVENT_LOG",
    section: "notifications",
    label: "Ask event log",
    hint: "Writes every change of an agent's or bot's ask as a line in ask-events/<date>.jsonl in lasso's state folder, for local readers.",
    kind: "switch",
    localOnly: false,
    live: true,
  },
  {
    name: "LASSO_PAGE_PUSH",
    section: "notifications",
    label: "Type page events into terminals",
    hint: "When off, agents read page events with page_events.",
    kind: "switch",
    localOnly: false,
    live: false,
  },
  {
    name: "LASSO_PAGE_QUIET_SECONDS",
    section: "notifications",
    label: "Page event quiet time (seconds)",
    hint: "Wait this long after you type before sending page events. Defaults to 20 seconds.",
    kind: "text",
    localOnly: false,
    live: false,
    check: (value) => (validQuiet(value) ? null : "a whole number of seconds from 0 to 86400"),
  },
  {
    name: "LASSO_APNS_KEY_P8",
    section: "notifications",
    label: "APNs key",
    hint: "The .p8 key that sends to lasso's iPhone app, or a reference to it (op://…).",
    kind: "secret",
    localOnly: false,
    live: true,
  },
  {
    name: "LASSO_APNS_KEY_ID",
    section: "notifications",
    label: "APNs key id",
    hint: "That key's 10-character id.",
    kind: "text",
    localOnly: false,
    live: true,
    check: (value) => (/^[A-Z0-9]{10}$/.test(value.trim()) ? null : "a 10-character key id"),
  },
  {
    name: "LASSO_APNS_TEAM_ID",
    section: "notifications",
    label: "APNs team",
    hint: "The Apple developer team the key belongs to.",
    kind: "text",
    localOnly: false,
    live: true,
    check: (value) => (/^[A-Z0-9]{10}$/.test(value.trim()) ? null : "a 10-character team id"),
  },
  {
    name: "LASSO_APNS_TOPIC",
    section: "notifications",
    label: "iPhone app bundle id",
    hint: "The iPhone app's bundle id; else lasso's own app.",
    kind: "text",
    localOnly: false,
    live: true,
    check: (value) => (/^[A-Za-z0-9.-]+$/.test(value.trim()) ? null : "a bundle id"),
  },
  {
    name: "LASSO_CHROME",
    section: "browsers",
    label: "Chromium",
    hint: "The Chromium lasso launches for its browsers; else the first on PATH.",
    kind: "text",
    localOnly: false,
    live: false,
  },
  {
    name: "LASSO_BROWSER_CPU",
    section: "browsers",
    label: "CPU per browser",
    hint: "Each launched browser's CPU quota, e.g. 200%.",
    kind: "text",
    localOnly: false,
    live: false,
    check: (value) => (/^\d+%$/.test(value.trim()) ? null : "a percentage, e.g. 200%"),
  },
  {
    name: "LASSO_BROWSER_MEM",
    section: "browsers",
    label: "Memory per browser",
    hint: "Each launched browser's memory ceiling, e.g. 2G.",
    kind: "text",
    localOnly: false,
    live: false,
    check: (value) => (/^\d+[KMGT]?$/i.test(value.trim()) ? null : "a size, e.g. 2G"),
  },
  {
    name: "LASSO_LAUNCH_SHELL",
    section: "machines",
    label: "Start in a login shell",
    hint: "Off: programs start with herdr-core's own environment instead of a login shell's.",
    kind: "switch",
    localOnly: false,
    live: true,
  },
  {
    name: "LASSO_MOD_DIR",
    section: "machines",
    label: "Mod folder",
    hint: "Where the lasso mod for Claude Code is installed from; else the release's own.",
    kind: "text",
    localOnly: false,
    live: true,
  },
  {
    name: "LASSO_NAMING_CLAUDE_MODEL",
    section: "agents",
    label: "Naming model",
    hint: "The Claude Code model that names agents when no naming endpoint is set; else haiku.",
    kind: "text",
    localOnly: false,
    live: true,
  },
  {
    name: "LASSO_PLAN_TIME_ZONE",
    section: "agents",
    kind: "text",
    label: "Plan time zone",
    hint: "The time zone Plan's days, due dates, rhythms and briefs follow, e.g. America/Los_Angeles. Empty: the server's.",
    check: (timeZone) => {
      try {
        Intl.DateTimeFormat("en", { timeZone })
        if (!/^[+-]/.test(timeZone)) return null
      } catch {
        // Intl rejects unknown zone names.
      }
      return "use an IANA time zone such as America/Los_Angeles"
    },
    localOnly: false,
    live: true,
  },
  {
    name: "LASSO_PLAN_BRIEFS",
    section: "agents",
    kind: "switch",
    label: "Plan briefs",
    hint: "Send leads a chat message when their brief has work to review.",
    localOnly: false,
    live: true,
  },
  {
    name: "LASSO_PLAN_BRIEF_TIME",
    section: "agents",
    kind: "text",
    label: "Weekday brief",
    hint: "Plan time, HH:MM. Defaults to 08:00.",
    check: checkBriefTime,
    localOnly: false,
    live: true,
  },
  {
    name: "LASSO_PLAN_UPDATE_TIME",
    section: "agents",
    kind: "text",
    label: "Friday project updates",
    hint: "Plan time, HH:MM. Defaults to 15:00.",
    check: checkBriefTime,
    localOnly: false,
    live: true,
  },
  {
    name: "LASSO_ADMIN_PERSON",
    section: "agents",
    label: "Administrator in chat",
    hint: "Which person in chat lasso's administrator is, when several own bots.",
    kind: "text",
    localOnly: false,
    live: false,
  },
]

/** Set in the process's environment, never in the database: shown in Settings, not changed there. */
export const processSettings: ReadonlyArray<string> = [
  "LASSO_PORT",
  "LASSO_LISTEN_ACCESS",
  "LASSO_LISTEN_BOTS",
]

/** Read by nothing: removed from the environment when found, and named in the start's log. */
export const retiredSettings: ReadonlyArray<string> = ["GATE_ADMIN_TOKEN"]

const kvKey = "server_settings"
const importedKey = "server_settings_imported"
type Env = Record<string, string | undefined>

const settingOf = (name: string) => serverSettings.find((one) => one.name === name)

const readJson = async (db: Db, key: string): Promise<Record<string, string>> => {
  const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", key)
  try {
    const parsed = row ? (JSON.parse(row.value) as unknown) : {}
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, string>) : {}
  } catch {
    return {}
  }
}
const writeJson = (db: Db, key: string, value: Record<string, string>) =>
  db.run(
    "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    key,
    JSON.stringify(value),
  )

export async function planScheduleSettings(db: Db) {
  const values = await readJson(db, kvKey)
  return {
    timeZone: values.LASSO_PLAN_TIME_ZONE || Intl.DateTimeFormat().resolvedOptions().timeZone,
    enabled: values.LASSO_PLAN_BRIEFS !== "0",
    weekday: values.LASSO_PLAN_BRIEF_TIME || "08:00",
    friday: values.LASSO_PLAN_UPDATE_TIME || "15:00",
  }
}

/** A setting's value as kept: "" when unset. */
export async function settingValue(db: Db, name: string): Promise<string> {
  const setting = settingOf(name)
  if (!setting) return ""
  return setting.kind === "secret"
    ? ((await readSecret(db, name)) ?? "")
    : ((await readJson(db, kvKey))[name] ?? "")
}

/** Read-modify-write of the settings row: called inside a transaction. */
const store = async (db: Db, setting: ServerSetting, value: string): Promise<void> => {
  if (setting.kind === "secret") return writeSecret(db, setting.name, value)
  const all = await readJson(db, kvKey)
  if (value === "") delete all[setting.name]
  else all[setting.name] = value
  await writeJson(db, kvKey, all)
}

/** What a value in the environment was when it was last brought in: a digest, never the value. */
const digest = (value: string) => createHash("sha256").update(value).digest("hex")

/** The digest a setting was last brought in at; a secret's lives with the secrets, like the secret. */
const importedDigest = async (db: Db, seen: Record<string, string>, setting: ServerSetting) =>
  setting.kind === "secret" ? await readSecret(db, `${setting.name}#imported`) : seen[setting.name]
const rememberDigest = async (
  db: Db,
  seen: Record<string, string>,
  setting: ServerSetting,
  value: string,
): Promise<void> => {
  if (setting.kind === "secret") await writeSecret(db, `${setting.name}#imported`, digest(value))
  else seen[setting.name] = digest(value)
}

/** Puts a setting's kept value into the process's environment, or takes it out. */
const overlay = (env: Env, name: string, value: string) => {
  if (value === "") delete env[name]
  else env[name] = value
}

export interface Started {
  /** Settings brought in from the environment this start. */
  readonly imported: ReadonlyArray<string>
  /** Lines the environment holds that lasso no longer reads from it. */
  readonly unused: ReadonlyArray<string>
}

/**
 * On start: brings each setting the environment holds anew into the database,
 * then makes the environment the database's. Call it before anything reads one.
 */
export async function startSettings(
  db: Db,
  env: Env,
  /** False for a lasso beside production (a dev server, LASSO_RUNNER=0): it reads, never brings in. */
  bringIn = true,
): Promise<Started> {
  const imported: Array<string> = []
  const unused: Array<string> = []
  const values = await db.tx(async () => {
    // Afresh on each run of it (pg.ts runs a transaction again on a conflict).
    imported.length = 0
    unused.length = 0
    const seen = await readJson(db, importedKey)
    const values = new Map<string, string>()
    for (const setting of serverSettings) {
      const given = env[setting.name]?.trim() ?? ""
      if (given !== "" && bringIn) {
        unused.push(setting.name)
        if ((await importedDigest(db, seen, setting)) !== digest(given)) {
          if (setting.name === "LASSO_PLAN_TIME_ZONE") {
            const why = setting.check?.(given)
            if (why) throw new SettingError(`${setting.name}: ${why}`)
          }
          await store(db, setting, given)
          await rememberDigest(db, seen, setting, given)
          imported.push(setting.name)
        }
      }
      values.set(setting.name, await settingValue(db, setting.name))
    }
    if (bringIn) await writeJson(db, importedKey, seen)
    return values
  })
  for (const [name, value] of values) overlay(env, name, value)
  for (const name of retiredSettings) {
    if (env[name] !== undefined) {
      unused.push(name)
      delete env[name]
    }
  }
  return { imported, unused }
}

export class SettingError extends Error {}

/** Changes settings (name → value; "" unsets); refused whole when one is unknown or wrong. */
export async function setSettings(
  db: Db,
  env: Env,
  change: Readonly<Record<string, string>>,
): Promise<ReadonlyArray<string>> {
  const valid: Array<[ServerSetting, string]> = []
  for (const [name, raw] of Object.entries(change)) {
    const setting = settingOf(name)
    if (!setting) throw new SettingError(`${name} is not a setting lasso keeps`)
    const value = setting.kind === "secret" ? raw : raw.trim()
    if (setting.kind === "switch" && value !== "" && value !== "0" && value !== "1") {
      throw new SettingError(`${name} is "1" or "0"`)
    }
    const why = value === "" ? null : (setting.check?.(value) ?? null)
    if (why !== null) throw new SettingError(`${name}: ${why}`)
    valid.push([setting, value])
  }
  await db.tx(async () => {
    for (const [setting, value] of valid) await store(db, setting, value)
  })
  for (const [setting, value] of valid) overlay(env, setting.name, value)
  return valid.map(([setting]) => setting.name)
}

/** Settings as Settings shows them: a secret's value is never here, only whether one is set. */
export async function settingsView(db: Db, env: Env) {
  const values: Array<string> = []
  for (const setting of serverSettings) values.push(await settingValue(db, setting.name))
  return {
    settings: serverSettings.map((setting, i) => {
      const value = values[i] ?? ""
      return {
        name: setting.name,
        section: setting.section,
        label: setting.label,
        hint: setting.hint,
        kind: setting.kind,
        localOnly: setting.localOnly,
        live: setting.live,
        ...(setting.kind === "secret" ? { set: value !== "" } : { value, set: value !== "" }),
      }
    }),
    process: processSettings.map((name) => ({ name, value: env[name] ?? "" })),
  }
}

const validQuiet = (value: string) => /^\d+$/.test(value) && Number(value) <= 86_400
export const pageQuietMs = (value: string | undefined) =>
  value && validQuiet(value) ? Number(value) * 1000 : 20_000
