// Secrets for agents: what an agent, a bot's script or a job on this machine
// needs to call an API, kept by lasso itself and read through it. Lasso is
// where they live: a value is typed into lasso and kept there.
//
// A secret has a name (an environment variable's, STRIPE_API_KEY), an
// optional note, and its value, kept in the database's `secrets` table as
// `agent-secret:<NAME>` (secrets.ts). The names and notes are kept in `kv`
// (`agent_secrets`); a value is never listed.
//
// Optionally, and only when one is set up so, a secret's value is read from
// 1Password instead (`onePassword`, an op://vault/item/field reference, shown
// as written since it is not the secret). Such a read goes through one cache
// in lasso's memory: served again for `ttlMs` (an hour), shared while in
// flight, and when a read fails the value read before is served still (named
// as a problem), so a moment's failure of 1Password breaks no agent.
//
// Values are served only on the local listener (main.ts): to whatever runs on
// this machine as the person. Never through Access, never to a bot's token,
// never as an MCP tool (a tool's answer is kept in a transcript), never
// logged. The person's own hooks decide anything stricter.
import type { Db } from "@lasso/chat-server/pg"
import { randomUUID } from "node:crypto"
import { envNameRule } from "./fnox.ts"
import { readSecret, resolveRef, SecretError, writeSecret } from "./secrets.ts"

export class AgentSecretError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

/** A secret as kept: never its value. */
export interface AgentSecretEntry {
  readonly name: string
  readonly note?: string
  /** The 1Password reference its value is read from; absent when lasso keeps the value. */
  readonly onePassword?: string
  readonly updatedAt: string
}

/** A secret as an action answers it: how it has been used, never its value. */
export interface AgentSecretView extends AgentSecretEntry {
  /** When lasso last served it, if it has since it started. */
  readonly readAt?: string
  /** How often it was served since lasso started. */
  readonly served: number
  /** Why 1Password could not give it when lasso last asked. */
  readonly problem?: string
}

const kvKey = "agent_secrets"
const secretName = (name: string) => `agent-secret:${name}`
/** vault, item, field, and an optional section. */
export const opReference = /^op:\/\/[^/\s]+\/[^/\s]+(\/[^/\s]+){1,2}(\?[^\s]*)?$/

interface Kept {
  readonly revision: string
  readonly entries: ReadonlyArray<AgentSecretEntry>
}

const readKept = async (db: Db): Promise<Kept> => {
  const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", kvKey)
  try {
    const parsed = row ? (JSON.parse(row.value) as Partial<Kept>) : {}
    return {
      revision: typeof parsed.revision === "string" ? parsed.revision : "",
      entries: Array.isArray(parsed.entries)
        ? parsed.entries.map(({ name, note, onePassword, updatedAt }) => ({
            name,
            ...(note === undefined ? {} : { note }),
            ...(onePassword === undefined ? {} : { onePassword }),
            updatedAt,
          }))
        : [],
    }
  } catch {
    return { revision: "", entries: [] }
  }
}

const writeKept = (db: Db, entries: ReadonlyArray<AgentSecretEntry>) =>
  db.run(
    "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    kvKey,
    JSON.stringify({ revision: randomUUID(), entries } satisfies Kept),
  )

export interface SecretChange {
  readonly name: string
  /** The value, kept in lasso; "" or absent keeps the saved one. */
  readonly value?: string
  /** Read the value from 1Password at this op:// reference instead; "" stops that. */
  readonly onePassword?: string
  /** "" clears it; absent keeps it. */
  readonly note?: string
}

/** The values found, by name; what could not be served, with why. */
export interface ValuesAnswer {
  readonly values: Record<string, string>
  readonly missing: Record<string, string>
}

type Read = { readonly value: string } | { readonly problem: string }

export class AgentSecrets {
  private readonly served = new Map<string, number>()
  private readonly readAt = new Map<string, number>()
  /** 1Password's answers, by reference. */
  private readonly cache = new Map<string, { readonly value: string; readonly at: number }>()
  private readonly reading = new Map<string, Promise<Read>>()
  private readonly problems = new Map<string, string>()

  constructor(
    private readonly db: Db,
    private readonly resolve: (reference: string) => Promise<string> = resolveRef,
    private readonly now: () => number = Date.now,
    /** An hour, as the op wrapper on titan caches. */
    private readonly ttlMs = 3600_000,
  ) {}

  async list(): Promise<ReadonlyArray<AgentSecretView>> {
    const { entries } = await readKept(this.db)
    return entries.map((entry) => {
      const at = this.readAt.get(entry.name)
      const problem = entry.onePassword ? this.problems.get(entry.onePassword) : undefined
      return {
        ...entry,
        served: this.served.get(entry.name) ?? 0,
        ...(at === undefined ? {} : { readAt: new Date(at).toISOString() }),
        ...(problem === undefined ? {} : { problem }),
      }
    })
  }

  /**
   * Adds a secret or changes one; refused whole when any part is wrong. A
   * value given keeps it in lasso (and stops reading it from 1Password); a
   * 1Password reference given drops the value lasso kept.
   */
  set(change: SecretChange): Promise<AgentSecretEntry> {
    return this.db.tx(async () => {
      const name = change.name.trim()
      if (!envNameRule.test(name)) {
        throw new AgentSecretError(
          `${JSON.stringify(name)} is not a name: letters, digits and _, as an environment variable's`,
        )
      }
      const { entries } = await readKept(this.db)
      const current = entries.find((one) => one.name === name)
      // Kept as typed but for the ends: a pasted newline is not the key's own.
      const value = (change.value ?? "").replace(/^\s+|\s+$/g, "")
      const reference = change.onePassword?.trim()
      if (value !== "" && reference) {
        throw new AgentSecretError("give a value or a 1Password reference, not both")
      }
      if (reference && !opReference.test(reference)) {
        throw new AgentSecretError("a 1Password reference reads op://vault/item/field")
      }
      const onePassword =
        value !== ""
          ? undefined
          : reference === undefined
            ? current?.onePassword
            : reference || undefined
      const keptBefore = current !== undefined && current.onePassword === undefined
      if (onePassword === undefined && value === "" && !keptBefore) {
        throw new AgentSecretError(
          current ? "give a value to keep in lasso" : "value is required for a new secret",
        )
      }
      const note = change.note === undefined ? current?.note : change.note.trim() || undefined
      const entry: AgentSecretEntry = {
        name,
        ...(note === undefined ? {} : { note }),
        ...(onePassword === undefined ? {} : { onePassword }),
        updatedAt: new Date(this.now()).toISOString(),
      }
      if (value !== "") await writeSecret(this.db, secretName(name), value)
      else if (onePassword !== undefined && keptBefore) {
        await writeSecret(this.db, secretName(name), "")
      }
      await writeKept(
        this.db,
        current ? entries.map((one) => (one.name === name ? entry : one)) : [...entries, entry],
      )
      return entry
    })
  }

  remove(name: string): Promise<void> {
    return this.db.tx(async () => {
      const { entries } = await readKept(this.db)
      if (!entries.some((one) => one.name === name)) {
        throw new AgentSecretError(`no secret ${name}`, 404)
      }
      await writeSecret(this.db, secretName(name), "")
      await writeKept(
        this.db,
        entries.filter((one) => one.name !== name),
      )
      this.served.delete(name)
      this.readAt.delete(name)
    })
  }

  /** The values of the secrets named. `fresh` asks 1Password past the cache. */
  async values(names: ReadonlyArray<string>, fresh = false): Promise<ValuesAnswer> {
    const values: Record<string, string> = {}
    const missing: Record<string, string> = {}
    const { entries } = await readKept(this.db)
    await Promise.all(
      [...new Set(names)].map(async (name) => {
        const entry = entries.find((one) => one.name === name)
        const got: Read = !entry
          ? { problem: `no secret ${name}` }
          : entry.onePassword
            ? await this.fromOnePassword(entry.onePassword, fresh)
            : await this.kept(name)
        if ("problem" in got) {
          missing[name] = got.problem
          return
        }
        values[name] = got.value
        this.served.set(name, (this.served.get(name) ?? 0) + 1)
        this.readAt.set(name, this.now())
      }),
    )
    return { values, missing }
  }

  private async kept(name: string): Promise<Read> {
    const value = await readSecret(this.db, secretName(name))
    return value ? { value } : { problem: `no secret ${name}` }
  }

  private async fromOnePassword(reference: string, fresh: boolean): Promise<Read> {
    const hit = this.cache.get(reference)
    if (!fresh && hit && this.now() - hit.at < this.ttlMs) return { value: hit.value }
    let pending = this.reading.get(reference)
    if (!pending) {
      pending = this.resolve(reference)
        .then((value): Read => {
          this.cache.set(reference, { value, at: this.now() })
          this.problems.delete(reference)
          return { value }
        })
        .catch((error: unknown): Read => {
          // 1Password's own message names the reference, never a value.
          const why = error instanceof SecretError ? error.message : "1Password could not read it"
          const before = this.cache.get(reference)
          if (before) {
            this.problems.set(reference, `${why} (serving the value read before)`)
            return { value: before.value }
          }
          this.problems.set(reference, why)
          return { problem: why }
        })
        .finally(() => this.reading.delete(reference))
      this.reading.set(reference, pending)
    }
    return pending
  }
}

/** A list of strings, or undefined when the value is anything else. */
const strings = (value: unknown): Array<string> | undefined =>
  Array.isArray(value) && value.every((one) => typeof one === "string") ? value : undefined

/**
 * `POST /api/secrets/values`, on the local listener only (main.ts): `{ names,
 * fresh }` in, `{ values, missing }` out. Not an action, so never an MCP tool,
 * whose answers are kept in transcripts.
 */
export async function serveSecretValues(
  request: Request,
  secrets: AgentSecrets,
): Promise<Response> {
  if (request.method !== "POST") return Response.json({ error: "POST only" }, { status: 405 })
  const body = (await request.json().catch(() => null)) as {
    names?: unknown
    fresh?: unknown
  } | null
  const names = strings(body?.names)
  if (!names) return Response.json({ error: "expected { names: string[] }" }, { status: 400 })
  if (names.length > 200) return Response.json({ error: "at most 200 at once" }, { status: 400 })
  const answer = await secrets.values(names, body?.fresh === true)
  return Response.json(answer, {
    status:
      Object.keys(answer.missing).length > 0 && Object.keys(answer.values).length === 0 ? 404 : 200,
    headers: { "cache-control": "no-store" },
  })
}
