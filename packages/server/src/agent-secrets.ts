// Secrets for agents: what an agent, a bot's script or a job on this machine
// needs to call an API, kept by lasso itself and read through it. Lasso is
// where they live: a value is typed into lasso and kept there.
//
// A secret has a name (an environment variable's, STRIPE_API_KEY), an
// optional note, and its value, kept in the database's `secrets` table as
// `agent-secret:<NAME>` (secrets.ts). The names and notes are kept in `kv`
// (`agent_secrets`); a value is never listed.
//
// Optionally, when the value given is an op://vault/item/field reference,
// lasso reads it from 1Password instead (`onePassword`, shown as written
// since it is not the secret). Such a read goes through one cache
// in lasso's memory: served again for `ttlMs` (an hour), shared while in
// flight, and when a read fails the value read before is served still (named
// as a problem), so a moment's failure of 1Password breaks no agent.
//
// A kept value is sealed (AES-256-GCM, the key file alerts use) before it is
// written, so a database dump holds no secret in the clear. A value written
// before sealing is sealed the next time lasso reads it, or by `reseal()`.
//
// Values are served only on the local listener (main.ts), and only to a
// caller holding a token lasso minted (`SecretCallers`): each agent lasso
// starts gets its own as LASSO_SECRETS_TOKEN, the person's shell reads one
// from lasso's state folder. A bot gets none. Every value served is written to
// `secret_reads` with who asked, so Settings shows who last read it. Never
// through Access, never as an MCP tool (a tool's answer is kept in a
// transcript), never logged.
import type { Db } from "@lasso/chat-server/pg"
import { createHash, randomBytes, randomUUID } from "node:crypto"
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
  /** When lasso last served it. */
  readonly readAt?: string
  /** Who lasso last served it to: an agent's title, a job's name, "your shell". */
  readonly readBy?: string
  /** How often lasso has served it (the read log keeps 90 days). */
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
  /**
   * The value, kept in lasso, or an op://vault/item/field reference lasso
   * reads from 1Password; "" or absent keeps the saved one.
   */
  readonly value?: string
  /** "" clears it; absent keeps it. */
  readonly note?: string
}

/** The values found, by name; what could not be served, with why. */
export interface ValuesAnswer {
  readonly values: Record<string, string>
  readonly missing: Record<string, string>
}

type Read = { readonly value: string } | { readonly problem: string }

/** Seals a value before it is written and opens it after (alerts.ts `Sealer`). */
export interface Seal {
  seal(plain: string): string
  open(sealed: string): string
}

/** A kept value as written: sealed, so its prefix says it is. */
const sealedPrefix = "sealed:"

/** How long the read log keeps a read. */
const readsKeptMs = 90 * 24 * 3600_000

export class AgentSecrets {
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
    /** Absent only in tests that look at the table itself. */
    private readonly sealer?: Seal,
  ) {}

  async list(): Promise<ReadonlyArray<AgentSecretView>> {
    const { entries } = await readKept(this.db)
    const reads = await this.db.all<{ name: string; served: number; at: number; reader: string }>(
      `SELECT name, count(*)::int AS served, max(at) AS at,
         (array_agg(reader ORDER BY at DESC, seq DESC))[1] AS reader
       FROM secret_reads GROUP BY name`,
    )
    const byName = new Map(reads.map((one) => [one.name, one]))
    return entries.map((entry) => {
      const read = byName.get(entry.name)
      const problem = entry.onePassword ? this.problems.get(entry.onePassword) : undefined
      return {
        ...entry,
        served: read?.served ?? 0,
        ...(read === undefined
          ? {}
          : { readAt: new Date(Number(read.at)).toISOString(), readBy: read.reader }),
        ...(problem === undefined ? {} : { problem }),
      }
    })
  }

  /** Seals every value still kept in the clear; answers how many it sealed. */
  async reseal(): Promise<number> {
    if (!this.sealer) return 0
    const rows = await this.db.all<{ name: string; value: string }>(
      "SELECT name, value FROM secrets WHERE name LIKE 'agent-secret:%'",
    )
    let sealed = 0
    for (const row of rows) {
      if (row.value.startsWith(sealedPrefix)) continue
      await writeSecret(this.db, row.name, this.sealed(row.value))
      sealed++
    }
    return sealed
  }

  private sealed(plain: string): string {
    return this.sealer ? `${sealedPrefix}${this.sealer.seal(plain)}` : plain
  }

  /**
   * Adds a secret or changes one; refused whole when any part is wrong. A
   * value given is kept in lasso, unless it is an op:// reference, which is
   * read from 1Password from then on (and the value lasso kept is dropped).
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
      const given = (change.value ?? "").replace(/^\s+|\s+$/g, "")
      const isReference = given.startsWith("op://")
      if (isReference && !opReference.test(given)) {
        throw new AgentSecretError("a 1Password reference reads op://vault/item/field")
      }
      if (!current && given === "") throw new AgentSecretError("value is required for a new secret")
      const onePassword = given === "" ? current?.onePassword : isReference ? given : undefined
      const value = isReference ? "" : given
      const keptBefore = current !== undefined && current.onePassword === undefined
      const note = change.note === undefined ? current?.note : change.note.trim() || undefined
      const entry: AgentSecretEntry = {
        name,
        ...(note === undefined ? {} : { note }),
        ...(onePassword === undefined ? {} : { onePassword }),
        updatedAt: new Date(this.now()).toISOString(),
      }
      if (value !== "") await writeSecret(this.db, secretName(name), this.sealed(value))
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
      await this.db.run("DELETE FROM secret_reads WHERE name = ?", name)
    })
  }

  /**
   * The values of the secrets named, for `by` (who asked, as the read log
   * names them). `fresh` asks 1Password past the cache.
   */
  async values(names: ReadonlyArray<string>, fresh = false, by = "lasso"): Promise<ValuesAnswer> {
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
      }),
    )
    const at = this.now()
    for (const name of Object.keys(values)) {
      await this.db.run(
        "INSERT INTO secret_reads (name, reader, at) VALUES (?, ?, ?)",
        name,
        by.slice(0, 200),
        at,
      )
    }
    await this.db.run("DELETE FROM secret_reads WHERE at < ?", at - readsKeptMs)
    return { values, missing }
  }

  private async kept(name: string): Promise<Read> {
    const stored = await readSecret(this.db, secretName(name))
    if (!stored) return { problem: `no secret ${name}` }
    if (!stored.startsWith(sealedPrefix)) {
      // Written before lasso sealed them: sealed now, served as it was.
      if (this.sealer) await writeSecret(this.db, secretName(name), this.sealed(stored))
      return { value: stored }
    }
    if (!this.sealer) return { problem: `${name} is sealed and lasso has no key to open it` }
    try {
      return { value: this.sealer.open(stored.slice(sealedPrefix.length)) }
    } catch {
      return { problem: `${name} is sealed with a key lasso no longer has` }
    }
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

/** Who the person's own shell is in the read log. */
export const shellCaller = "your shell"
/** The file in lasso's state folder that holds the shell's token, 0600. */
export const shellTokenFile = "secrets-cli.token"

/** What a token is kept as: its hash, never the token. */
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex")

/**
 * Who may read values: each caller holds a token lasso minted, kept only as
 * its hash with the caller's name (`secret_callers`). Agents lasso starts get
 * one each (LASSO_SECRETS_TOKEN); the person's shell gets one in lasso's state
 * folder; bots get none.
 */
export class SecretCallers {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  /** A new token for `label` (an agent's title, "your shell"). */
  async mint(label: string): Promise<string> {
    const token = `lst_${randomBytes(32).toString("base64url")}`
    await this.db.run(
      "INSERT INTO secret_callers (hash, label, created_at) VALUES (?, ?, ?)",
      tokenHash(token),
      label.slice(0, 200) || "an agent",
      this.now(),
    )
    return token
  }

  /** Who holds `token`, or undefined for a token lasso never minted (or took back). */
  async who(token: string): Promise<string | undefined> {
    if (!token.startsWith("lst_")) return undefined
    const row = await this.db.get<{ label: string }>(
      "UPDATE secret_callers SET used_at = ? WHERE hash = ? RETURNING label",
      this.now(),
      tokenHash(token),
    )
    return row?.label
  }

  /** Takes back the tokens of callers named `label`. */
  async revoke(label: string): Promise<void> {
    await this.db.run("DELETE FROM secret_callers WHERE label = ?", label)
  }
}

/** The token in `authorization: Bearer …`, or "". */
const bearer = (request: Request): string => {
  const header = request.headers.get("authorization") ?? ""
  return header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : ""
}

/** A list of strings, or undefined when the value is anything else. */
const strings = (value: unknown): Array<string> | undefined =>
  Array.isArray(value) && value.every((one) => typeof one === "string") ? value : undefined

/**
 * `POST /api/secrets/values`, on the local listener only (main.ts), for a
 * caller with a token lasso minted (`authorization: Bearer lst_…`): `{ names,
 * fresh }` in, `{ values, missing }` out. Not an action, so never an MCP tool,
 * whose answers are kept in transcripts.
 */
export async function serveSecretValues(
  request: Request,
  secrets: AgentSecrets,
  callers: SecretCallers,
): Promise<Response> {
  if (request.method !== "POST") return Response.json({ error: "POST only" }, { status: 405 })
  const caller = await callers.who(bearer(request))
  if (caller === undefined) {
    return Response.json(
      {
        error:
          "lasso serves secrets only to the agents it starts (LASSO_SECRETS_TOKEN) and to your shell on this machine; a bot gets none",
      },
      { status: 401, headers: { "cache-control": "no-store" } },
    )
  }
  const body = (await request.json().catch(() => null)) as {
    names?: unknown
    fresh?: unknown
  } | null
  const names = strings(body?.names)
  if (!names) return Response.json({ error: "expected { names: string[] }" }, { status: 400 })
  if (names.length > 200) return Response.json({ error: "at most 200 at once" }, { status: 400 })
  const answer = await secrets.values(names, body?.fresh === true, caller)
  return Response.json(answer, {
    status:
      Object.keys(answer.missing).length > 0 && Object.keys(answer.values).length === 0 ? 404 : 200,
    headers: { "cache-control": "no-store" },
  })
}
