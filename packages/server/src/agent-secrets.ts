// Secrets for agents: what an agent, a bot's script or a job on this machine
// needs to call an API, kept by lasso and read through it, so nothing has to
// hold a 1Password token or spend 1Password's quota on every call.
//
// A secret has a name (an environment variable's, STRIPE_API_KEY), an
// optional note, and a value: one typed (kept in the database's `secrets`
// table as `agent-secret:<NAME>`, secrets.ts) or a reference (`op://…`,
// `env:NAME`) that lasso reads when it is asked for. The names and notes are
// kept in `kv` (`agent_secrets`); a reference is not a secret, so it is shown
// as written, a typed value never is.
//
// Reading goes through one cache in lasso's memory: a value read is served
// again for `ttlMs` (an hour), the same read in flight is shared, and when a
// read fails a value read before is served still (named as a problem), so a
// moment's failure of 1Password does not break every agent at once. Besides
// its named secrets, lasso reads any `op://` reference it is asked for the
// same way, cached, so a script that ran `op read` runs `lasso secret read`
// with nothing set up first. `env:` is read only for a named secret, since
// lasso's own environment holds its own keys.
//
// Values are served only on the local listener (main.ts): to whatever runs on
// this machine as the person, the same trust the `op` CLI has here. Never
// through Access, never to a bot's token, never as an MCP tool (a tool's
// answer is kept in a transcript), never logged. The person's own hooks
// decide anything stricter.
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
  /** The reference it is read from (`op://…`, `env:NAME`); absent for a typed value. */
  readonly reference?: string
  readonly updatedAt: string
}

/** A secret as an action answers it: whether it reads, never its value. */
export interface AgentSecretView extends AgentSecretEntry {
  readonly kind: "typed" | "reference"
  /** When lasso last read its value, if it has since it started. */
  readonly readAt?: string
  /** How often it was served since lasso started (cache hits included). */
  readonly served: number
  /** Why it could not be read when it last was. */
  readonly problem?: string
}

const kvKey = "agent_secrets"
const secretName = (name: string) => `agent-secret:${name}`
const isReference = (value: string) => value.startsWith("op://") || value.startsWith("env:")
/** An op:// reference lasso reads unnamed: vault, item, field, and an optional section. */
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
      entries: Array.isArray(parsed.entries) ? parsed.entries : [],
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
  /** Typed, or a reference; "" or absent keeps the saved one (a new secret needs one). */
  readonly value?: string
  /** "" clears it; absent keeps it. */
  readonly note?: string
}

/** What one read gave: the value, or why there is none. */
type Read = { readonly value: string } | { readonly problem: string }

interface Cached {
  readonly value: string
  readonly at: number
}

/** What a call asks for: named secrets, op:// references, or both. */
export interface ValuesRequest {
  readonly names?: ReadonlyArray<string>
  readonly references?: ReadonlyArray<string>
}

/** The values found, by what was asked; what could not be read, with why. */
export interface ValuesAnswer {
  readonly values: Record<string, string>
  readonly missing: Record<string, string>
}

export class AgentSecrets {
  private readonly cache = new Map<string, Cached>()
  private readonly reading = new Map<string, Promise<Read>>()
  private readonly problems = new Map<string, string>()
  private readonly served = new Map<string, number>()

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
      const key = `name:${entry.name}`
      const cached = this.cache.get(key)
      const problem = this.problems.get(key)
      return {
        ...entry,
        kind: entry.reference === undefined ? "typed" : "reference",
        served: this.served.get(key) ?? 0,
        ...(cached ? { readAt: new Date(cached.at).toISOString() } : {}),
        ...(problem === undefined ? {} : { problem }),
      }
    })
  }

  /** Adds a secret or changes one; refused whole when any part is wrong. */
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
      if (!current && value === "") throw new AgentSecretError("value is required for a new secret")
      if (value !== "" && isReference(value) && /\s/.test(value)) {
        throw new AgentSecretError("a reference is one word: op://vault/item/field or env:NAME")
      }
      const note = change.note === undefined ? current?.note : change.note.trim() || undefined
      const reference = value === "" ? current?.reference : isReference(value) ? value : undefined
      const entry: AgentSecretEntry = {
        name,
        ...(note === undefined ? {} : { note }),
        ...(reference === undefined ? {} : { reference }),
        updatedAt: new Date(this.now()).toISOString(),
      }
      if (value !== "") await writeSecret(this.db, secretName(name), value)
      await writeKept(
        this.db,
        current ? entries.map((one) => (one.name === name ? entry : one)) : [...entries, entry],
      )
      if (value !== "") this.forget(`name:${name}`)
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
      this.forget(`name:${name}`)
    })
  }

  /** Drops what lasso holds in memory: one secret's, or every one's. */
  forget(key?: string): void {
    if (key === undefined) {
      this.cache.clear()
      this.problems.clear()
      return
    }
    this.cache.delete(key)
    this.problems.delete(key)
  }

  /**
   * The values asked for. A name is a named secret; a reference is an
   * `op://` one, read whether or not a secret names it. `fresh` reads past
   * the cache (and refreshes it).
   */
  async values(request: ValuesRequest, fresh = false): Promise<ValuesAnswer> {
    const values: Record<string, string> = {}
    const missing: Record<string, string> = {}
    const asks: Array<[string, string, () => Promise<string>]> = []
    for (const name of new Set(request.names ?? [])) {
      asks.push([name, `name:${name}`, () => this.readNamed(name)])
    }
    for (const reference of new Set(request.references ?? [])) {
      if (!opReference.test(reference)) {
        missing[reference] =
          "lasso reads op://vault/item/field references; name a secret for anything else"
        continue
      }
      asks.push([reference, `ref:${reference}`, () => this.resolve(reference)])
    }
    await Promise.all(
      asks.map(async ([asked, key, read]) => {
        const got = await this.cached(key, read, fresh)
        if ("value" in got) values[asked] = got.value
        else missing[asked] = got.problem
      }),
    )
    return { values, missing }
  }

  private async readNamed(name: string): Promise<string> {
    const kept = await readSecret(this.db, secretName(name))
    if (kept === undefined) throw new AgentSecretError(`no secret ${name}`, 404)
    return isReference(kept) ? this.resolve(kept) : kept
  }

  private async cached(key: string, read: () => Promise<string>, fresh: boolean): Promise<Read> {
    const hit = this.cache.get(key)
    if (!fresh && hit && this.now() - hit.at < this.ttlMs) {
      this.count(key)
      return { value: hit.value }
    }
    let pending = this.reading.get(key)
    if (!pending) {
      pending = read()
        .then((value): Read => {
          this.cache.set(key, { value, at: this.now() })
          this.problems.delete(key)
          return { value }
        })
        .catch((error: unknown): Read => {
          // A reference's own message names it, never its value; anything else only that it failed.
          const why =
            error instanceof SecretError || error instanceof AgentSecretError
              ? error.message
              : "it could not be read"
          if (error instanceof AgentSecretError && error.status === 404) return { problem: why }
          const before = this.cache.get(key)
          if (before) {
            this.problems.set(key, `${why} (serving the value read before)`)
            return { value: before.value }
          }
          this.problems.set(key, why)
          return { problem: why }
        })
        .finally(() => this.reading.delete(key))
      this.reading.set(key, pending)
    }
    const got = await pending
    if ("value" in got) this.count(key)
    return got
  }

  private count(key: string): void {
    this.served.set(key, (this.served.get(key) ?? 0) + 1)
  }
}

/** A list of strings, or undefined when the value is anything else. */
const strings = (value: unknown): Array<string> | undefined =>
  Array.isArray(value) && value.every((one) => typeof one === "string") ? value : undefined

/**
 * `POST /api/secrets/values`, on the local listener only (main.ts): `{ names,
 * references, fresh }` in, `{ values, missing }` out. Not an action, so never
 * an MCP tool, whose answers are kept in transcripts.
 */
export async function serveSecretValues(
  request: Request,
  secrets: AgentSecrets,
): Promise<Response> {
  if (request.method !== "POST") return Response.json({ error: "POST only" }, { status: 405 })
  const body = (await request.json().catch(() => null)) as {
    names?: unknown
    references?: unknown
    fresh?: unknown
  } | null
  const names = body?.names === undefined ? [] : strings(body.names)
  const references = body?.references === undefined ? [] : strings(body.references)
  if (!body || !names || !references) {
    return Response.json(
      { error: "expected { names?: string[], references?: string[] }" },
      { status: 400 },
    )
  }
  if (names.length + references.length > 200) {
    return Response.json({ error: "at most 200 at once" }, { status: 400 })
  }
  const answer = await secrets.values({ names, references }, body.fresh === true)
  return Response.json(answer, {
    status:
      Object.keys(answer.missing).length > 0 && Object.keys(answer.values).length === 0 ? 404 : 200,
    headers: { "cache-control": "no-store" },
  })
}
