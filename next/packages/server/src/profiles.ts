// Model profiles: a named set of environment variables lasso gives an agent or
// bot it starts, for the rare session that should not run on the person's own
// Claude Code subscription. A session on no profile is plain `claude` with
// nothing added. There is no default profile and no active one: a session
// follows a profile only when its agent or bot names it.
//
// A profile's endpoint is lasso's own model gateway (`baseUrl` "lasso", which
// serves `<provider>/<model>` ids), Claude Code's own (`baseUrl` "", to remap
// models on the subscription), or any Anthropic-compatible URL.
import type { Database } from "bun:sqlite"
import type { Profile } from "@lasso/protocol"

export class ProfileError extends Error {}

const key = "profiles"
const nameRule = /^[A-Za-z0-9._-]{1,64}$/
const modelRule = /^[^\s"\\]{1,200}$/
const envRule = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/

/** The endpoint value that means lasso's own model gateway. */
export const gatewayEndpoint = "lasso"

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

/** Checks a profile as sent and answers it as kept. */
export function validateProfile(input: unknown): Profile {
  const body = (input ?? {}) as Record<string, unknown>
  const name = text(body.name)
  if (!nameRule.test(name)) {
    throw new ProfileError("a profile's name is letters, digits and ._- (at most 64)")
  }
  const baseUrl = body.baseUrl === undefined ? gatewayEndpoint : text(body.baseUrl)
  if (baseUrl !== gatewayEndpoint && baseUrl !== "" && !/^https?:\/\/[^/\s]+/.test(baseUrl)) {
    throw new ProfileError(
      'the endpoint is "lasso" (lasso\'s model gateway), "" (Claude Code\'s own), or an http(s) URL',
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
      "a profile on lasso's model gateway names its model: the gateway serves <provider>/<model> ids only",
    )
  }
  const authToken = text(body.authToken)
  if (authToken !== "" && !/^(op:\/\/|env:)/.test(authToken)) {
    throw new ProfileError(
      "the auth token is a reference, op://vault/item/field or env:NAME, never the token itself",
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
  constructor(private readonly db: Database) {}

  list(): ReadonlyArray<Profile> {
    const row = this.db
      .query<{ value: string }, [string]>("SELECT value FROM kv WHERE key = ?")
      .get(key)
    if (!row) return []
    try {
      const parsed: unknown = JSON.parse(row.value)
      if (!Array.isArray(parsed)) return []
      return parsed.flatMap((one) => {
        try {
          return [validateProfile(one)]
        } catch {
          return []
        }
      })
    } catch {
      return []
    }
  }

  get(name: string): Profile | undefined {
    return this.list().find((one) => one.name === name)
  }

  /** Creates the profile, or replaces the one of its name. */
  set(input: unknown): Profile {
    const profile = validateProfile(input)
    const rest = this.list().filter((one) => one.name !== profile.name)
    this.write([...rest, profile].toSorted((a, b) => a.name.localeCompare(b.name)))
    return profile
  }

  delete(name: string): boolean {
    const before = this.list()
    const after = before.filter((one) => one.name !== name)
    if (after.length === before.length) return false
    this.write(after)
    // Whoever named it runs on no profile now.
    this.db.query("UPDATE bots SET profile = NULL WHERE profile = ?").run(name)
    return true
  }

  private write(profiles: ReadonlyArray<Profile>): void {
    this.db
      .query(
        "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, JSON.stringify(profiles))
  }
}

export interface ProfileEnvOptions {
  /** Lasso's model gateway as this session reaches it, `http://127.0.0.1:<port>/llm`; undefined where it cannot. */
  readonly gateway: string | undefined
  /** Reads the auth token's reference. */
  readonly resolve: (reference: string) => Promise<string>
}

/**
 * The environment a session on this profile starts with. On lasso's gateway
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
        `${profile.name} is on lasso's model gateway, which this machine cannot reach; give the profile an endpoint it does`,
      )
    }
    env.ANTHROPIC_BASE_URL = options.gateway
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
  } else if (onGateway) env.ANTHROPIC_AUTH_TOKEN = "lasso-gateway"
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
export function migrateProfiles(
  db: Database,
  file: Record<string, unknown>,
): ReadonlyArray<string> {
  const done = db
    .query<{ value: string }, [string]>("SELECT value FROM kv WHERE key = ?")
    .get("profiles_migrated")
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
    if (store.get(name)) continue
    const routed = [model, subagent, haiku].some((one) => one.includes("/"))
    try {
      store.set({
        name,
        baseUrl: routed && model !== "" ? gatewayEndpoint : "",
        model,
        subagent,
        haiku,
      })
      made.push(name)
    } catch {
      // A profile that cannot be said this way is left behind.
    }
  }
  const names = store.list().map((one) => one.name)
  const known = (profile: string | null) => profile === null || names.includes(profile)
  for (const row of db
    .query<{ name: string; profile: string | null }, []>("SELECT name, profile FROM bots")
    .all()) {
    if (!known(row.profile)) {
      db.query("UPDATE bots SET profile = NULL WHERE name = ?").run(row.name)
    }
  }
  const defaults = db
    .query<{ value: string }, [string]>("SELECT value FROM kv WHERE key = ?")
    .get("agent_defaults")
  if (defaults) {
    try {
      const parsed = JSON.parse(defaults.value) as Record<string, unknown>
      if (typeof parsed.profile === "string" && !known(parsed.profile)) {
        delete parsed.profile
        db.query("UPDATE kv SET value = ? WHERE key = ?").run(
          JSON.stringify(parsed),
          "agent_defaults",
        )
      }
    } catch {
      // Unreadable defaults read as none already.
    }
  }
  db.query("INSERT INTO kv (key, value) VALUES (?, ?)").run("profiles_migrated", "1")
  return made
}
