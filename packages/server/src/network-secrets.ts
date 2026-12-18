// Network secrets: an agent or bot calls a third-party API without the key
// ever reaching it. The person allow-lists a host in Settings › Secrets and
// says which header carries the key and how (`Bearer {secret}`); lasso's tap
// sets that header on every request a session sends to that host
// (tap-inject.ts), so the session's environment, transcript and requests
// never hold it.
//
// A rule is its host, header and template, kept in the database's kv; its secret
// is kept in the `secrets` table (secrets.ts), typed or a reference (`op://…`,
// `env:NAME`), and never served. Lasso reads each secret here and hands the
// rules, with their values, to the tap over its socket, in memory only: again
// whenever the tap's generation is not lasso's (the tap restarted, a rule
// changed), and every hour, so a reference follows its secret.
import type { Db } from "@lasso/chat-server/pg"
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

const readKept = async (db: Db): Promise<Kept> => {
  const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", kvKey)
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

const writeKept = (db: Db, rules: ReadonlyArray<NetworkRule>) =>
  db.run(
    "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    kvKey,
    JSON.stringify({ revision: randomUUID(), rules } satisfies Kept),
  )

/** The rules as kept, without their secrets. */
export async function readRules(db: Db): Promise<ReadonlyArray<NetworkRule>> {
  return (await readKept(db)).rules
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
export function saveRule(db: Db, change: RuleChange): Promise<NetworkRule> {
  return db.tx(() => saveRuleNow(db, change))
}

async function saveRuleNow(db: Db, change: RuleChange): Promise<NetworkRule> {
  const rules = await readRules(db)
  const current = change.id === undefined ? undefined : rules.find((one) => one.id === change.id)
  if (change.id !== undefined && !current) {
    throw new NetworkSecretError(`no network secret ${change.id}`)
  }
  const host = (change.host ?? current?.host ?? "").trim().toLowerCase().replace(/\.$/, "")
  const header = (change.header ?? current?.header ?? "").trim()
  // A template left out or "" keeps the saved one; a new rule's is the secret alone.
  const template = change.template?.trim() || current?.template || placeholder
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
  // A key goes only to the host it was given for: moved to another, a rule needs its key anew.
  if (current && current.host !== host && secret.trim() === "") {
    throw new NetworkSecretError(
      `a rule moved to another host needs its secret again: give secret with the new host`,
    )
  }
  if (/[\r\n\0]/.test(secret.trim())) throw new NetworkSecretError("secret is one line")
  const rule: NetworkRule = { id: current?.id ?? randomUUID().slice(0, 8), host, header, template }
  // Kept as typed but for the ends: a key's own spaces would be its own, a pasted newline is not.
  if (secret.trim() !== "") await writeSecret(db, secretName(rule.id), secret.trim())
  await writeKept(
    db,
    current ? rules.map((one) => (one.id === rule.id ? rule : one)) : [...rules, rule],
  )
  return rule
}

/** Removes a rule and its secret. */
export function removeRule(db: Db, id: string): Promise<void> {
  return db.tx(async () => {
    const rules = await readRules(db)
    if (!rules.some((one) => one.id === id)) {
      throw new NetworkSecretError(`no network secret ${id}`)
    }
    await writeSecret(db, secretName(id), "")
    await writeKept(
      db,
      rules.filter((one) => one.id !== id),
    )
  })
}

/**
 * The rules each with its header's value, the secret read: for the tap only.
 * A secret that cannot be read now, for a rule exactly as it was when it last
 * was (`lastGood`, by its host, header, template and saved secret), keeps the
 * value read then, so a moment's failure of 1Password does not cut the host
 * off; it is still named as a problem, so it is tried again soon.
 */
export async function resolveRules(
  db: Db,
  resolve: (reference: string) => Promise<string> = resolveRef,
  lastGood: ReadonlyMap<string, TapRule> = new Map(),
): Promise<{ rules: Array<TapRule>; problems: Map<string, string>; good: Map<string, TapRule> }> {
  const rules: Array<TapRule> = []
  const problems = new Map<string, string>()
  const good = new Map<string, TapRule>()
  for (const rule of await readRules(db)) {
    const reference = await readSecret(db, secretName(rule.id))
    // In memory only: what this rule's value was read from.
    const key = JSON.stringify([rule.id, rule.host, rule.header, rule.template, reference ?? ""])
    let problem: string
    try {
      if (reference === undefined) throw new SecretError("no secret is saved")
      const secret = (await resolve(reference)).trim()
      if (secret === "" || /[\r\n\0]/.test(secret)) {
        throw new SecretError("it is empty or more than one line")
      }
      // A function, so a $ in the key is the key's own, never a replacement pattern.
      const one = {
        host: rule.host,
        header: rule.header,
        value: rule.template.replaceAll(placeholder, () => secret),
      }
      rules.push(one)
      good.set(key, one)
      continue
    } catch (error) {
      // A reference's own message names it, never its value; anything else only that it failed.
      problem = error instanceof SecretError ? error.message : "it could not be read"
    }
    const before = lastGood.get(key)
    if (before) {
      problems.set(rule.id, `${problem} (still using the key read before)`)
      rules.push(before)
      good.set(key, before)
      continue
    }
    problems.set(rule.id, problem)
    // The host is still decrypted, so its requests are answered with why, not sent without the key.
    rules.push({ host: rule.host, header: rule.header, error: problem })
  }
  return { rules, problems, good }
}

/**
 * Keeps the tap holding the rules the database has. `tick` runs every few
 * seconds in the lasso that runs the loops: it reads the secrets again when
 * the rules changed (here or in another lasso on this database), an hour has
 * passed, or 30 s after a read failed, and hands them over when the tap's
 * generation is not its own.
 */
export class NetworkSecretsSync {
  private generation = ""
  private revision: string | null = null
  private resolvedAt = 0
  private rules: ReadonlyArray<TapRule> = []
  /** The rules last given a generation, as text, to tell whether a read changed them. In memory only. */
  private handed = ""
  /** Each rule's value as last read, by what it was read from (resolveRules). In memory only. */
  private good: ReadonlyMap<string, TapRule> = new Map()
  private problems: ReadonlyMap<string, string> = new Map()
  private running: Promise<void> | undefined

  constructor(
    private readonly db: Db,
    private readonly tap: TapRules,
    private readonly resolve: (reference: string) => Promise<string> = resolveRef,
    private readonly now: () => number = Date.now,
    private readonly refreshMs = 3600_000,
    /** 30 s, not every tick: a failing read is not cached, and every read spends 1Password's quota. */
    private readonly retryMs = 30_000,
  ) {}

  /** The rules as an action answers them. */
  async view(): Promise<ReadonlyArray<NetworkRuleView>> {
    // Whether each secret is set, by name: never its value.
    const set = new Set(
      (
        await this.db.all<{ name: string }>(
          "SELECT name FROM secrets WHERE name LIKE 'network-secret:%'",
        )
      ).map((row) => row.name),
    )
    return (await readRules(this.db)).map((rule) => {
      const problem = this.problems.get(rule.id)
      return {
        ...rule,
        secretSet: set.has(secretName(rule.id)),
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
    const kept = (await readKept(this.db)).revision
    // While a secret could not be read, it is tried again soon; else hourly.
    const every = this.problems.size > 0 ? this.retryMs : this.refreshMs
    if (kept !== this.revision || this.now() - this.resolvedAt >= every) {
      const resolved = await resolveRules(this.db, this.resolve, this.good)
      this.good = resolved.good
      this.problems = resolved.problems
      this.revision = kept
      this.resolvedAt = this.now()
      // A new generation only when what the tap is to hold changed.
      const next = JSON.stringify(resolved.rules)
      if (next !== this.handed || this.generation === "") {
        this.rules = resolved.rules
        this.handed = next
        this.generation = randomUUID()
      }
    }
    const status = await this.tap.status()
    if (!status || status.generation === this.generation) return
    // An older tap takes no rules: with none to give, there is nothing to hand it.
    if (status.generation === undefined && this.rules.length === 0) return
    await this.tap.push(this.generation, this.rules)
  }
}
