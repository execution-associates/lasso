// What throne hands its tap of the secrets (agent-secrets.ts): the send rules,
// and the masks.
//
// - A secret with `send` goes, as a header, on every request a session throne
//   started on this machine makes to its host (tap-inject.ts), so a session
//   calls that API without holding the key.
// - Every secret's value is a mask: the tap replaces it with ⟨secret NAME⟩ in
//   whatever a session sends its model (tap.ts), however the value got there
//   (a command's output, a file read, an env dump), but in the sessions that
//   unmasked it (`unmask_secret`). Values shorter than `maskMin` are left:
//   they would cut words.
//
// Throne reads the values and hands them over the tap's socket, kept in its
// memory only: again whenever the tap's generation is not throne's (the tap
// restarted, a secret changed), and every hour, so a reference follows its
// secret.
import type { Db } from "@throne/chat-server/pg"
import { randomUUID } from "node:crypto"
import type { AgentSecrets } from "./agent-secrets.ts"
import { readSecret, writeSecret } from "./secrets.ts"
import type { TapMask, TapRules } from "./tap-client.ts"
import { anthropicHost, reservedHeaders, ruleHeader, ruleHost, type TapRule } from "./tap-inject.ts"

const placeholder = "{secret}"
/** A value shorter than this is not masked: it would cut ordinary words. */
export const maskMin = 8

/** Why a host, header or template is refused, or null when it is fine. */
export function ruleProblem(rule: {
  host: string
  header: string
  template: string
}): string | null {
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

/**
 * Network secrets from before secrets were one kind, folded in once: each
 * rule becomes a secret named for its host and header, sent there as it
 * was, its value moved over (an env: reference read now, as nothing else
 * keeps those). Answers the names made; nothing when there were none.
 */
export async function foldNetworkSecrets(
  db: Db,
  secrets: AgentSecrets,
  env: Readonly<Record<string, string | undefined>> = process.env,
  log: (line: string) => void = console.log,
): Promise<ReadonlyArray<string>> {
  const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = 'network_secrets'")
  if (!row) return []
  let rules: Array<{ id: string; host: string; header: string; template: string }> = []
  try {
    rules = (JSON.parse(row.value) as { rules?: typeof rules }).rules ?? []
  } catch {}
  const taken = new Set((await secrets.entries()).map((one) => one.name))
  const made: string[] = []
  const left: typeof rules = []
  for (const rule of rules) {
    const stored = ((await readSecret(db, `network-secret:${rule.id}`)) ?? "").trim()
    const value = stored.startsWith("env:") ? (env[stored.slice(4)] ?? "").trim() : stored
    const upper = `${rule.host}_${rule.header}`
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "_")
      .replace(/^_|_$/g, "")
    const base = /^[A-Z]/.test(upper) ? upper : `KEY_${upper}`
    let name = base
    for (let n = 2; taken.has(name); n++) name = `${base}_${n}`
    if (value === "") {
      log(
        stored.startsWith("env:")
          ? `secrets: the rule for ${rule.host} read ${stored} (not set here), so it was dropped`
          : `secrets: the rule for ${rule.host} had no value, so it was dropped`,
      )
    } else {
      try {
        await secrets.set({
          name,
          value,
          note: `sent to ${rule.host} as ${rule.header}`,
          send: { host: rule.host, header: rule.header, template: rule.template },
        })
      } catch (error) {
        // Kept as it was, to fold on a later start, rather than lost.
        log(
          `secrets: the rule for ${rule.host} did not fold into ${name}: ${error instanceof Error ? error.message : error}`,
        )
        left.push(rule)
        continue
      }
      taken.add(name)
      made.push(name)
    }
    await writeSecret(db, `network-secret:${rule.id}`, "")
  }
  if (left.length === 0) await db.run("DELETE FROM kv WHERE key = 'network_secrets'")
  else {
    await db.run(
      "UPDATE kv SET value = ? WHERE key = 'network_secrets'",
      JSON.stringify({ rules: left }),
    )
  }
  return made
}

/** A rule as an action answers it, with why its secret could not be read. */
export interface SendView {
  readonly name: string
  readonly host: string
  readonly header: string
  readonly problem?: string
}

/**
 * Keeps the tap holding what the secrets say. `tick` runs every few seconds
 * in the throne that runs the loops: it reads the values again when a secret
 * changed (here or in another throne on this database), an hour has passed,
 * a session unmasked one, or 30 s after a read failed; and hands them over
 * when the tap's generation is not its own.
 */
export class NetworkSecretsSync {
  private generation = ""
  private revision: string | null = null
  private resolvedAt = 0
  private rules: ReadonlyArray<TapRule> = []
  private masks: ReadonlyArray<TapMask> = []
  /** What the tap was last handed, as text, to tell whether a read changed it. In memory only. */
  private handed = ""
  private problems: ReadonlyMap<string, string> = new Map()
  private running: Promise<void> | undefined
  /** The secrets each session unmasked, by its Claude Code session id. */
  private readonly unmasked = new Map<string, Set<string>>()

  constructor(
    private readonly secrets: AgentSecrets,
    private readonly tap: TapRules,
    private readonly now: () => number = Date.now,
    private readonly refreshMs = 3600_000,
    /** 30 s, not every tick: a failing read is not cached, and every read spends 1Password's quota. */
    private readonly retryMs = 30_000,
  ) {}

  /** The send rules, with why a secret could not be read. */
  async view(): Promise<ReadonlyArray<SendView>> {
    return (await this.secrets.entries())
      .filter((one) => one.send)
      .map((one) => ({
        name: one.name,
        host: one.send!.host,
        header: one.send!.header,
        ...(this.problems.has(one.name) ? { problem: this.problems.get(one.name)! } : {}),
      }))
  }

  /** A session sees `name` from now on: the tap stops masking it there. */
  async unmask(session: string, name: string): Promise<void> {
    const names = this.unmasked.get(session) ?? new Set<string>()
    names.add(name)
    this.unmasked.set(session, names)
    await this.changed()
  }

  /** The secrets a session unmasked. */
  unmaskedIn(session: string): ReadonlyArray<string> {
    return [...(this.unmasked.get(session) ?? [])]
  }

  /** What is masked, for the log (log/log.ts); undefined until the secrets were first read. */
  known(): ReadonlyArray<TapMask> | undefined {
    return this.resolvedAt === 0 ? undefined : this.masks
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

  /** Reads the secrets again when they are due: alone, what a throne without the tap does. */
  read(): Promise<void> {
    this.reading ??= this.readDue().finally(() => {
      this.reading = undefined
    })
    return this.reading
  }
  private reading: Promise<void> | undefined

  private async readDue(): Promise<void> {
    const kept = await this.secrets.revision()
    const every = this.problems.size > 0 ? this.retryMs : this.refreshMs
    if (kept !== this.revision || this.now() - this.resolvedAt >= every) {
      const entries = await this.secrets.entries()
      const got = await this.secrets.values(
        entries.map((one) => one.name),
        false,
        "the tap",
        false,
      )
      const rules: TapRule[] = []
      const problems = new Map<string, string>()
      for (const entry of entries) {
        const value = got.values[entry.name]
        if (value === undefined) problems.set(entry.name, got.missing[entry.name] ?? "unread")
        if (!entry.send) continue
        if (value === undefined || value === "" || /[\r\n\0]/.test(value)) {
          // The host is still decrypted, so its requests are answered with why, not sent without the key.
          rules.push({
            host: entry.send.host,
            header: entry.send.header,
            error:
              value === undefined
                ? (got.missing[entry.name] ?? "unread")
                : "it is empty or more than one line",
          })
          continue
        }
        // A function, so a $ in the key is the key's own, never a replacement pattern.
        rules.push({
          host: entry.send.host,
          header: entry.send.header,
          value: entry.send.template.replaceAll(placeholder, () => value),
        })
      }
      // One that cannot be read just now is still masked by the value it had.
      const had = this.masks.filter(({ name }) => problems.has(name))
      this.masks = [
        ...Object.entries(got.values).map(([name, value]) => ({ name, value })),
        ...had,
        // The login passwords served (agent-secrets.ts `login`).
        ...(await this.secrets.extraMasks()),
      ].filter(({ value }) => value.length >= maskMin)
      this.rules = rules
      this.problems = problems
      this.revision = kept
      this.resolvedAt = this.now()
    }
  }

  private async round(): Promise<void> {
    await this.read()
    const unmasked = Object.fromEntries(
      [...this.unmasked].map(([session, names]) => [session, [...names].sort()]),
    )
    // A new generation only when what the tap is to hold changed.
    const next = JSON.stringify([this.rules, this.masks, unmasked])
    if (next !== this.handed || this.generation === "") {
      this.handed = next
      this.generation = randomUUID()
    }
    const status = await this.tap.status()
    if (!status || status.generation === this.generation) return
    // An older tap takes no rules: with none to give, there is nothing to hand it.
    if (status.generation === undefined && this.rules.length === 0 && this.masks.length === 0)
      return
    await this.tap.push(this.generation, this.rules, this.masks, unmasked)
  }
}
