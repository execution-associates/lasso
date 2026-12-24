// Secrets: every key an agent, a bot, a job or a script needs, kept by
// throne and read through it. One kind: a secret has a name (an environment
// variable's, STRIPE_API_KEY), an optional note, its value, and optionally a
// host it is sent to as a header (`send`, by the tap: network-secrets.ts).
//
// The value is kept in the database's `secrets` table as
// `agent-secret:<NAME>` (secrets.ts), sealed (AES-256-GCM, the key file
// alerts use) so a database dump holds none in the clear; or it is an
// op://vault/item/field reference throne reads from 1Password (`onePassword`),
// cached an hour in memory, shared in flight, the last good value served
// when a read fails. The names, notes and send rules are kept in `kv`
// (`agent_secrets`); a value is never listed, logged or put in another table.
//
// Who may read a value: everything that reaches throne is trusted (its own
// agents and bots, on any machine, the person's shell, claude.ai), so the
// guard is not who asks but where a value ends up. It is masked: throne's
// tap replaces every value with ⟨secret NAME⟩ in what a session sends its
// model, and read_secret answers ⟨secret NAME⟩ unless asked to reveal it.
// Every value served is written to `secret_reads` with who asked.
//
// Linked vaults (secret-links.ts) add the secrets a vault holds, served as
// these are: a linked one is changed and removed in its vault, and a name
// throne keeps itself wins over a linked one. Their logins are read with
// `login`, a password masked by the tap once it was served.
import type { Db } from "@throne/chat-server/pg"
import { randomUUID } from "node:crypto"
import { envNameRule } from "./fnox.ts"
import { ruleProblem } from "./network-secrets.ts"
import {
  fieldPaths,
  readOnePasswordItem,
  readSecret,
  resolveRef,
  SecretError,
  writeSecret,
  type OnePasswordItem,
} from "./secrets.ts"
import type { LinkedEntry, SecretLinks } from "./secret-links.ts"
import { headerOf } from "@throne/protocol"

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
  /** The 1Password reference its value is read from; absent when throne keeps the value. */
  readonly onePassword?: string
  /** A host the tap sends it to, as a header, on every request a session makes there. */
  readonly send?: SendRule
  readonly updatedAt: string
  /** Served from a linked vault (secret-links.ts): changed and removed there. */
  readonly linked?: { readonly link: string; readonly vault: string; readonly item: string }
}

/** Where the tap sends a secret: one host, one header, `{secret}` where it goes. */
export interface SendRule {
  readonly host: string
  readonly header: string
  readonly template: string
}

/** A secret as an action answers it: how it has been used, never its value. */
export interface AgentSecretView extends AgentSecretEntry {
  /** When throne last served it. */
  readonly readAt?: string
  /** Who throne last served it to: an agent's title, a job's name, "your shell". */
  readonly readBy?: string
  /** How often throne has served it (the read log keeps 90 days). */
  readonly served: number
  /** Why 1Password could not give it when throne last asked. */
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
        ? parsed.entries.map(({ name, note, onePassword, send, updatedAt }) => ({
            name,
            ...(note === undefined ? {} : { note }),
            ...(onePassword === undefined ? {} : { onePassword }),
            ...(send === undefined ? {} : { send }),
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
   * The value, kept in throne, or an op://vault/item/field reference throne
   * reads from 1Password; "" or absent keeps the saved one.
   */
  readonly value?: string
  /** "" clears it; absent keeps it. */
  readonly note?: string
  /** Where the tap sends it; null stops that; absent keeps it. */
  readonly send?: { host: string; header: string; template?: string } | null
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

/** One change to the list at a time: each reads it whole and writes it back. */
const lockKept = (db: Db) =>
  db.get("SELECT pg_advisory_xact_lock(hashtextextended('agent_secrets', 0))")

export class AgentSecrets {
  /** Linked vaults, when throne has any provider (`useLinks`). */
  private links: SecretLinks | undefined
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
    /** A whole 1Password item, for the references to it read together. */
    private readonly readItem: (
      vault: string,
      item: string,
    ) => Promise<OnePasswordItem> = readOnePasswordItem,
  ) {}

  /** Serve linked vaults' secrets too. */
  useLinks(links: SecretLinks): void {
    this.links = links
  }

  linked(): SecretLinks | undefined {
    return this.links
  }

  /** The linked secrets throne serves: not those a name throne keeps itself hides. */
  private async linkedEntries(
    kept: ReadonlyArray<AgentSecretEntry>,
  ): Promise<ReadonlyArray<LinkedEntry>> {
    if (!this.links) return []
    const own = new Set(kept.map((one) => one.name))
    return (await this.links.entries()).map((entry) =>
      entry.problem === undefined && own.has(entry.name)
        ? { ...entry, problem: `throne keeps its own ${entry.name}, which is served instead` }
        : entry,
    )
  }

  private async linkedOne(name: string): Promise<LinkedEntry | undefined> {
    const { entries } = await readKept(this.db)
    if (entries.some((one) => one.name === name)) return undefined
    return (await this.linkedEntries(entries)).find(
      (one) => one.name === name && one.problem === undefined,
    )
  }

  private async linkedAsEntries(
    kept: ReadonlyArray<AgentSecretEntry>,
    withProblems: boolean,
  ): Promise<Array<AgentSecretEntry & { problem?: string }>> {
    if (!this.links) return []
    const synced = new Map((await this.links.list()).map((one) => [one.id, one]))
    return (await this.linkedEntries(kept))
      .filter((one) => withProblems || one.problem === undefined)
      .map((one) => {
        const link = synced.get(one.link)
        return {
          name: one.name,
          ...(one.note === undefined ? {} : { note: one.note }),
          onePassword: one.reference,
          ...(one.send === undefined ? {} : { send: one.send }),
          updatedAt: link?.syncedAt ?? new Date(0).toISOString(),
          linked: { link: one.link, vault: link?.vaultName ?? one.vault, item: one.itemTitle },
          ...(one.problem === undefined ? {} : { problem: one.problem }),
        }
      })
  }

  async list(): Promise<ReadonlyArray<AgentSecretView>> {
    const { entries: own } = await readKept(this.db)
    const entries = [...own, ...(await this.linkedAsEntries(own, true))]
    const reads = await this.db.all<{ name: string; served: number; at: number; reader: string }>(
      `SELECT name, count(*)::int AS served, max(at) AS at,
         (array_agg(reader ORDER BY at DESC, seq DESC))[1] AS reader
       FROM secret_reads GROUP BY name`,
    )
    const byName = new Map(reads.map((one) => [one.name, one]))
    return entries.map((entry) => {
      const read = byName.get(entry.name)
      const problem =
        "problem" in entry && typeof entry.problem === "string"
          ? entry.problem
          : entry.onePassword
            ? this.problems.get(entry.onePassword)
            : undefined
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
   * value given is kept in throne, unless it is an op:// reference, which is
   * read from 1Password from then on (and the value throne kept is dropped).
   */
  async set(change: SecretChange): Promise<AgentSecretEntry> {
    // A linked one is written in its vault, outside any transaction: a retried
    // transaction must never write to 1Password twice, nor hold a lock across `op`.
    const linked = await this.linkedOne(change.name.trim())
    if (linked) return this.setLinked(linked, change, (await readKept(this.db)).entries)
    return this.db.tx(async () => {
      await lockKept(this.db)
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
      const send = change.send === undefined ? current?.send : sendRule(change.send)
      if (send) await this.refuseClash(name, send, entries)
      const entry: AgentSecretEntry = {
        name,
        ...(note === undefined ? {} : { note }),
        ...(onePassword === undefined ? {} : { onePassword }),
        ...(send ? { send } : {}),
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

  /** No two secrets are sent to one host as one header. */
  private async refuseClash(
    name: string,
    send: SendRule,
    kept: ReadonlyArray<AgentSecretEntry>,
  ): Promise<void> {
    const every = [...kept, ...(await this.linkedAsEntries(kept, false))]
    const clash = every.find(
      (one) =>
        one.name !== name &&
        one.send?.host === send.host &&
        one.send.header.toLowerCase() === send.header.toLowerCase(),
    )
    if (clash) {
      throw new AgentSecretError(`${clash.name} is already sent to ${send.host} as ${send.header}`)
    }
  }

  /** A linked secret changed: its value in its vault, its note and send rule in throne. */
  private async setLinked(
    linked: LinkedEntry,
    change: SecretChange,
    kept: ReadonlyArray<AgentSecretEntry>,
  ): Promise<AgentSecretEntry> {
    const given = (change.value ?? "").replace(/^\s+|\s+$/g, "")
    if (given.startsWith("op://")) {
      throw new AgentSecretError(
        `${linked.name} is served from ${linked.itemTitle}; it cannot be pointed at another reference`,
      )
    }
    const note = change.note === undefined ? linked.note : change.note.trim() || undefined
    const send = change.send === undefined ? linked.send : sendRule(change.send)
    if (send) await this.refuseClash(linked.name, send, kept)
    const links = this.links!
    if (given !== "") {
      try {
        await links.setValue(linked, given)
      } catch (error) {
        throw new AgentSecretError(error instanceof Error ? error.message : String(error), 502)
      }
    }
    await links.setMeta(linked.name, {
      ...(note === undefined ? {} : { note }),
      ...(send ? { send } : {}),
    })
    return {
      name: linked.name,
      ...(note === undefined ? {} : { note }),
      onePassword: linked.reference,
      ...(send ? { send } : {}),
      updatedAt: new Date(this.now()).toISOString(),
      linked: { link: linked.link, vault: linked.vault, item: linked.itemTitle },
    }
  }

  async remove(name: string): Promise<void> {
    const linked = await this.linkedOne(name)
    if (linked) {
      // Deleted in its vault: removing a linked secret in throne is removing it there.
      try {
        await this.links!.deleteField(linked)
      } catch (error) {
        throw new AgentSecretError(error instanceof Error ? error.message : String(error), 502)
      }
      await this.db.run("DELETE FROM secret_reads WHERE name = ?", name)
      return
    }
    return this.db.tx(async () => {
      await lockKept(this.db)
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

  /** Every secret served, linked ones included, send rules included: never a value. */
  async entries(): Promise<ReadonlyArray<AgentSecretEntry>> {
    const { entries } = await readKept(this.db)
    return [...entries, ...(await this.linkedAsEntries(entries, false))]
  }

  /** Changes with every save, here or in another throne on this database, and every sync that changed a vault. */
  async revision(): Promise<string> {
    const kept = (await readKept(this.db)).revision
    const linked = this.links ? await this.links.revision() : ""
    return `${kept}:${linked}`
  }

  /**
   * Values the tap masks beyond the secrets: the passwords of the logins
   * revealed, kept in the database (as `link:item`, never a value), so every
   * throne and every restart masks them.
   */
  async extraMasks(): Promise<ReadonlyArray<{ name: string; value: string }>> {
    return this.links ? this.links.servedPasswords() : []
  }

  /**
   * Unlinks a vault. The secrets it served stay served, as references throne
   * keeps (op://vault/item/field, by ids), with their notes and send rules:
   * unlinking never silently takes a key away from what reads it.
   */
  async unlink(id: string): Promise<ReadonlyArray<string>> {
    if (!this.links) throw new AgentSecretError("throne links no vault", 404)
    const served = await this.links.unlink(id)
    if (served.length === 0) return []
    return this.db.tx(async () => {
      await lockKept(this.db)
      const { entries } = await readKept(this.db)
      const taken = new Set(entries.map((one) => one.name))
      const at = new Date(this.now()).toISOString()
      const kept = served
        .filter((one) => !taken.has(one.name))
        .map((one) => ({
          name: one.name,
          note: one.note ?? `from 1Password: ${one.itemTitle}`,
          onePassword: one.reference,
          ...(one.send === undefined ? {} : { send: one.send }),
          updatedAt: at,
        }))
      if (kept.length > 0) await writeKept(this.db, [...entries, ...kept])
      return kept.map((one) => one.name)
    })
  }

  /**
   * One login a linked vault serves, for `by`. The password only when
   * `reveal`; the one-time code when `otp` (computed by throne, never read).
   */
  async login(
    link: string,
    item: string,
    options: { reveal?: boolean; otp?: boolean; by?: string },
  ): Promise<{
    username?: string
    password?: string
    otp?: { code: string; secondsLeft: number }
  }> {
    if (!this.links) throw new AgentSecretError("throne links no vault", 404)
    const login = (await this.links.logins()).find((one) => one.link === link && one.id === item)
    if (!login) throw new AgentSecretError(`no login ${item}`, 404)
    let got
    try {
      got = await this.links.login(link, item)
    } catch (error) {
      throw new AgentSecretError(error instanceof Error ? error.message : String(error), 502)
    }
    const name = `login:${login.title}`
    if (options.reveal || options.otp) {
      await this.db.run(
        "INSERT INTO secret_reads (name, reader, at) VALUES (?, ?, ?)",
        name,
        (options.by ?? "throne").slice(0, 200),
        this.now(),
      )
    }
    // Masked from now on: the tap is handed it before this answers (the action's `changed`).
    if (options.reveal && got.password !== undefined) await this.links.markServed(link, item)
    return {
      ...(got.username === undefined ? {} : { username: got.username }),
      ...(got.password === undefined
        ? {}
        : { password: options.reveal ? got.password : `⟨secret ${name}⟩` }),
      ...(options.otp && got.otp ? { otp: got.otp } : {}),
    }
  }

  /**
   * Drops the references throne keeps that a keys link now serves under the
   * same name (a one-time import becoming a link): what reads them reads the
   * same value, from the link. Answers the names it dropped.
   */
  async adoptLinked(): Promise<ReadonlyArray<string>> {
    if (!this.links) return []
    const linked = (await this.links.entries()).filter((one) => one.problem === undefined)
    if (linked.length === 0) return []
    return this.db.tx(async () => {
      await lockKept(this.db)
      const { entries } = await readKept(this.db)
      const views = await this.links!.list()
      const byName = new Map(linked.map((one) => [one.name, one]))
      const dropped: string[] = []
      const keep = entries.filter((entry) => {
        const link = byName.get(entry.name)
        if (!link || !entry.onePassword) return true
        const parts = /^op:\/\/([^/]+)\/([^/]+)\/([^?]+)$/.exec(entry.onePassword)
        const view = views.find((one) => one.id === link.link)
        if (!parts || !view) return true
        const [, vault, item, field] = parts as unknown as [string, string, string, string]
        const sameVault = vault === view.vault || vault === view.vaultName
        const sameField =
          field === link.field || field === entry.name.slice((view.prefix ?? "").length)
        if (!sameVault || item !== link.item || !sameField) return true
        dropped.push(entry.name)
        return false
      })
      if (dropped.length === 0) return []
      for (const name of dropped) {
        const entry = entries.find((one) => one.name === name)!
        if (entry.note !== undefined || entry.send !== undefined) {
          await this.links!.setMeta(name, {
            ...(entry.note === undefined ? {} : { note: entry.note }),
            ...(entry.send === undefined ? {} : { send: entry.send }),
          })
        }
      }
      await writeKept(this.db, keep)
      return dropped
    })
  }

  /**
   * The values of the secrets named, for `by` (who asked, as the read log
   * names them). `fresh` asks 1Password past the cache. `logged` false: for
   * throne's own use that hands a value to no one (the tap's masks).
   */
  async values(
    names: ReadonlyArray<string>,
    fresh = false,
    by = "throne",
    logged = true,
  ): Promise<ValuesAnswer> {
    const values: Record<string, string> = {}
    const missing: Record<string, string> = {}
    const { entries } = await readKept(this.db)
    const linked = await this.linkedEntries(entries)
    const wanted = new Set(names)
    // A fresh read asks for each reference itself, past every cache.
    if (!fresh) {
      await this.readTogether(
        entries.flatMap((one) =>
          wanted.has(one.name) && one.onePassword ? [one.onePassword] : [],
        ),
      )
    }
    await Promise.all(
      [...new Set(names)].map(async (name) => {
        const entry = entries.find((one) => one.name === name)
        const link = entry
          ? undefined
          : linked.find((one) => one.name === name && one.problem === undefined)
        const got: Read = link
          ? await this.fromLink(link, fresh)
          : !entry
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
    if (!logged) return { values, missing }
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

  private async fromLink(entry: LinkedEntry, fresh: boolean): Promise<Read> {
    try {
      return { value: await this.links!.value(entry, fresh) }
    } catch (error) {
      if (fresh) {
        // As for a reference: the value read before, when the vault cannot answer now.
        try {
          return { value: await this.links!.value(entry, false) }
        } catch {}
      }
      return { problem: error instanceof Error ? error.message : "the vault could not give it" }
    }
  }

  private async kept(name: string): Promise<Read> {
    const stored = await readSecret(this.db, secretName(name))
    if (!stored) return { problem: `no secret ${name}` }
    if (!stored.startsWith(sealedPrefix)) {
      // Written before throne sealed them: sealed now, served as it was.
      if (this.sealer) await writeSecret(this.db, secretName(name), this.sealed(stored))
      return { value: stored }
    }
    if (!this.sealer) return { problem: `${name} is sealed and throne has no key to open it` }
    try {
      return { value: this.sealer.open(stored.slice(sealedPrefix.length)) }
    } catch {
      return { problem: `${name} is sealed with a key throne no longer has` }
    }
  }

  /**
   * The references not cached, read an item at a time where two or more name
   * one item: each item's fields go into the cache, and what this could not
   * read is left to `op read`, one reference at a time, as before.
   */
  private async readTogether(references: ReadonlyArray<string>): Promise<void> {
    const byItem = new Map<string, { vault: string; item: string; refs: Array<[string, string]> }>()
    for (const reference of new Set(references)) {
      const hit = this.cache.get(reference)
      if (hit && this.now() - hit.at < this.ttlMs) continue
      // A linked vault read it already: fromOnePassword serves it from there.
      if (
        this.links &&
        (await this.links.referenceValue(reference).catch(() => undefined)) !== undefined
      )
        continue
      const parts = /^op:\/\/([^/]+)\/([^/]+)\/([^?]+)$/.exec(reference)
      if (!parts) continue
      const [, vault, item, path] = parts as unknown as [string, string, string, string]
      const key = `${vault}/${item}`
      const group = byItem.get(key) ?? { vault, item, refs: [] }
      group.refs.push([reference, path])
      byItem.set(key, group)
    }
    await Promise.all(
      [...byItem.values()]
        .filter((group) => group.refs.length > 1)
        .map(async (group) => {
          let paths: ReadonlyMap<string, string>
          try {
            paths = fieldPaths(await this.readItem(group.vault, group.item))
          } catch {
            return
          }
          const at = this.now()
          for (const [reference, path] of group.refs) {
            const value = paths.get(path)
            if (value === undefined) continue
            this.cache.set(reference, { value, at })
            this.problems.delete(reference)
          }
        }),
    )
  }

  /**
   * References to every field of one 1Password item, added in one change:
   * each named for its field's label, which must read as an environment
   * variable's (with `prefix` before it). A name already kept is left as it
   * is. Values stay in 1Password; throne reads them as it reads any reference.
   */
  async importItem(
    vault: string,
    item: string,
    prefix = "",
  ): Promise<{
    added: ReadonlyArray<string>
    skipped: ReadonlyArray<{ field: string; why: string }>
  }> {
    let found: OnePasswordItem
    try {
      found = await this.readItem(vault, item)
    } catch (error) {
      throw new AgentSecretError(
        error instanceof SecretError
          ? error.message
          : `1Password could not read op://${vault}/${item}`,
        502,
      )
    }
    // Counted as fieldPaths counts them: a label another field's id also is names two fields.
    const labels = new Map<string, number>()
    for (const field of found.fields) {
      labels.set(field.label, (labels.get(field.label) ?? 0) + 1)
      if (field.id !== field.label) labels.set(field.id, (labels.get(field.id) ?? 0) + 1)
    }
    return this.db.tx(async () => {
      await lockKept(this.db)
      const { entries } = await readKept(this.db)
      const taken = new Set(entries.map((one) => one.name))
      const added: AgentSecretEntry[] = []
      const skipped: Array<{ field: string; why: string }> = []
      const at = new Date(this.now()).toISOString()
      for (const field of found.fields) {
        const name = `${prefix}${field.label}`
        if (typeof field.value !== "string" || field.value === "") {
          skipped.push({ field: field.label, why: "it is empty" })
        } else if (field.label === "notesPlain") {
          skipped.push({ field: field.label, why: "it is the item's notes" })
        } else if (!envNameRule.test(name)) {
          skipped.push({ field: field.label, why: `${name} is not an environment variable's name` })
        } else if (taken.has(name)) {
          skipped.push({ field: field.label, why: `${name} is kept already` })
        } else {
          // A label only one field has, else the field's id: a reference must name one field.
          const path = labels.get(field.label) === 1 ? field.label : field.id
          const onePassword = `op://${found.vault.id}/${found.id}/${path}`
          if (!opReference.test(onePassword)) {
            skipped.push({ field: field.label, why: "its label cannot be written in a reference" })
            continue
          }
          taken.add(name)
          added.push({ name, note: `from 1Password: ${found.title}`, onePassword, updatedAt: at })
        }
      }
      if (added.length > 0) await writeKept(this.db, [...entries, ...added])
      return { added: added.map((one) => one.name), skipped }
    })
  }

  private async fromOnePassword(reference: string, fresh: boolean): Promise<Read> {
    const hit = this.cache.get(reference)
    if (!fresh && hit && this.now() - hit.at < this.ttlMs) return { value: hit.value }
    // A linked vault already read it: no call to 1Password at all.
    if (!fresh && this.links) {
      const linked = await this.links.referenceValue(reference).catch(() => undefined)
      if (linked !== undefined) return { value: linked }
    }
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

/** A send rule as given, checked: the host lower-cased, the template `{secret}` alone when left out. */
function sendRule(
  given: { host: string; header: string; template?: string } | null,
): SendRule | undefined {
  if (given === null) return undefined
  const rule = {
    host: given.host.trim().toLowerCase().replace(/\.$/, ""),
    header: given.header.trim(),
    template: given.template?.trim() || "{secret}",
  }
  const why = ruleProblem(rule)
  if (why !== null) throw new AgentSecretError(why)
  return rule
}

/** Who the person's own shell is in the read log. */
export const shellCaller = "your shell"

/** A list of strings, or undefined when the value is anything else. */
const strings = (value: unknown): Array<string> | undefined =>
  Array.isArray(value) && value.every((one) => typeof one === "string") ? value : undefined

/**
 * `POST /api/secrets/values`, on the local listener only (main.ts), for
 * `throne secret` on this machine: `{ names, fresh }` in, `{ values, missing }`
 * out. Whoever runs it is the person or one of throne's own sessions, which
 * says who it is (x-throne-reader: its terminal) for the read log. Not an
 * action: what a command is handed reaches the command, not a model.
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
  const reader =
    (headerOf(request.headers, "x-throne-reader") ?? "").trim().slice(0, 200) || shellCaller
  const answer = await secrets.values(names, body?.fresh === true, reader)
  return Response.json(answer, {
    status:
      Object.keys(answer.missing).length > 0 && Object.keys(answer.values).length === 0 ? 404 : 200,
    headers: { "cache-control": "no-store" },
  })
}
