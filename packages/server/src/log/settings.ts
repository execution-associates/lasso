// What the log keeps: which kinds, which gateway servers, for how long, what
// the person keeps out, and which bots may search all of it. One row in `kv`.
import type { Db } from "@lasso/chat-server/pg"
import { Schema as S } from "effect"
import { ActionError } from "../actions.ts"
import { type Exclusion, termTest } from "./clean.ts"

export const logKinds = ["push", "message", "tool_call"] as const
export type LogKind = (typeof logKinds)[number]
/** `full`; `names`: who called what, when and how it went, never the content; `off`. */
export type Keep = "full" | "names" | "off"

const Kind = S.Literals(logKinds)
const Days = S.NullOr(S.Number)
export const LogSettingsInput = S.Struct({
  kinds: S.optionalKey(
    S.Struct({
      push: S.optionalKey(S.Boolean),
      message: S.optionalKey(S.Boolean),
      tool_call: S.optionalKey(S.Boolean),
    }),
  ),
  serversDefault: S.optionalKey(
    S.Literals(["all", "none"]).annotate({
      description: "Whether a gateway server with no entry of its own, new ones included, is kept.",
    }),
  ),
  servers: S.optionalKey(
    S.Record(S.String, S.Literals(["default", "full", "names", "off"])).annotate({
      description:
        "By gateway server id; default removes its entry. Servers left out are unchanged.",
    }),
  ),
  namesOnlyTools: S.optionalKey(
    S.Array(S.String).annotate({
      description:
        "Tools whose arguments and results are never kept, as <server>.<tool> with * for anything. Replaces the list.",
    }),
  ),
  exclusions: S.optionalKey(
    S.Array(
      S.Struct({
        name: S.String,
        terms: S.Array(
          S.Struct({ kind: S.Literals(["word", "address", "pattern"]), value: S.String }),
        ),
      }),
    ).annotate({
      description:
        "What is kept out: an entry in which every term of one matches is kept as a stub. Replaces the list.",
    }),
  ),
  keepDays: S.optionalKey(
    S.Struct({
      push: S.optionalKey(Days),
      message: S.optionalKey(Days),
      tool_call: S.optionalKey(Days),
    }).annotate({ description: "Days each kind is kept; null keeps it until it is deleted." }),
  ),
  wholeLogBots: S.optionalKey(
    S.Array(S.String).annotate({
      description: "Bots that may search the whole log, not only their own. Replaces the list.",
    }),
  ),
})
export type LogSettingsInput = typeof LogSettingsInput.Type
export { Kind as LogKindSchema }

export interface LogSettings {
  readonly kinds: Readonly<Record<LogKind, boolean>>
  readonly serversDefault: "all" | "none"
  readonly servers: Readonly<Record<string, Keep>>
  readonly namesOnlyTools: ReadonlyArray<string>
  readonly exclusions: ReadonlyArray<Exclusion>
  readonly keepDays: Readonly<Record<LogKind, number | null>>
  readonly wholeLogBots: ReadonlyArray<string>
}

export const defaultLogSettings: LogSettings = {
  kinds: { push: true, message: true, tool_call: true },
  serversDefault: "all",
  servers: {},
  // Tools that answer with a credential, by the names such tools have.
  namesOnlyTools: [
    "*secret*",
    "*password*",
    "*credential*",
    "*token*",
    "*api_key*",
    "*bot_key*",
    "*get_pan*",
    "*read_login*",
    "*totp*",
    "*env_get*",
    "*env_set*",
  ],
  exclusions: [],
  keepDays: { push: null, message: null, tool_call: 90 },
  wholeLogBots: [],
}

const key = "log_settings"

export async function readLogSettings(db: Db): Promise<LogSettings> {
  const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", key)
  if (!row) return defaultLogSettings
  const kept = JSON.parse(row.value) as Partial<LogSettings>
  return {
    ...defaultLogSettings,
    ...kept,
    kinds: { ...defaultLogSettings.kinds, ...kept.kinds },
    keepDays: { ...defaultLogSettings.keepDays, ...kept.keepDays },
  }
}

const defined = <T extends object>(given: T | undefined) =>
  Object.fromEntries(Object.entries(given ?? {}).filter(([, value]) => value !== undefined))

const texts = (given: ReadonlyArray<string>) => [
  ...new Set(given.map((one) => one.trim()).filter((one) => one !== "")),
]

export function changeLogSettings(db: Db, change: LogSettingsInput): Promise<LogSettings> {
  for (const [kind, days] of Object.entries(change.keepDays ?? {})) {
    if (days != null && (!Number.isSafeInteger(days) || days < 1))
      throw new ActionError(`${kind} is kept a whole number of days, or null for no limit`)
  }
  for (const { name, terms } of change.exclusions ?? []) {
    if (name.trim() === "") throw new ActionError("an exclusion has a name")
    if (terms.length === 0) throw new ActionError(`${name} has nothing to match`)
    for (const term of terms) {
      if (term.value.trim() === "") throw new ActionError(`${name} has an empty term`)
      let test: RegExp
      try {
        test = termTest(term)
      } catch {
        throw new ActionError(`${name}: ${term.value} is not a pattern`)
      }
      if (test.test("")) throw new ActionError(`${name}: ${term.value} matches everything`)
    }
  }
  return db.tx(async () => {
    const was = await readLogSettings(db)
    const servers: Record<string, Keep> = { ...was.servers }
    for (const [id, keep] of Object.entries(change.servers ?? {})) {
      if (keep === "default") delete servers[id]
      else servers[id] = keep
    }
    const next: LogSettings = {
      kinds: { ...was.kinds, ...defined(change.kinds) },
      serversDefault: change.serversDefault ?? was.serversDefault,
      servers,
      namesOnlyTools: change.namesOnlyTools ? texts(change.namesOnlyTools) : was.namesOnlyTools,
      exclusions: change.exclusions ?? was.exclusions,
      keepDays: { ...was.keepDays, ...defined(change.keepDays) },
      wholeLogBots: change.wholeLogBots ? texts(change.wholeLogBots) : was.wholeLogBots,
    }
    await db.run(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      key,
      JSON.stringify(next),
    )
    return next
  })
}

const globs = new Map<string, RegExp>()
const glob = (pattern: string): RegExp => {
  let made = globs.get(pattern)
  if (!made) {
    made = new RegExp(
      `^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`,
      "i",
    )
    if (globs.size > 500) globs.clear()
    globs.set(pattern, made)
  }
  return made
}

/** How much of a gateway tool's call is kept. */
export function keepOfTool(settings: LogSettings, server: string, tool: string): Keep {
  if (!settings.kinds.tool_call) return "off"
  const keep = settings.servers[server] ?? (settings.serversDefault === "all" ? "full" : "off")
  return keep === "full" &&
    settings.namesOnlyTools.some((one) => glob(one).test(`${server}.${tool}`))
    ? "names"
    : keep
}
