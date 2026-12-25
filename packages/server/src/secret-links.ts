// Linked vaults: throne serving what a provider's vault holds (1Password's,
// secret-providers/), kept in step both ways, instead of a one-time import.
//
// A link is to a whole vault or one item in it, in one of two modes:
// - keys: every field becomes a secret named for its label (an environment
//   variable's), served as a secret throne keeps is (agent-secrets.ts).
// - logins: every Login item is one login (username, password, one-time
//   codes) an agent reads with read_login, never 3 variables an item.
//
// Sync: one list of each vault, and a read only of the items whose version
// changed (keys) or of a login when it is asked for (logins). Values read are
// cached in memory and kept sealed in the `secrets` table, so a restart reads
// nothing again; the list, versions and names are in `kv` (`secret_links`).
// One-time codes are computed here from the seed (totp.ts): a code costs no
// call at all.
import type { Db } from "@throne/chat-server/pg"
import { randomUUID } from "node:crypto"
import { envNameRule } from "./fnox.ts"
import { ProviderError, type ProviderItem, type SecretProvider } from "./secret-providers/index.ts"
import { readSecret, writeSecret } from "./secrets.ts"
import { parseTotp, totp } from "./totp.ts"

export type LinkMode = "keys" | "logins"

export interface SecretLink {
  readonly id: string
  readonly provider: string
  /** The vault's id, and its name when linked. */
  readonly vault: string
  readonly vaultName: string
  /** One item only, by id; absent: the whole vault. */
  readonly item?: string
  readonly itemTitle?: string
  readonly mode: LinkMode
  /** Put before every name (keys). */
  readonly prefix?: string
}

/** A field as kept: never its value. */
interface FieldMeta {
  readonly id: string
  readonly label: string
  readonly purpose?: string
  readonly type?: string
}

interface ItemMeta {
  readonly id: string
  readonly title: string
  readonly version: number
  readonly category: string
  readonly urls: ReadonlyArray<string>
  readonly subtitle?: string
  /** Absent until read (logins are read when asked for). */
  readonly fields?: ReadonlyArray<FieldMeta>
  /** The version its fields were read at. */
  readonly readVersion?: number
}

interface LinkState {
  readonly link: SecretLink
  readonly items: ReadonlyArray<ItemMeta>
  readonly syncedAt?: number
  readonly problem?: string
}

/** A note and send rule given to a linked secret in throne: the vault has no place for them. */
export interface LinkedMeta {
  readonly note?: string
  readonly send?: { readonly host: string; readonly header: string; readonly template: string }
}

interface Kept {
  readonly revision: string
  readonly links: ReadonlyArray<LinkState>
  readonly meta: Readonly<Record<string, LinkedMeta>>
  /** Logins whose password was revealed (`link:item`), for the tap to mask: never a value. */
  readonly served: ReadonlyArray<string>
}

/** A secret a keys link serves. */
export interface LinkedEntry {
  readonly name: string
  readonly link: string
  readonly vault: string
  readonly item: string
  readonly itemTitle: string
  readonly field: string
  /** op://vault/item/field, by ids. */
  readonly reference: string
  readonly note?: string
  readonly send?: LinkedMeta["send"]
  /** Why it is not served (another field already has its name). */
  readonly problem?: string
}

/** A login a logins link serves: never its password or seed. */
export interface LoginSummary {
  readonly link: string
  readonly vault: string
  readonly id: string
  readonly title: string
  readonly urls: ReadonlyArray<string>
  readonly username?: string
  /** Known once it was read. */
  readonly hasOtp?: boolean
}

export interface LinkView extends SecretLink {
  readonly providerLabel: string
  readonly syncedAt?: string
  readonly problem?: string
  readonly items: number
  /** keys: how many secrets it serves; logins: how many logins. */
  readonly served: number
}

export interface SyncReport {
  readonly link: string
  readonly listed: number
  readonly read: number
  readonly removed: number
  readonly problem?: string
}

interface Seal {
  seal(plain: string): string
  open(sealed: string): string
}

const kvKey = "secret_links"
const contentKey = (link: string, item: string) => `linked-item:${link}:${item}`
const sealedPrefix = "sealed:"
const lock = (db: Db) => db.get("SELECT pg_advisory_xact_lock(hashtextextended('secret_links', 0))")

const loadKept = async (db: Db): Promise<Kept> => {
  const row = await db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", kvKey)
  try {
    const parsed = row ? (JSON.parse(row.value) as Partial<Kept>) : {}
    return {
      revision: typeof parsed.revision === "string" ? parsed.revision : "",
      links: Array.isArray(parsed.links) ? parsed.links : [],
      meta: parsed.meta && typeof parsed.meta === "object" ? parsed.meta : {},
      served: Array.isArray(parsed.served) ? parsed.served : [],
    }
  } catch {
    return { revision: "", links: [], meta: {}, served: [] }
  }
}

const storeKept = (db: Db, next: Omit<Kept, "revision">) =>
  db.run(
    "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    kvKey,
    JSON.stringify({ ...next, revision: randomUUID() } satisfies Kept),
  )

const isLogin = (item: ItemMeta) => item.category === "LOGIN"
const isOtp = (field: FieldMeta) => field.type === "OTP"

const fieldsOf = (item: ProviderItem): ReadonlyArray<FieldMeta> =>
  item.fields.map(({ id, label, purpose, type }) => ({
    id,
    label,
    ...(purpose === undefined ? {} : { purpose }),
    ...(type === undefined ? {} : { type }),
  }))

const valuesOf = (item: ProviderItem): Record<string, string> =>
  Object.fromEntries(
    item.fields.flatMap((one) => (typeof one.value === "string" ? [[one.id, one.value]] : [])),
  )

export class SecretLinkError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

export class SecretLinks {
  /** Item values by link and item, at the version read. */
  private readonly memo = new Map<string, { version: number; values: Record<string, string> }>()
  private syncing: Promise<ReadonlyArray<SyncReport>> | undefined
  /** The write to each item in flight (`serial`). */
  private readonly writing = new Map<string, Promise<unknown>>()
  /** The state as last read, for a moment: a read of many secrets parses it once. */
  private snapshot: { at: number; kept: Kept } | undefined
  /** How many changes have committed: a read begun before one is not kept. */
  private changes = 0

  constructor(
    private readonly db: Db,
    private readonly providers: ReadonlyArray<SecretProvider>,
    private readonly sealer?: Seal,
    private readonly now: () => number = Date.now,
  ) {}

  private async read(): Promise<Kept> {
    // Inside a transaction, always the table itself: a change is made to what is there.
    const at = Date.now()
    if (this.snapshot && at - this.snapshot.at < 2000) return this.snapshot.kept
    const before = this.changes
    const kept = await loadKept(this.db)
    if (before === this.changes) this.snapshot = { at, kept }
    return kept
  }

  /**
   * Drops the state as read, now and once the change in hand commits: until
   * then another request still reads what was there, and would keep it.
   */
  private forget(): void {
    this.snapshot = undefined
    this.db.afterCommit(() => {
      this.changes++
      this.snapshot = undefined
    })
  }

  private async fresh(): Promise<Kept> {
    this.snapshot = undefined
    return this.read()
  }

  /** Inside a locked transaction, after `fresh()`: what is not given stays as `kept` has it. */
  private async write(kept: Kept, next: Partial<Omit<Kept, "revision">>): Promise<void> {
    this.forget()
    await storeKept(this.db, {
      links: next.links ?? kept.links,
      meta: next.meta ?? kept.meta,
      served: next.served ?? kept.served,
    })
  }

  /** The providers throne can link to. */
  providerList(): ReadonlyArray<{ id: string; label: string }> {
    return this.providers.map(({ id, label }) => ({ id, label }))
  }

  async vaults(provider: string) {
    return this.provider(provider).listVaults()
  }

  async revision(): Promise<string> {
    return (await this.read()).revision
  }

  async list(): Promise<ReadonlyArray<LinkView>> {
    const kept = await this.read()
    return kept.links.map((state) => ({
      ...state.link,
      providerLabel:
        this.providers.find((one) => one.id === state.link.provider)?.label ?? state.link.provider,
      items: state.items.length,
      served:
        state.link.mode === "keys"
          ? this.entriesOf(state, kept.meta).filter((one) => one.problem === undefined).length
          : state.items.filter(isLogin).length,
      ...(state.syncedAt === undefined ? {} : { syncedAt: new Date(state.syncedAt).toISOString() }),
      ...(state.problem === undefined ? {} : { problem: state.problem }),
    }))
  }

  /** Links a vault, or one item in it, and syncs it now. */
  async link(given: {
    provider: string
    vault: string
    item?: string
    mode: LinkMode
    prefix?: string
  }): Promise<LinkView> {
    const provider = this.provider(given.provider)
    if (given.mode !== "keys" && given.mode !== "logins") {
      throw new SecretLinkError("mode is keys or logins")
    }
    const prefix = (given.prefix ?? "").trim()
    if (prefix !== "" && !envNameRule.test(prefix)) {
      throw new SecretLinkError(`${JSON.stringify(prefix)} cannot start a variable's name`)
    }
    let vaults
    try {
      vaults = await provider.listVaults()
    } catch (error) {
      throw new SecretLinkError(error instanceof Error ? error.message : String(error), 502)
    }
    const vault = vaults.find((one) => one.id === given.vault || one.name === given.vault)
    if (!vault)
      throw new SecretLinkError(
        `${provider.label} has no vault ${given.vault} throne can read`,
        404,
      )
    let item: ProviderItem | undefined
    if (given.item !== undefined && given.item.trim() !== "") {
      try {
        item = await provider.readItem(vault.id, given.item.trim())
      } catch (error) {
        throw new SecretLinkError(error instanceof Error ? error.message : String(error), 404)
      }
    }
    const link: SecretLink = {
      id: randomUUID(),
      provider: provider.id,
      vault: vault.id,
      vaultName: vault.name,
      ...(item ? { item: item.id, itemTitle: item.title } : {}),
      mode: given.mode,
      ...(prefix === "" ? {} : { prefix }),
    }
    await this.db.tx(async () => {
      await lock(this.db)
      const kept = await this.fresh()
      const same = kept.links.find(
        (one) =>
          one.link.provider === link.provider &&
          one.link.vault === link.vault &&
          (one.link.item ?? "") === (link.item ?? "") &&
          one.link.mode === link.mode,
      )
      if (same) throw new SecretLinkError(`${vault.name} is linked already`, 409)
      await this.write(kept, { links: [...kept.links, { link, items: [] }] })
    })
    if (item) await this.keepItem(link.id, item)
    await this.sync(link.id)
    const view = (await this.list()).find((one) => one.id === link.id)
    if (!view) throw new SecretLinkError("the link went away while it synced", 409)
    return view
  }

  /** Answers the secrets it served (keys), for throne to keep serving as references. */
  async unlink(id: string): Promise<ReadonlyArray<LinkedEntry>> {
    const served = await this.db.tx(async () => {
      await lock(this.db)
      const kept = await this.fresh()
      const state = kept.links.find((one) => one.link.id === id)
      if (!state) throw new SecretLinkError(`no link ${id}`, 404)
      const entries = this.entriesOf(state, kept.meta).filter((one) => one.problem === undefined)
      for (const item of state.items) await writeSecret(this.db, contentKey(id, item.id), "")
      const meta = { ...kept.meta }
      for (const entry of entries) delete meta[entry.name]
      await this.write(kept, {
        links: kept.links.filter((one) => one.link.id !== id),
        meta,
        served: kept.served.filter((one) => !one.startsWith(`${id}:`)),
      })
      return entries
    })
    // Deleting while iterating a Map is safe: the iterator skips what is gone.
    for (const key of this.memo.keys()) if (key.startsWith(`${id}:`)) this.memo.delete(key)
    return served
  }

  /** Brings links in step with their vaults; one round at a time. */
  sync(id?: string): Promise<ReadonlyArray<SyncReport>> {
    const run = async () => {
      const kept = await this.fresh()
      const reports: SyncReport[] = []
      for (const state of kept.links) {
        if (id !== undefined && state.link.id !== id) continue
        reports.push(await this.syncOne(state.link))
      }
      return reports
    }
    // A round asked for during one waits for it, then runs: it may want what changed since.
    const next = (this.syncing ?? Promise.resolve([])).catch(() => []).then(run)
    this.syncing = next.finally(() => {
      if (this.syncing === next) this.syncing = undefined
    })
    return next
  }

  private async syncOne(link: SecretLink): Promise<SyncReport> {
    const provider = this.providers.find((one) => one.id === link.provider)
    const fail = async (problem: string): Promise<SyncReport> => {
      await this.update(link.id, (state) => ({ ...state, problem }))
      return { link: link.id, listed: 0, read: 0, removed: 0, problem }
    }
    if (!provider) return fail(`throne has no provider ${link.provider}`)
    let listed
    try {
      listed = await provider.listItems(link.vault)
    } catch (error) {
      return fail(
        error instanceof ProviderError
          ? error.message
          : `${provider.label} could not list ${link.vaultName}`,
      )
    }
    const wanted = link.item === undefined ? listed : listed.filter((one) => one.id === link.item)
    const old = (await this.fresh()).links.find((one) => one.link.id === link.id)
    const before = new Map((old?.items ?? []).map((one) => [one.id, one]))
    let read = 0
    const problems: string[] = []
    const items: ItemMeta[] = []
    for (const summary of wanted) {
      const prior = before.get(summary.id)
      const base: ItemMeta = {
        id: summary.id,
        title: summary.title,
        version: summary.version,
        category: summary.category,
        urls: summary.urls,
        ...(summary.subtitle === undefined ? {} : { subtitle: summary.subtitle }),
      }
      const current = prior?.fields !== undefined && prior.readVersion === summary.version
      // keys: every changed item is read now; logins: read when asked for, the old fields dropped.
      if (current) {
        items.push({ ...base, fields: prior!.fields!, readVersion: prior!.readVersion! })
      } else if (link.mode === "keys") {
        try {
          const item = await provider.readItem(link.vault, summary.id)
          read++
          // A write throne made meanwhile may have kept a newer version: that one stays.
          await this.keepValues(link.id, item, true)
          items.push({
            ...base,
            version: item.version,
            fields: fieldsOf(item),
            readVersion: item.version,
          })
        } catch (error) {
          problems.push(error instanceof Error ? error.message : String(error))
          if (prior?.fields) items.push({ ...prior })
        }
      } else {
        items.push(base)
      }
    }
    const kept = new Set(items.map((one) => one.id))
    let removed = 0
    for (const id of before.keys()) {
      if (kept.has(id)) continue
      removed++
      await writeSecret(this.db, contentKey(link.id, id), "")
      this.memo.delete(`${link.id}:${id}`)
    }
    if (link.item !== undefined && wanted.length === 0) {
      problems.push(`${link.itemTitle ?? link.item} is no longer in ${link.vaultName}`)
    }
    const problem = problems.length === 0 ? undefined : problems.join("; ")
    const changed =
      read > 0 ||
      removed > 0 ||
      items.length !== before.size ||
      items.some((one) => {
        const was = before.get(one.id)
        return !was || was.version !== one.version || was.title !== one.title
      })
    const still = await this.update(
      link.id,
      (state) => ({
        link: state.link,
        // An item read again meanwhile (a write from throne) at a newer version keeps that state.
        items: items.map((one) => {
          const now = state.items.find((other) => other.id === one.id)
          return now?.readVersion !== undefined && now.readVersion > (one.readVersion ?? -1)
            ? now
            : one
        }),
        syncedAt: this.now(),
        ...(problem === undefined ? {} : { problem }),
      }),
      changed || problem !== old?.problem,
    )
    if (!still) {
      // Unlinked while this ran: what it kept goes with the link.
      for (const one of items) await writeSecret(this.db, contentKey(link.id, one.id), "")
    }
    return {
      link: link.id,
      listed: wanted.length,
      read,
      removed,
      ...(problem === undefined ? {} : { problem }),
    }
  }

  /** Changes one link's state; `bump` false keeps the revision (nothing anyone serves changed). */
  /** Answers false when the link is gone. */
  private async update(
    id: string,
    change: (state: LinkState) => LinkState,
    bump = true,
  ): Promise<boolean> {
    return this.db.tx(async () => {
      await lock(this.db)
      const kept = await this.fresh()
      if (!kept.links.some((one) => one.link.id === id)) return false
      const links = kept.links.map((one) => (one.link.id === id ? change(one) : one))
      if (bump) {
        await this.write(kept, { links })
        return true
      }
      this.forget()
      await this.db.run(
        "UPDATE kv SET value = ? WHERE key = ?",
        JSON.stringify({ ...kept, links } satisfies Kept),
        kvKey,
      )
      return true
    })
  }

  /** Every secret the keys links serve, the first of a name winning. */
  async entries(): Promise<ReadonlyArray<LinkedEntry>> {
    const kept = await this.read()
    const seen = new Map<string, string>()
    return kept.links.flatMap((state) =>
      this.entriesOf(state, kept.meta).map((entry) => {
        if (entry.problem !== undefined) return entry
        const first = seen.get(entry.name)
        if (first !== undefined)
          return { ...entry, problem: `${entry.name} is served from ${first}` }
        seen.set(entry.name, `${state.link.vaultName}/${entry.itemTitle}`)
        return entry
      }),
    )
  }

  private entriesOf(state: LinkState, meta: Kept["meta"]): LinkedEntry[] {
    if (state.link.mode !== "keys") return []
    const out: LinkedEntry[] = []
    const names = new Map<string, string>()
    const items = state.items.toSorted((a, b) => a.title.localeCompare(b.title))
    for (const item of items) {
      const labels = new Map<string, number>()
      for (const field of item.fields ?? [])
        labels.set(field.label, (labels.get(field.label) ?? 0) + 1)
      for (const field of item.fields ?? []) {
        if (field.label === "notesPlain" || field.purpose === "NOTES" || isOtp(field)) continue
        const name = `${state.link.prefix ?? ""}${field.label}`
        if (!envNameRule.test(name)) continue
        const extra = meta[name]
        const entry: LinkedEntry = {
          name,
          link: state.link.id,
          vault: state.link.vault,
          item: item.id,
          itemTitle: item.title,
          field: field.id,
          reference: `op://${state.link.vault}/${item.id}/${field.id}`,
          ...(extra?.note === undefined ? {} : { note: extra.note }),
          ...(extra?.send === undefined ? {} : { send: extra.send }),
        }
        const first = names.get(name)
        if (first !== undefined || (labels.get(field.label) ?? 0) > 1) {
          out.push({
            ...entry,
            problem:
              first !== undefined
                ? `${name} is served from ${first}`
                : `${item.title} has more than one field called ${field.label}`,
          })
          continue
        }
        names.set(name, item.title)
        out.push(entry)
      }
    }
    return out
  }

  /** A linked secret's value, from what was read unless `fresh`. */
  async value(entry: LinkedEntry, fresh = false): Promise<string> {
    const values = await this.itemValues(entry.link, entry.vault, entry.item, fresh)
    const value = values[entry.field]
    if (value === undefined) throw new ProviderError(`${entry.reference} has no value`)
    return value
  }

  /**
   * A value a reference (op://vault/item/field, by ids or the vault's name)
   * names, when a keys link already read it; undefined otherwise.
   */
  async referenceValue(reference: string): Promise<string | undefined> {
    const parts = /^op:\/\/([^/]+)\/([^/]+)\/([^/?]+)$/.exec(reference)
    if (!parts) return undefined
    const [, vault, item, field] = parts as unknown as [string, string, string, string]
    const kept = await this.read()
    for (const state of kept.links) {
      if (state.link.mode !== "keys") continue
      if (state.link.vault !== vault && state.link.vaultName !== vault) continue
      const meta = state.items.find((one) => one.id === item)
      const found = meta?.fields?.filter((one) => one.id === field || one.label === field) ?? []
      if (!meta || found.length !== 1 || meta.readVersion !== meta.version) continue
      const values = await this.cached(state.link.id, meta.id, meta.version)
      const value = values?.[found[0]!.id]
      if (value !== undefined) return value
    }
    return undefined
  }

  /**
   * One write to an item at a time, in this throne: each writes the item whole,
   * so two at once would put back what the other changed.
   */
  private serial<T>(item: string, work: () => Promise<T>): Promise<T> {
    const before = this.writing.get(item) ?? Promise.resolve()
    const next = before.catch(() => undefined).then(work)
    const tail = next.catch(() => undefined)
    this.writing.set(item, tail)
    void tail.then(() => {
      if (this.writing.get(item) === tail) this.writing.delete(item)
    })
    return next
  }

  /** Writes a linked secret's value in its vault, then reads that item again. */
  async setValue(entry: LinkedEntry, value: string): Promise<void> {
    const provider = await this.providerOf(entry.link)
    await this.serial(entry.item, async () => {
      await provider.setField(entry.vault, entry.item, entry.field, value)
      await this.refresh(entry.link, entry.vault, entry.item)
    })
    const now = await this.value(entry)
    if (now !== value)
      throw new SecretLinkError(
        `${provider.label} did not keep the new value of ${entry.name}`,
        502,
      )
  }

  /** Deletes a linked secret's field in its vault. */
  async deleteField(entry: LinkedEntry): Promise<void> {
    const provider = await this.providerOf(entry.link)
    await this.serial(entry.item, async () => {
      await provider.deleteField(entry.vault, entry.item, entry.field)
      await this.refresh(entry.link, entry.vault, entry.item)
    })
    await this.setMeta(entry.name, undefined)
  }

  /** A note and send rule for a linked secret; undefined forgets them. */
  async setMeta(name: string, meta: LinkedMeta | undefined): Promise<void> {
    await this.db.tx(async () => {
      await lock(this.db)
      const kept = await this.fresh()
      const next = { ...kept.meta }
      if (meta === undefined || (meta.note === undefined && meta.send === undefined))
        delete next[name]
      else next[name] = meta
      await this.write(kept, { meta: next })
    })
  }

  /** Every login the logins links serve. */
  async logins(): Promise<ReadonlyArray<LoginSummary>> {
    const kept = await this.read()
    return kept.links.flatMap((state) =>
      state.link.mode !== "logins"
        ? []
        : state.items.filter(isLogin).map((item) => ({
            link: state.link.id,
            vault: state.link.vaultName,
            id: item.id,
            title: item.title,
            urls: item.urls,
            ...(item.subtitle === undefined ? {} : { username: item.subtitle }),
            ...(item.fields === undefined || item.readVersion !== item.version
              ? {}
              : { hasOtp: item.fields.some(isOtp) }),
          })),
    )
  }

  /**
   * A login's username, password and current one-time code, read from its
   * vault the first time (and after it changes), from what was read after.
   */
  async login(
    link: string,
    item: string,
  ): Promise<{
    username?: string
    password?: string
    otp?: { code: string; secondsLeft: number }
  }> {
    const kept = await this.read()
    const state = kept.links.find((one) => one.link.id === link)
    const meta = state?.items.find((one) => one.id === item)
    if (!state || !meta) throw new SecretLinkError(`no login ${item}`, 404)
    let fields = meta.readVersion === meta.version ? meta.fields : undefined
    let values = fields ? await this.cached(link, item, meta.version) : undefined
    if (!fields || !values) {
      const read = await this.refresh(link, state.link.vault, item)
      fields = fieldsOf(read)
      values = valuesOf(read)
    }
    const by = (purpose: string) => fields!.find((one) => one.purpose === purpose)
    const username = by("USERNAME")
    const password = by("PASSWORD")
    const seed = fields.find(isOtp)
    const spec = seed ? parseTotp(values[seed.id] ?? "") : undefined
    return {
      ...(username && values[username.id] !== undefined ? { username: values[username.id] } : {}),
      ...(password && values[password.id] !== undefined ? { password: values[password.id] } : {}),
      ...(spec ? { otp: totp(spec, this.now()) } : {}),
    }
  }

  private provider(id: string): SecretProvider {
    const found = this.providers.find((one) => one.id === id)
    if (!found) throw new SecretLinkError(`throne has no provider ${id}`, 404)
    return found
  }

  private async providerOf(link: string): Promise<SecretProvider> {
    const state = (await this.read()).links.find((one) => one.link.id === link)
    if (!state) throw new SecretLinkError(`no link ${link}`, 404)
    return this.provider(state.link.provider)
  }

  /** One item read now, its values kept and its fields and version put in its link. */
  private async refresh(link: string, vault: string, id: string): Promise<ProviderItem> {
    const provider = await this.providerOf(link)
    const item = await provider.readItem(vault, id)
    await this.keepItem(link, item)
    return item
  }

  private async keepItem(link: string, item: ProviderItem): Promise<void> {
    await this.keepValues(link, item)
    await this.update(link, (state) => {
      const meta: ItemMeta = {
        id: item.id,
        title: item.title,
        version: item.version,
        category: item.category,
        urls: item.urls,
        ...(item.subtitle === undefined ? {} : { subtitle: item.subtitle }),
        fields: fieldsOf(item),
        readVersion: item.version,
      }
      const found = state.items.find((one) => one.id === item.id)
      // A newer read of it is kept already (a sync and a write crossing): that one stays.
      if (found?.readVersion !== undefined && found.readVersion > item.version) return state
      return {
        ...state,
        items: found
          ? state.items.map((one) => (one.id === item.id ? meta : one))
          : [...state.items, meta],
      }
    })
  }

  /** `onlyNewer`: kept only when what is kept already is no newer. */
  private async keepValues(link: string, item: ProviderItem, onlyNewer = false): Promise<void> {
    if (onlyNewer) {
      const kept = await this.stored(link, item.id)
      if (kept && kept.version > item.version) return
    }
    const values = valuesOf(item)
    this.memo.set(`${link}:${item.id}`, { version: item.version, values })
    const text = JSON.stringify({ version: item.version, values })
    await writeSecret(
      this.db,
      contentKey(link, item.id),
      this.sealer ? `${sealedPrefix}${this.sealer.seal(text)}` : text,
    )
  }

  /** What was read of an item at `version`, from memory or the sealed copy; undefined if neither. */
  private async cached(
    link: string,
    item: string,
    version: number,
  ): Promise<Record<string, string> | undefined> {
    const hit = this.memo.get(`${link}:${item}`)
    if (hit && hit.version === version) return hit.values
    const parsed = await this.stored(link, item)
    if (!parsed || parsed.version !== version) return undefined
    this.memo.set(`${link}:${item}`, parsed)
    return parsed.values
  }

  /** The sealed copy of an item, at whatever version it was read. */
  private async stored(
    link: string,
    item: string,
  ): Promise<{ version: number; values: Record<string, string> } | undefined> {
    const hit = this.memo.get(`${link}:${item}`)
    if (hit) return hit
    const stored = await readSecret(this.db, contentKey(link, item))
    if (!stored) return undefined
    try {
      const text = stored.startsWith(sealedPrefix)
        ? this.sealer?.open(stored.slice(sealedPrefix.length))
        : stored
      if (text === undefined) return undefined
      return JSON.parse(text) as { version: number; values: Record<string, string> }
    } catch {
      return undefined
    }
  }

  /** Marks a login's password as revealed: from now on the tap masks it, in every throne. */
  async markServed(link: string, item: string): Promise<void> {
    const key = `${link}:${item}`
    if ((await this.read()).served.includes(key)) return
    await this.db.tx(async () => {
      await lock(this.db)
      const kept = await this.fresh()
      if (kept.served.includes(key)) return
      await this.write(kept, { served: [...kept.served, key] })
    })
  }

  /** The passwords of the logins revealed, as last read, for the tap to mask. */
  async servedPasswords(): Promise<ReadonlyArray<{ name: string; value: string }>> {
    const kept = await this.read()
    const out: Array<{ name: string; value: string }> = []
    for (const key of kept.served) {
      const at = key.indexOf(":")
      const state = kept.links.find((one) => one.link.id === key.slice(0, at))
      const meta = state?.items.find((one) => one.id === key.slice(at + 1))
      if (!state || !meta) continue
      const password = meta.fields?.find((one) => one.purpose === "PASSWORD")
      const values = (await this.stored(state.link.id, meta.id))?.values
      // Fields as last read: a login read again after a change keeps its password field's id.
      const id = password?.id ?? "password"
      const value = values?.[id]
      if (value !== undefined) out.push({ name: `login:${meta.title}`, value })
    }
    return out
  }

  private async itemValues(
    link: string,
    vault: string,
    item: string,
    fresh: boolean,
  ): Promise<Record<string, string>> {
    if (!fresh) {
      const state = (await this.read()).links.find((one) => one.link.id === link)
      const meta = state?.items.find((one) => one.id === item)
      if (meta) {
        const hit = await this.cached(link, item, meta.version)
        if (hit) return hit
      }
    }
    return valuesOf(await this.refresh(link, vault, item))
  }
}
