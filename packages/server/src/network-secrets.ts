// Network secrets: an agent or bot calls a third-party API without the key
// ever reaching it. The person allow-lists a host in Settings › Server and
// says which header carries the key and how (`Bearer {secret}`); lasso's tap
// sets that header on every request a session sends to that host
// (tap-inject.ts), so the session's environment, transcript and requests
// never hold it.
//
// A rule is its host, header and template, kept in lasso.db's kv; its secret
// is kept in the `secrets` table (secrets.ts), typed or a reference (`op://…`,
// `env:NAME`), and never served. Lasso reads each secret here and hands the
// rules, with their values, to the tap over its socket, in memory only: again
// whenever the tap's generation is not lasso's (the tap restarted, a rule
// changed), and every hour, so a reference follows its secret.
import type { Database } from "bun:sqlite"
import { randomUUID } from "node:crypto"
import { readSecret, resolveRef, SecretError, writeSecret } from "./secrets.ts"
import type { TapRules } from "./tap-client.ts"
import { anthropicHost, reservedHeaders, ruleHeader, ruleHost, type TapRule } from "./tap-inject.ts"

/** A rule as kept: never its secret. */
export interface NetworkRule {
  readonly id: string
  readonly host: string
  readonly header: string
  /** The header's value, `{secret}` where the secret goes. */
  readonly template: string
}

/** A rule as an action answers it: whether a secret is saved, never the secret. */
export interface NetworkRuleView extends NetworkRule {
  readonly secretSet: boolean
  /** Why lasso could not read its secret when it last tried. */
  readonly problem?: string
}

export class NetworkSecretError extends Error {}

const kvKey = "network_secrets"
const placeholder = "{secret}"
const secretName = (id: string) => `network-secret:${id}`

interface Kept {
  /** Changes with every save, so a lasso reading the same database sees that it changed. */
  readonly revision: string
  readonly rules: ReadonlyArray<NetworkRule>
}

const readKept = (db: Database): Kept => {
  const row = db.query<{ value: string }, [string]>("SELECT value FROM kv WHERE key = ?").get(kvKey)
  try {
    const parsed = row ? (JSON.parse(row.value) as Partial<Kept>) : {}
    return {
      revision: typeof parsed.revision === "string" ? parsed.revision : "",
      rules: Array.isArray(parsed.rules) ? parsed.rules : [],
    }
  } catch {
    return { revision: "", rules: [] }
  }
}

const writeKept = (db: Database, rules: ReadonlyArray<NetworkRule>) =>
  db
    .query(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .run(kvKey, JSON.stringify({ revision: randomUUID(), rules } satisfies Kept))

/** The rules as kept, without their secrets. */
export function readRules(db: Database): ReadonlyArray<NetworkRule> {
  return readKept(db).rules
}

/** What a change to a rule may give; what it leaves out stays as it was. */
export interface RuleChange {
  /** The rule changed; none: a new one. */
  readonly id?: string
  readonly host?: string
  readonly header?: string
  readonly template?: string
  /** Its secret, typed or a reference; "" or absent keeps the saved one. */
  readonly secret?: string
}

/** Why a host, header or template is refused, or null when it is fine. */
export function ruleProblem(rule: Omit<NetworkRule, "id">): string | null {
  if (!ruleHost.test(rule.host)) {
    return "host is one exact host name, such as api.example.com: no scheme, port, path, address or wildcard"
  }
  if (rule.host === anthropicHost) return `${anthropicHost} is the tap's own, for the Chat`
  if (!ruleHeader.test(rule.header)) return "header is a header name, such as Authorization"
  if (reservedHeaders.has(rule.header.toLowerCase())) {
    return `${rule.header} belongs to the connection, not to the API`
  }
  if (!rule.template.includes(placeholder)) {
    return `template says where the secret goes with ${placeholder}, such as Bearer ${placeholder}`
  }
  if (rule.template.length > 1000 || /[\r\n\0]/.test(rule.template)) {
    return "template is one line"
  }
  return null
}

/** Adds a rule or changes one; refused whole when any part is wrong. */
export function saveRule(db: Database, change: RuleChange): NetworkRule {
  const rules = readRules(db)
  const current = change.id === undefined ? undefined : rules.find((one) => one.id === change.id)
  if (change.id !== undefined && !current) {
    throw new NetworkSecretError(`no network secret ${change.id}`)
  }
  const host = (change.host ?? current?.host ?? "").trim().toLowerCase().replace(/\.$/, "")
  const header = (change.header ?? current?.header ?? "").trim()
  const template = (change.template ?? current?.template ?? placeholder).trim() || placeholder
  const why = ruleProblem({ host, header, template })
  if (why !== null) throw new NetworkSecretError(why)
  const clash = rules.find(
    (one) =>
      one.id !== current?.id &&
      one.host === host &&
      one.header.toLowerCase() === header.toLowerCase(),
  )
  if (clash) throw new NetworkSecretError(`${host} already has a rule for ${header}`)
  const secret = change.secret ?? ""
  if (!current && secret.trim() === "") throw new NetworkSecretError("secret is required")
  if (/[\r\n\0]/.test(secret.trim())) throw new NetworkSecretError("secret is one line")
  const rule: NetworkRule = { id: current?.id ?? randomUUID().slice(0, 8), host, header, template }
  // Kept as typed but for the ends: a key's own spaces would be its own, a pasted newline is not.
  if (secret.trim() !== "") writeSecret(db, secretName(rule.id), secret.trim())
  writeKept(db, current ? rules.map((one) => (one.id === rule.id ? rule : one)) : [...rules, rule])
  return rule
}

/** Removes a rule and its secret. */
export function removeRule(db: Database, id: string): void {
  const rules = readRules(db)
  if (!rules.some((one) => one.id === id)) throw new NetworkSecretError(`no network secret ${id}`)
  writeSecret(db, secretName(id), "")
  writeKept(
    db,
    rules.filter((one) => one.id !== id),
  )
}

/** The rules each with its header's value, the secret read: for the tap only. */
export async function resolveRules(
  db: Database,
  resolve: (reference: string) => Promise<string> = resolveRef,
): Promise<{ rules: Array<TapRule>; problems: Map<string, string> }> {
  const rules: Array<TapRule> = []
  const problems = new Map<string, string>()
  for (const rule of readRules(db)) {
    let problem: string
    try {
      const reference = readSecret(db, secretName(rule.id))
      if (reference === undefined) throw new SecretError("no secret is saved")
      const secret = await resolve(reference)
      if (secret === "" || /[\r\n\0]/.test(secret.trim())) {
        throw new SecretError("it is empty or more than one line")
      }
      rules.push({
        host: rule.host,
        header: rule.header,
        value: rule.template.replaceAll(placeholder, secret.trim()),
      })
      continue
    } catch (error) {
      // A reference's own message names it, never its value; anything else only that it failed.
      problem = error instanceof SecretError ? error.message : "it could not be read"
    }
    problems.set(rule.id, problem)
    // The host is still decrypted, so its requests are answered with why, not sent without the key.
    rules.push({ host: rule.host, header: rule.header, error: problem })
  }
  return { rules, problems }
}

/**
 * Keeps the tap holding the rules lasso.db has. `tick` runs every few
 * seconds in the lasso that runs the loops: it reads the secrets again when
 * the rules changed (here or in another lasso on this database) or an hour
 * has passed, and hands them over when the tap's generation is not its own.
 */
export class NetworkSecretsSync {
  private generation = ""
  private revision: string | null = null
  private resolvedAt = 0
  private rules: ReadonlyArray<TapRule> = []
  private problems: ReadonlyMap<string, string> = new Map()
  private running: Promise<void> | undefined

  constructor(
    private readonly db: Database,
    private readonly tap: TapRules,
    private readonly resolve: (reference: string) => Promise<string> = resolveRef,
    private readonly now: () => number = Date.now,
    private readonly refreshMs = 3600_000,
  ) {}

  /** The rules as an action answers them. */
  view(): ReadonlyArray<NetworkRuleView> {
    return readRules(this.db).map((rule) => {
      const problem = this.problems.get(rule.id)
      return {
        ...rule,
        secretSet: readSecret(this.db, secretName(rule.id)) !== undefined,
        ...(problem === undefined ? {} : { problem }),
      }
    })
  }

  /** One round; rounds never overlap. */
  tick(): Promise<void> {
    this.running ??= this.round().finally(() => {
      this.running = undefined
    })
    return this.running
  }

  /** After a change here: read the secrets again and hand them over now. */
  async changed(): Promise<void> {
    await this.running
    this.revision = null
    await this.tick()
  }

  private async round(): Promise<void> {
    const kept = readKept(this.db).revision
    if (kept !== this.revision || this.now() - this.resolvedAt >= this.refreshMs) {
      const resolved = await resolveRules(this.db, this.resolve)
      this.rules = resolved.rules
      this.problems = resolved.problems
      this.revision = kept
      this.resolvedAt = this.now()
      this.generation = randomUUID()
    }
    const status = await this.tap.status()
    if (!status || status.generation === this.generation) return
    // An older tap takes no rules: with none to give, there is nothing to hand it.
    if (status.generation === undefined && this.rules.length === 0) return
    await this.tap.push(this.generation, this.rules)
  }
}
