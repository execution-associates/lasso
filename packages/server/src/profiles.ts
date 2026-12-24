// Model profiles: a named set of environment variables throne gives an agent or
// bot it starts, for the rare session that should not run on the person's own
// Claude Code subscription. There is no default profile. A one-off gateway
// model uses the same environment without saving a profile.
//
// A profile's endpoint is throne's own model gateway (`baseUrl` "throne", which
// serves `<provider>/<model>` ids), Claude Code's own (`baseUrl` "", to remap
// models on the subscription), or any Anthropic-compatible URL.
//
// Its auth token is a reference (`op://…` or `env:NAME`) or a value typed
// straight in. A value is kept in the database's `secrets` table under a name of
// its own, never in the profiles' kv entry and never in an API answer: the
// profile only says one is there (`authTokenSet`).
import { type Db, isConflict } from "@throne/chat-server/pg"
import type { Profile } from "@throne/protocol"
import { codexName, codexProvider } from "./llm/codex.ts"
import { findModel, listProviders } from "./llm/providers.ts"
import { readSecret, writeSecret } from "./secrets.ts"
import { FORMER_NAME } from "@throne/protocol"

export class ProfileError extends Error {}

const key = "profiles"
const nameRule = /^[A-Za-z0-9._-]{1,64}$/
const modelRule = /^[^\s"\\]{1,200}$/
const envRule = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/

/** The endpoint value that means throne's own model gateway. */
export const gatewayEndpoint = "throne"

/** The name a profile's directly typed auth token is kept under (secrets.ts). */
export const profileTokenSecret = (name: string): string => `profile.${name}.auth-token`

/** The variables a profile's fields set; its extra env may not name them. */
export const managedEnv = [
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "CLAUDE_CODE_SUBAGENT_MODEL",
] as const

const modelFields = ["model", "opus", "sonnet", "haiku", "subagent"] as const

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "")

/** Checks a profile as sent and answers it as kept; a direct token is not its business. */
export function validateProfile(input: unknown): Profile {
  const body = (input ?? {}) as Record<string, unknown>
  const name = text(body.name)
  if (!nameRule.test(name)) {
    throw new ProfileError("a profile's name is letters, digits and ._- (at most 64)")
  }
  const baseUrl = body.baseUrl === undefined ? gatewayEndpoint : text(body.baseUrl)
  if (baseUrl !== gatewayEndpoint && baseUrl !== "" && !/^https?:\/\/[^/\s]+/.test(baseUrl)) {
    throw new ProfileError(
      'the endpoint is "throne" (throne\'s model gateway), "" (Claude Code\'s own), or an http(s) URL',
    )
  }
  const models = Object.fromEntries(
    modelFields.map((field) => {
      const value = text(body[field])
      if (value !== "" && !modelRule.test(value)) {
        throw new ProfileError(`${field}: ${value.slice(0, 60)} is not a model id`)
      }
      return [field, value]
    }),
  ) as Record<(typeof modelFields)[number], string>
  if (baseUrl === gatewayEndpoint && models.model === "") {
    throw new ProfileError(
      "a profile on throne's model gateway names its model: the gateway serves <provider>/<model> ids only",
    )
  }
  const authToken = text(body.authToken)
  if (authToken !== "" && !/^(op:\/\/|env:)/.test(authToken)) {
    throw new ProfileError(
      "authToken takes a reference, such as op://vault/item/field. Use authTokenValue for a token.",
    )
  }
  const env: Record<string, string> = {}
  const extra = body.env ?? {}
  if (typeof extra !== "object" || extra === null || Array.isArray(extra)) {
    throw new ProfileError("env is an object of NAME: value")
  }
  for (const [variable, value] of Object.entries(extra as Record<string, unknown>)) {
    if (!envRule.test(variable)) {
      throw new ProfileError(`${variable.slice(0, 60)} is not a variable name`)
    }
    if ((managedEnv as ReadonlyArray<string>).includes(variable)) {
      throw new ProfileError(`${variable} is one of the profile's own fields`)
    }
    if (typeof value !== "string") throw new ProfileError(`${variable}'s value is text`)
    env[variable] = value
  }
  return { name, baseUrl, ...models, authToken, env }
}

export class Profiles {
  constructor(private readonly db: Db) {}

  async list(): Promise<ReadonlyArray<Profile>> {
    const row = await this.db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", key)
    if (!row) return []
    let parsed: unknown
    try {
      parsed = JSON.parse(row.value)
    } catch {
      return []
    }
    if (!Array.isArray(parsed)) return []
    // Listing profiles must never read the tokens themselves.
    const stored = new Set(
      (
        await this.db.all<{ name: string }>(
          "SELECT name FROM secrets WHERE name LIKE 'profile.%.auth-token'",
        )
      ).map(({ name }) => name),
    )
    return parsed.flatMap((one) => {
      try {
        const profile = validateProfile(
          one?.baseUrl === FORMER_NAME ? { ...one, baseUrl: gatewayEndpoint } : one,
        )
        return profile.authToken === "" && stored.has(profileTokenSecret(profile.name))
          ? [{ ...profile, authTokenSet: true }]
          : [profile]
      } catch {
        return []
      }
    })
  }

  async get(name: string): Promise<Profile | undefined> {
    return (await this.list()).find((one) => one.name === name)
  }

  /**
   * Creates the profile, or replaces the one of its name. `authToken` is a
   * reference or "" to clear it, `authTokenValue` a value typed straight in
   * (write-only, "" clears it); leaving both out keeps what the profile had,
   * so an edit that only changes a model keeps its token. A changed endpoint
   * with no token given is refused rather than sent the old one.
   */
  async set(input: unknown): Promise<Profile> {
    const body = (input ?? {}) as Record<string, unknown>
    const profile = validateProfile(body)
    const hasReference = Object.hasOwn(body, "authToken")
    const hasValue = Object.hasOwn(body, "authTokenValue")
    const direct = text(body.authTokenValue)
    if (profile.authToken && direct) {
      throw new ProfileError(
        "the auth token is a reference (authToken) or a value (authTokenValue), not both",
      )
    }
    if (/[\s\0]/.test(direct)) {
      throw new ProfileError("the auth token value is one line with no spaces in it")
    }
    return this.db.tx(async () => {
      const all = await this.list()
      const existing = all.find((one) => one.name === profile.name)
      const keep = existing && !hasReference && !hasValue
      if (
        keep &&
        existing.baseUrl !== profile.baseUrl &&
        (existing.authToken || existing.authTokenSet)
      ) {
        throw new ProfileError(
          "The endpoint changed. Enter the token again or remove it before saving.",
        )
      }
      if (!keep) await writeSecret(this.db, profileTokenSecret(profile.name), direct)
      const saved = keep ? { ...profile, authToken: existing.authToken } : profile
      const rest = all.filter((one) => one.name !== profile.name)
      await this.write([...rest, saved].toSorted((a, b) => a.name.localeCompare(b.name)))
      return (keep ? existing.authTokenSet : direct !== "")
        ? { ...saved, authTokenSet: true }
        : saved
    })
  }

  delete(name: string): Promise<boolean> {
    return this.db.tx(async () => {
      const before = await this.list()
      const after = before.filter((one) => one.name !== name)
      if (after.length === before.length) return false
      await writeSecret(this.db, profileTokenSecret(name), "")
      await this.write(after)
      // Whoever named it runs on no profile now.
      await this.db.run("UPDATE bots SET profile = NULL WHERE profile = ?", name)
      return true
    })
  }

  private async write(profiles: ReadonlyArray<Profile>): Promise<void> {
    await this.db.run(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      JSON.stringify(
        profiles.map((one) => {
          const profile = { ...one, authTokenSet: undefined }
          // Kept in the word an earlier release reads: it drops a profile whose endpoint it does not know.
          return profile.baseUrl === gatewayEndpoint
            ? { ...profile, baseUrl: FORMER_NAME }
            : profile
        }),
      ),
    )
  }
}

export interface ProfileEnvOptions {
  /** Throne's model gateway as this session reaches it, `http://127.0.0.1:<port>/llm`; undefined where it cannot. */
  readonly gateway: string | undefined
  /** Reads the auth token's reference. */
  readonly resolve: (reference: string) => Promise<string>
  /** The database, where a profile's directly typed auth token is kept (secrets.ts). */
  readonly db?: Db
}

/**
 * The environment a session on this profile starts with. On throne's gateway
 * every model slot left empty takes the profile's model (the gateway serves
 * no Claude id), and the session sends the gateway a placeholder token rather
 * than the person's Claude login.
 */
export async function profileEnv(
  profile: Profile,
  options: ProfileEnvOptions,
): Promise<Record<string, string>> {
  const env: Record<string, string> = {}
  const onGateway = profile.baseUrl === gatewayEndpoint
  if (onGateway) {
    if (options.gateway === undefined) {
      throw new ProfileError(
        `${profile.name} is on throne's model gateway, which this machine cannot reach; give the profile an endpoint it does`,
      )
    }
    env.ANTHROPIC_BASE_URL = options.gateway
    // Claude Code assumes 200k for unknown IDs. Its override applies to the
    // whole process, so a mixed profile cannot safely inherit one slot's limit.
    if (modelFields.every((slot) => !profile[slot] || profile[slot] === profile.model)) {
      const codex = profile.model.startsWith(`${codexName}/`)
        ? await codexProvider().catch(() => undefined)
        : undefined
      const providers = codex ? [codex] : options.db ? await listProviders(options.db) : []
      const window = findModel(providers, profile.model)?.model.contextWindow
      if (window) env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = String(window)
    }
  } else if (profile.baseUrl !== "") env.ANTHROPIC_BASE_URL = profile.baseUrl
  const fill = (value: string) => (value === "" && onGateway ? profile.model : value)
  const set = (name: string, value: string) => {
    if (value !== "") env[name] = value
  }
  set("ANTHROPIC_MODEL", profile.model)
  set("ANTHROPIC_DEFAULT_OPUS_MODEL", fill(profile.opus))
  set("ANTHROPIC_DEFAULT_SONNET_MODEL", fill(profile.sonnet))
  set("ANTHROPIC_DEFAULT_HAIKU_MODEL", fill(profile.haiku))
  set("CLAUDE_CODE_SUBAGENT_MODEL", fill(profile.subagent))
  if (profile.authToken !== "") {
    env.ANTHROPIC_AUTH_TOKEN = await options.resolve(profile.authToken).catch((error: unknown) => {
      throw new ProfileError(
        `${profile.name}'s auth token: ${error instanceof Error ? error.message : "unreadable"}`,
      )
    })
  } else if (profile.authTokenSet === true) {
    if (options.db === undefined) {
      throw new ProfileError(
        `${profile.name}'s auth token is kept in throne, which this environment cannot read; give the profile a reference instead`,
      )
    }
    const token = await readSecret(options.db, profileTokenSecret(profile.name))
    if (token === undefined || token === "") {
      throw new ProfileError(`${profile.name}'s stored auth token is gone; set it again`)
    }
    env.ANTHROPIC_AUTH_TOKEN = token
  } else if (onGateway) env.ANTHROPIC_AUTH_TOKEN = "throne-gateway"
  return { ...env, ...profile.env }
}

/**
 * Moves the profiles an older models.json kept (fallback chains, and an
 * active one) into profiles of this shape, once: a chain's first model
 * becomes the slot's model. A profile with nothing in it, such as the
 * `default` every file was created with, is dropped. Bots and the new-agent
 * defaults that name a profile that does not exist afterwards name none.
 * Answers the names it made.
 */
export async function migrateProfiles(
  db: Db,
  file: Record<string, unknown>,
): Promise<ReadonlyArray<string>> {
  return db.tx(() => migrateProfilesNow(db, file))
}

async function migrateProfilesNow(
  db: Db,
  file: Record<string, unknown>,
): Promise<ReadonlyArray<string>> {
  const done = await db.get("SELECT value FROM kv WHERE key = ?", "profiles_migrated")
  if (done) return []
  const store = new Profiles(db)
  const made: Array<string> = []
  const old = (file.profiles ?? {}) as Record<string, unknown>
  for (const [name, value] of Object.entries(typeof old === "object" ? old : {})) {
    const chains = (value ?? {}) as Record<string, unknown>
    const first = (which: string): string => {
      const chain = chains[which]
      return Array.isArray(chain) && typeof chain[0] === "string" ? chain[0] : ""
    }
    const model = first("session")
    const subagent = first("subagent")
    const haiku = first("fast")
    if (model === "" && subagent === "" && haiku === "") continue
    if (await store.get(name)) continue
    const routed = [model, subagent, haiku].some((one) => one.includes("/"))
    try {
      await store.set({
        name,
        baseUrl: routed && model !== "" ? gatewayEndpoint : "",
        model,
        subagent,
        haiku,
      })
      made.push(name)
    } catch (err) {
      if (isConflict(err)) throw err
      // A profile that cannot be said this way is left behind.
    }
  }
  const names = (await store.list()).map((one) => one.name)
  const known = (profile: string | null) => profile === null || names.includes(profile)
  for (const row of await db.all<{ name: string; profile: string | null }>(
    "SELECT name, profile FROM bots",
  )) {
    if (!known(row.profile)) {
      await db.run("UPDATE bots SET profile = NULL WHERE name = ?", row.name)
    }
  }
  const defaults = await db.get<{ value: string }>(
    "SELECT value FROM kv WHERE key = ?",
    "agent_defaults",
  )
  if (defaults) {
    try {
      const parsed = JSON.parse(defaults.value) as Record<string, unknown>
      if (typeof parsed.profile === "string" && !known(parsed.profile)) {
        delete parsed.profile
        await db.run(
          "UPDATE kv SET value = ? WHERE key = ?",
          JSON.stringify(parsed),
          "agent_defaults",
        )
      }
    } catch {
      // Unreadable defaults read as none already.
    }
  }
  await db.run("INSERT INTO kv (key, value) VALUES (?, ?)", "profiles_migrated", "1")
  return made
}
