import type { DocStore } from "./docs.ts"
import type { DocSockets } from "./docs-socket.ts"
import { DocShareLink } from "./doc-share-link.ts"
import { failure } from "./share-error.ts"
import { docShareProtocol } from "@throne/docs"
import { shareErrors, shareErrorText } from "@throne/protocol"
import type { Db } from "@throne/chat-server/pg"
import type { PageState } from "./page-state.ts"
import type { PageEvents } from "./page-events.ts"
import type { PageMessages } from "./page-messages.ts"
import type { Call } from "./files.ts"
import type { AgentAsks, Asker } from "./agent-asks.ts"
import type { DurableWork, ShareJob } from "./durable.ts"
import { movePageTab, readUiState } from "./api-settings.ts"
import { libraryPage } from "./library.ts"
import { CfAccounts } from "./cf-accounts.ts"
import { shortLinks } from "./share-redirect.ts"
import { accountKey, setup, type Host } from "./share-setup.ts"
import { digest, Edge, emailPattern, ShareLink } from "./share-edge.ts"
import { inventory, publish, type Source } from "./share-publish.ts"
import { folderVersion } from "./page-assets.ts"
import { openBytes } from "./file-media.ts"
import { ActionError } from "./actions.ts"
export type Config = {
  account: string
  host: string
  visibility: "private" | "people" | "public"
  people: Record<string, "view" | "edit">
  anonymousWrite: boolean
  pushAnonymous: boolean
}
type Row = {
  page: string
  id: string
  slug: string
  account: string
  host: string
  config: string
  status: string
  error: string | null
  held: number
  version: string | null
  generation: string
  fingerprint: string | null
  attempts: number
  retry_at: number
  local_setup: number
  owner_ref: string
  revision: string
  source: string
  published_at: number | null
  skipped: string
}
type Input = {
  account: string
  host: string
  slug?: string
  generation?: string
  email?: string
  resend?: string
}
const select = "SELECT *,page_id AS id FROM shares"
const base = (r: Pick<Row, "host" | "slug">) =>
  `https://${r.host}/${r.host.startsWith("share.") ? r.slug + "/" : ""}`
const config = (r: Row) => JSON.parse(r.config) as Config
type Proposal = {
  slug: string | null
  ask: string
  page: string
  page_id: string
  prior: string | null
  source: string
  config: string
  owner_ref: string
  local_setup: number
  superseded: number
}
const location = (s: Source) => JSON.stringify([s.host ?? null, s.path, !!s.folder])
const plain = (value: unknown) =>
  (typeof value === "string" ? value : "").replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ").trim()
const clean = (value: unknown) => plain(value).slice(0, 160)
const titleOf = (s: Partial<Source> | null, fallback = "Page") =>
  clean(s?.title) ||
  clean(typeof s?.path === "string" ? s.path.split("/").filter(Boolean).at(-1) : "") ||
  fallback
// The management list must still allow deletion when saved metadata is damaged.
function metadata(value: string) {
  try {
    return JSON.parse(value) as Partial<Source & Config> | null
  } catch {
    return null
  }
}

// Reserved outside the terminal and bot pane namespaces. Doc ownership survives the requesting agent.
export const docScope = "@docs"
/**
 * The person, as the owner of a share they made from throne's own pages of a
 * page whose agent has ended (the Library). Outside every agent's and bot's
 * identity. Its agent, opening the page again, takes the share back (reclaim).
 */
export const personOwner = "@person"
export class Shares {
  docs?: DocStore
  docSockets?: DocSockets
  private docLinks = new Map<string, DocShareLink>()
  private links = new Map<string, ShareLink>()
  private changes = new Map<string, { stamp: string; at: number }>()
  identity: (page: string) => string | undefined = (page) => page
  owners?: () => Promise<Set<string> | undefined>
  private tasks = new Map<string, Promise<void>>()
  private background(key: string, fn: () => Promise<void>) {
    if (this.tasks.has(key)) return
    this.tasks.set(
      key,
      fn()
        .catch((e) => {
          failure(e)
        })
        .finally(() => this.tasks.delete(key)),
    )
  }
  async drain() {
    await Promise.all(this.tasks.values())
  }
  private busy = false
  private pending = new Map<string, Promise<unknown>>()
  constructor(
    private db: Db,
    private call: Call,
    private asks: AgentAsks,
    private events: PageEvents,
    private state: PageState,
    private messages: PageMessages,
    private work: () => Promise<DurableWork | undefined>,
    readonly accounts = new CfAccounts(db),
    private edgeFor = (slug: string, host: string, key: string) => new Edge(slug, host, key),
  ) {
    messages.edge = (page, id) =>
      Array.from(this.links.values()).find((l) => l.target.page === page && l.target.id === id)
  }
  private async serial<T>(account: string, fn: () => Promise<T>) {
    const promise = (this.pending.get(account) ?? Promise.resolve()).catch(() => {}).then(fn)
    this.pending.set(account, promise)
    try {
      return await promise
    } finally {
      if (this.pending.get(account) === promise) this.pending.delete(account)
    }
  }
  // Only the process that writes Docs may change how one is shared. A dev
  // server beside production shares its database but not its relay.
  private writable(page: string) {
    if (page === docScope && this.docs?.writer === false)
      throw new ActionError(shareErrors.docsReadOnly)
  }
  private row(page: string, id: string) {
    return this.db.get<Row>(select + " WHERE page=? AND page_id=?", page, id)
  }
  private async source(page: string, id: string): Promise<Source> {
    if (page === docScope) {
      const doc = await this.db.get<{ title: string }>(
        "SELECT title FROM docs WHERE id=? AND deleted=0",
        id,
      )
      if (!doc) throw new ActionError(shareErrors.doc)
      return { title: doc.title, path: id }
    }
    // A page whose tab has closed is shared as the Library keeps it.
    const opened =
      (await readUiState(this.db)).panes?.[page]?.pages?.[id] ??
      (await libraryPage(this.db, page, id))
    const saved = await this.db.get<{ source: string | null }>(
      "SELECT source FROM shares WHERE page=? AND page_id=?",
      page,
      id,
    )
    const pinned = saved?.source ? (JSON.parse(saved.source) as Source) : null
    if (!opened && pinned) return pinned
    if (!opened) throw new ActionError(shareErrors.open)
    if (!("path" in opened)) throw new ActionError(shareErrors.address)
    if (
      pinned &&
      (pinned.path !== opened.path ||
        pinned.host !== opened.host ||
        !!pinned.folder !== !!opened.folder)
    )
      throw new ActionError(shareErrors.source)
    return opened
  }
  private async edge(r: Row) {
    return this.edgeFor(r.slug, r.host, await accountKey(this.db, r.account))
  }
  hosts() {
    return this.db.all<Host>("SELECT * FROM share_hosts ORDER BY host")
  }
  async failures(page: string) {
    const rows = await this.db.all<{ page_id: string; reason: string }>(
      "SELECT page_id,reason FROM share_failures WHERE page=?",
      page,
    )
    return rows.map((r) => ({ ...r, reason: shareErrorText(r.reason) }))
  }
  private shortLinks() {
    return shortLinks(this.db, this.accounts, this.background.bind(this))
  }
  async all() {
    const short = await this.shortLinks()
    const owners = await this.owners?.()
    return (await this.db.all<Row>(select + " ORDER BY page,page_id")).map((r) => ({
      page: r.page,
      ...(r.page === docScope ? { doc: r.id } : {}),
      id: r.id,
      slug: r.slug,
      title: titleOf(metadata(r.source), base(r)),
      agentGone: r.page !== docScope && !!owners && !owners.has(r.owner_ref),
      host: r.host,
      url: base(r),
      ...short(r),
      visibility: clean(metadata(r.config)?.visibility) || "Unknown visibility",
      people: Object.keys(metadata(r.config)?.people ?? {}).length,
      status: r.status,
      error: r.error ? shareErrorText(r.error) : null,
      published: r.published_at,
    }))
  }
  async availability(page: string, id: string) {
    if (page === docScope)
      return {
        canShare: !!(await this.db.get("SELECT 1 FROM docs WHERE id=? AND deleted=0", id)),
        folder: false,
      }
    const row = await this.row(page, id)
    const owner = await this.ownerFor(page, id, true, row)
    const opened =
      (await readUiState(this.db)).panes?.[page]?.pages?.[id] ??
      (await libraryPage(this.db, page, id))
    return {
      canShare: !!owner && (!row || row.owner_ref === owner),
      folder: !!(opened && "path" in opened && opened.folder),
    }
  }
  /**
   * Who owns a share of this page: its agent or bot while it is there. For the
   * person in throne's own pages (person), a page the Library keeps whose agent
   * has ended is theirs, and so is such a page's share its ended agent left.
   */
  private async ownerFor(page: string, id: string, person: boolean, row?: Row) {
    const agent = this.identity(page)
    if (!person) return agent
    // The agent under this page's key now is its owner only if it opened this
    // page: a key is reused, and a page outlives its agent in the Library.
    if (agent) {
      const opener = await this.db.get<{ owner_ref: string }>(
        "SELECT owner_ref FROM page_owners WHERE page=? AND page_id=?",
        page,
        id,
      )
      if (opener?.owner_ref === agent) return agent
    }
    if (!(await libraryPage(this.db, page, id))) return undefined
    if (!row || row.owner_ref === personOwner) return personOwner
    const owners = await this.owners?.()
    return owners && !owners.has(row.owner_ref) ? personOwner : undefined
  }
  /**
   * A page's agent, there again, takes back the share the person made while
   * it was gone: only the agent that opened it (its page_owners row), never
   * another that has the same page key now. Its revision moves, so a save the
   * person began before it is refused rather than writing the person back.
   */
  async reclaim(page: string, id: string, ref?: string) {
    if (!ref || ref === personOwner) return
    await this.db.tx(async () => {
      const opener = await this.db.get(
        "SELECT 1 FROM page_owners WHERE page=? AND page_id=? AND owner_ref=?",
        page,
        id,
        ref,
      )
      if (!opener) return
      await this.db.run(
        "UPDATE shares SET owner_ref=?,revision=gen_random_uuid()::text WHERE page=? AND page_id=? AND owner_ref=?",
        ref,
        page,
        id,
        personOwner,
      )
      await this.db.run(
        "UPDATE share_requests SET owner_ref=? WHERE page=? AND page_id=? AND owner_ref=?",
        ref,
        page,
        id,
        personOwner,
      )
    })
  }
  async checkOwner(page: string, id: string, ref?: string) {
    if (!ref) return
    // Its own page's share, made by the person while it was gone, comes back to it.
    if (
      !(await this.db.get(
        "SELECT 1 FROM page_owners WHERE page=? AND page_id=? AND owner_ref<>?",
        page,
        id,
        ref,
      ))
    )
      await this.reclaim(page, id, ref)
    const row = await this.row(page, id)
    if (
      (row && row.owner_ref !== ref) ||
      (await this.db.get(
        "SELECT 1 FROM page_owners WHERE page=? AND page_id=? AND owner_ref<>?",
        page,
        id,
        ref,
      ))
    )
      throw new ActionError(shareErrors.other)
  }
  async list(page: string, ref?: string, doc?: string) {
    const short = await this.shortLinks()
    return Promise.all(
      (
        await this.db.all<Row>(
          select +
            " WHERE page=? AND (?::text IS NULL OR owner_ref=?) AND (?::text IS NULL OR page_id=?)",
          page,
          ref,
          ref,
          doc,
          doc,
        )
      ).map(async (r) => ({
        id: r.id,
        ...(r.page === docScope ? { doc: r.id } : {}),
        revision: r.revision,
        skipped: JSON.parse(r.skipped) as string[],
        ...config(r),
        url: base(r),
        ...short(r),
        status: r.status,
        error: r.error ? shareErrorText(r.error) : null,
        version: r.version,
        held: (await this.db.get<{ n: number }>(
          "SELECT coalesce(sum(coalesce(count,1)),0) AS n FROM page_events WHERE share_slug=? AND state='held' AND audience='anonymous'",
          r.slug,
        ))!.n,
        viewers: this.links.get(r.slug)?.viewers ?? this.docLinks.get(r.slug)?.viewers ?? [],
        opened: (
          await this.db.all<{ email: string }>(
            "SELECT email FROM share_people WHERE slug=? AND opened=1 AND role IS NOT NULL",
            r.slug,
          )
        ).map((p) => p.email),
      })),
    )
  }
  private async run(job: ShareJob, input: Input) {
    const work = await this.work(),
      text = JSON.stringify(input)
    if (!work?.share) throw Error(shareErrors.durable)
    await work.share(
      job,
      text,
      job + "-" + digest(text) + (input.generation ? "" : crypto.randomUUID()),
    )
  }
  async prepare(account: string, host: string) {
    if (!host.startsWith("share.")) throw Error(shareErrors.zonePrefix)
    await this.run("share-setup", { account, host })
  }
  async step(job: ShareJob, text: string) {
    const { account, host, slug, generation, email, resend } = JSON.parse(text) as Input
    await this.serial(account, async () => {
      const r = slug
        ? await this.db.get<Row>(select + " WHERE slug=? AND generation=?", slug, generation)
        : undefined
      if (slug && !r) return
      if (job === "share-setup") {
        await setup(
          this.db,
          this.accounts,
          account,
          host,
          host.startsWith("share.") ? null : (slug ?? null),
        )
        return
      }
      if (!r) return
      const edge = await this.edge(r),
        c = config(r)
      if (job === "share-invite") {
        if (!email || !Object.hasOwn(c.people, email) || c.visibility === "private") return
        const person = await this.db.get<{ invited: number }>(
          "SELECT invited FROM share_people WHERE slug=? AND email=?",
          slug,
          email,
        )
        if (person && (resend || !person.invited)) {
          await edge.post("invite", { email, resend })
          await this.db.run(
            "UPDATE share_people SET invited=1 WHERE slug=? AND email=?",
            slug,
            email,
          )
        }
        return
      }
      const source = await this.source(r.page, r.id)
      if (
        !(await this.db.get(
          "SELECT 1 FROM shares WHERE slug=? AND generation=? AND status<>'deleting'",
          slug,
          generation,
        ))
      )
        return
      if (!(await this.access(r, edge, titleOf(source))) && r.page === docScope) {
        // A Worker deployed before Docs accepts a Doc's access but serves only
        // the Page shell. Upgrade throne's own Worker (setup checks INSTALL_ID)
        // and ask again. Page shares on it keep their storage through the update.
        try {
          await setup(
            this.db,
            this.accounts,
            account,
            r.host,
            r.host.startsWith("share.") ? null : r.slug,
          )
        } catch (e) {
          const known = failure(e)
          throw Error(known === shareErrors.unknown ? shareErrors.workerOutdated : known)
        }
        if (!(await this.access(r, edge, titleOf(source)))) throw Error(shareErrors.workerOutdated)
      }
      // A delete can overtake a slow first access request. Compensate for a late creation.
      if (!(await this.db.get("SELECT 1 FROM shares WHERE slug=? AND status<>'deleting'", slug))) {
        await edge.post("delete")
        return
      }
      const doc = r.page === docScope
      const stamp = doc ? digest(source.title) : await this.stamp(source)
      const { version, skipped } = doc
        ? { version: generation, skipped: [] }
        : await publish(this.call, source, edge)
      await this.db.run(
        "UPDATE shares SET version=?,fingerprint=?,source=?,published_at=?,skipped=? WHERE slug=? AND generation=?",
        version,
        stamp,
        JSON.stringify(source),
        Date.now(),
        JSON.stringify(skipped),
        slug,
        generation,
      )
    })
  }
  /** True when the Worker confirms it speaks this throne's Doc protocol. */
  private async access(r: Row, edge: Edge, title: string) {
    const { visibility, people, anonymousWrite } = config(r)
    const reply = await edge.post<{ protocol?: unknown } | null>("access", {
      base: base(r),
      ...(r.page === docScope ? { kind: "doc" } : {}),
      title,
      owner: "Throne",
      visibility,
      people,
      anonymousWrite,
    })
    return reply?.protocol === docShareProtocol
  }
  private async stamp(s: Source) {
    const host = s.host ?? null
    const file = s.folder ? undefined : await openBytes(this.call, host, s.path)
    return digest(
      JSON.stringify([
        s.title,
        s.events,
        s.folder ? await folderVersion(this.call, host, s.path) : [file?.size, file?.mtime],
      ]),
    )
  }
  async save(
    page: string,
    id: string,
    input: Partial<Config>,
    asker?: Asker,
    local = false,
    approval?: Proposal,
    expected?: string | null,
    /** Asked by the person in throne's own pages, who may share a page whose agent has ended. */
    person = false,
  ) {
    this.writable(page)
    const source = await this.source(page, id),
      old = await this.row(page, id),
      prior = old ? config(old) : undefined
    if (expected !== undefined && (old?.revision ?? null) !== expected)
      throw Error(shareErrors.revision)
    const doc = page === docScope
    const owner = doc ? docScope : await this.ownerFor(page, id, person, old)
    if (!owner || (old && old.owner_ref !== owner && owner !== personOwner))
      throw new ActionError(shareErrors.owner)
    if (owner !== personOwner) await this.checkOwner(page, id, owner)
    const c: Config = {
      account: input.account ?? prior?.account ?? "",
      host: input.host ?? prior?.host ?? "",
      visibility: input.visibility ?? prior?.visibility ?? "private",
      people: input.people ?? prior?.people ?? {},
      anonymousWrite: input.anonymousWrite ?? prior?.anonymousWrite ?? false,
      pushAnonymous: input.pushAnonymous ?? prior?.pushAnonymous ?? false,
    }
    if (
      !["private", "people", "public"].includes(c.visibility) ||
      typeof c.anonymousWrite !== "boolean" ||
      typeof c.pushAnonymous !== "boolean" ||
      typeof c.people !== "object" ||
      Array.isArray(c.people)
    )
      throw new ActionError(shareErrors.options)
    if (doc || c.visibility !== "public") {
      c.anonymousWrite = false
      c.pushAnonymous = false
    }
    const people = Object.entries(c.people)
    if (
      people.some(
        ([email, role]) =>
          !emailPattern.test(email) || /[<>,;"]/u.test(email) || !["view", "edit"].includes(role),
      )
    )
      throw new ActionError(shareErrors.person)
    c.people = Object.fromEntries(
      people.map(([k, v]) => [k.toLowerCase(), doc && c.visibility === "public" ? "view" : v]),
    )
    if (doc && Object.keys(c.people).length !== people.length)
      throw new ActionError(shareErrors.person)
    const hosts = await this.hosts(),
      selected =
        hosts.find((h) => h.host === c.host) ??
        hosts.find(
          (h) =>
            !h.slug &&
            (!c.account || h.account === c.account) &&
            (!c.host || c.host.endsWith("." + h.zone)),
        )
    if (!selected) throw new ActionError(shareErrors.host)
    c.account = selected.account
    c.host ||= selected.host
    if (
      !c.host.endsWith("." + selected.zone) ||
      !/^[a-z0-9][a-z0-9-]{0,62}$/.test(c.host.slice(0, -selected.zone.length - 1))
    )
      throw new ActionError(shareErrors.subdomain)
    const prepared = hosts.some(
      (h) => h.account === c.account && h.host === c.host && (!h.slug || h.slug === old?.slug),
    )
    if (!prepared && !local) throw new ActionError(shareErrors.existing)
    if (old && (old.account !== c.account || old.host !== c.host))
      throw new ActionError(shareErrors.move)
    if (old?.status === "deleting") throw new ActionError(shareErrors.deleting)
    const invited = new Set(
      old
        ? (
            await this.db.all<{ email: string }>(
              "SELECT email FROM share_people WHERE slug=? AND invited=1",
              old.slug,
            )
          ).map((r) => r.email)
        : [],
    )
    const mail =
      c.visibility === "private" ? [] : Object.keys(c.people).filter((e) => !invited.has(e))
    if (mail.length && !selected.sender) throw new ActionError(shareErrors.sender)
    const slug = old?.slug ?? approval?.slug ?? crypto.randomUUID()
    if (
      asker &&
      (doc ||
        !old ||
        Object.keys(c.people).some((e) => !prior?.people[e]) ||
        (c.visibility === "public" && prior?.visibility !== "public") ||
        mail.length ||
        (c.visibility !== "private" &&
          Object.keys(c.people).some((e) => !prior?.people[e] || prior.visibility === "private")) ||
        (c.anonymousWrite && !prior?.anonymousWrite) ||
        (c.pushAnonymous && !prior?.pushAnonymous) ||
        people.some(([e, role]) => role === "edit" && prior?.people[e] !== "edit") ||
        (!old && c.host !== selected.host))
    ) {
      const { entries, total, skipped } = doc
        ? { entries: [], total: 0, skipped: [] }
        : await inventory(this.call, source)
      const account = (await this.accounts.list()).find((a) => a.id === c.account)
      const size =
        total >= 1_000_000
          ? `${(total / 1_000_000).toFixed(1)} MB`
          : `${Math.max(1, Math.ceil(total / 1000))} KB`
      const why = [
        doc
          ? `Share the live Doc “${plain(source.title)}” (${id}).`
          : `Publish ${entries.length} ${entries.length === 1 ? "file" : "files"} (${size}) from ${source.folder ? "the folder " : ""}“${plain(source.path)}” on ${plain(source.host) || "this machine"}.`,
        `The link will be ${base({ host: c.host, slug })} on the Cloudflare account “${plain(account?.label) || "Shared Pages"}”.`,
        c.visibility === "private"
          ? doc
            ? "Only you can open this Doc in throne."
            : "Only you can open this Page in throne."
          : c.visibility === "public"
            ? doc
              ? "Anyone with the link can view this Doc."
              : "Anyone with the link can view the Page and send events."
            : "Only invited people can open the link.",
        ...(c.visibility === "private"
          ? []
          : Object.entries(c.people).map(([email, role]) => `${email} can ${role}.`)),
        mail.length ? `Throne will email ${mail.join(", ")}.` : "No one will get an email.",
        c.visibility === "public" && c.anonymousWrite && "Anyone can change or delete shared data.",
        c.visibility === "public" &&
          c.pushAnonymous &&
          "Anyone can send text directly to the agent’s session.",
        doc
          ? false
          : skipped.length
            ? `Throne will skip ${skipped.map((name) => `“${plain(name)}”`).join(", ")}.`
            : "No files will be skipped.",
      ]
        .filter(Boolean)
        .join("\n")
      if (why.length > 7900) throw new ActionError(shareErrors.limit)
      const dedupe_key = "share:" + digest(JSON.stringify([owner, page, id]))
      return this.db.tx(async () => {
        await this.db.get("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", dedupe_key)
        const current = await this.db.get<{ ask: string }>(
          `SELECT r.ask FROM share_requests r JOIN agent_asks a ON a.id=r.ask WHERE r.page=? AND r.page_id=? AND r.owner_ref=? AND r.superseded=0 AND a.state='open' FOR UPDATE`,
          page,
          id,
          owner,
        )
        if (current) return { ask_id: current.ask }
        // A superseded proposal cannot authorize another save.
        await this.db.run(
          "UPDATE agent_asks SET dedupe_key=NULL WHERE terminal=? AND dedupe_key=? AND state='open'",
          asker.address,
          dedupe_key,
        )
        const { ask } = await this.asks.create(asker, {
          dedupe_key,
          question: `Share ${titleOf(source)} on ${c.host}?`,
          why,
          options: [
            { id: "approve", label: "Share" },
            { id: "deny", label: "Cancel" },
          ],
          allow_other: false,
        })

        await this.db.run(
          "UPDATE share_requests SET superseded=1 WHERE page=? AND page_id=?",
          page,
          id,
        )
        await this.db.run(
          "INSERT INTO share_requests(ask,page,page_id,config,prior,source,owner_ref,local_setup,slug) VALUES (?,?,?,?,?,?,?,?,?)",
          ask.id,
          page,
          id,
          JSON.stringify(c),
          old?.revision ?? null,
          JSON.stringify(source),
          owner,
          local ? 1 : 0,
          slug,
        )
        return { ask_id: ask.id }
      })
    }
    const generation = crypto.randomUUID()
    await this.serial(c.account, () =>
      this.db.tx(async () => {
        if (
          doc &&
          !(await this.db.get("SELECT 1 FROM docs WHERE id=? AND deleted=0 FOR SHARE", id))
        )
          throw new ActionError(shareErrors.doc)
        if (
          approval &&
          (approval.prior !== (old?.revision ?? null) ||
            approval.owner_ref !== owner ||
            location(JSON.parse(approval.source)) !== location(source) ||
            !(await this.db.get(
              "SELECT ask FROM share_requests WHERE ask=? AND superseded=0 FOR UPDATE",
              approval.ask,
            )))
        )
          throw Error(shareErrors.stale)
        const current = await this.db.get<Row>(
          select + " WHERE page=? AND page_id=? FOR UPDATE",
          page,
          id,
        )
        if (current?.status === "deleting") throw Error(shareErrors.deleting)
        if (current?.revision !== old?.revision) throw Error(shareErrors.refresh)
        await this.db.run(
          `INSERT INTO shares(slug,page,page_id,account,host,config,generation,source,owner_ref,revision,local_setup) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(page,page_id) DO UPDATE SET config=excluded.config,generation=excluded.generation,status='pending',error=NULL,revision=excluded.revision,local_setup=excluded.local_setup,attempts=0,retry_at=0,owner_ref=excluded.owner_ref`,
          slug,
          page,
          id,
          c.account,
          c.host,
          JSON.stringify(c),
          generation,
          JSON.stringify(source),
          owner,
          generation,
          local && !prepared ? 1 : 0,
        )
        if (approval) await this.db.run("DELETE FROM share_requests WHERE ask=?", approval.ask)
        await this.db.run("DELETE FROM share_failures WHERE page=? AND page_id=?", page, id)
        for (const row of await this.db.all<{ email: string }>(
          "SELECT email FROM share_people WHERE slug=?",
          slug,
        ))
          if (!Object.hasOwn(c.people, row.email))
            await this.db.run("DELETE FROM share_people WHERE slug=? AND email=?", slug, row.email)
        for (const [email, role] of Object.entries(c.people))
          await this.db.run(
            "INSERT INTO share_people(slug,email,role) VALUES (?,?,?) ON CONFLICT(slug,email) DO UPDATE SET role=excluded.role",
            slug,
            email,
            role,
          )
      }),
    )
    this.disconnect(slug)
    const pending = await this.row(page, id)
    if (!pending || pending.generation !== generation) throw Error(shareErrors.refresh)
    if (asker) {
      this.background("publish:" + generation, () => this.process(pending))
      return {
        status: "pending",
        page: id,
        url: base(pending),
        ...(await this.shortLinks())(pending),
      }
    }
    await this.process(pending)
    return this.list(page, undefined, doc ? id : undefined)
  }
  private active = new Set<string>()
  private async process(r: Row) {
    if (this.active.has(r.generation)) return
    this.active.add(r.generation)
    const { account, host, slug, generation } = r,
      input = { account, host, slug, generation }
    try {
      if (
        !(await this.hosts()).some(
          (h) => h.account === account && h.host === host && (!h.slug || h.slug === slug),
        )
      ) {
        if (!r.local_setup) throw Error(shareErrors.setup)
        await this.run("share-setup", input)
      }
      await this.run("share-publish", input)
      if (config(r).visibility !== "private")
        for (const email of Object.keys(config(r).people))
          await this.run("share-invite", { ...input, email })
      await this.db.run(
        "UPDATE shares SET status='live',error=NULL,attempts=0,retry_at=0 WHERE generation=?",
        generation,
      )
    } catch (e) {
      await this.failed(r, e)
    } finally {
      this.active.delete(generation)
    }
  }
  close() {
    for (const slug of this.docLinks.keys()) this.disconnect(slug)
    for (const slug of this.links.keys()) this.disconnect(slug)
  }
  private disconnect(slug: string) {
    this.docLinks.get(slug)?.close()
    this.docLinks.delete(slug)
    this.links.get(slug)?.close()
    this.links.delete(slug)
    this.changes.delete(slug)
  }
  private async failed(r: Row, e: unknown) {
    const retry =
      Date.now() +
      Math.round(Math.min(300000, 2000 * 2 ** Math.min(8, r.attempts)) * (0.75 + Math.random() / 2))
    await this.db.run(
      "UPDATE shares SET status=?,error=?,attempts=attempts+1,retry_at=? WHERE slug=? AND generation=?",
      r.status === "deleting" ? "deleting" : "failed",
      failure(e).slice(0, 400),
      retry,
      r.slug,
      r.generation,
    )
  }
  async resume(owner: string, page: string, address: string) {
    await this.db.tx(async () => {
      const rows = await this.db.all<{ page: string; page_id: string }>(
        `SELECT page,page_id FROM page_owners WHERE owner_ref=? UNION SELECT page,page_id FROM shares WHERE owner_ref=? UNION SELECT page,page_id FROM share_requests WHERE owner_ref=? AND superseded=0`,
        owner,
        owner,
        owner,
      )
      for (const { page: from, page_id: id } of rows) {
        if (from === page) continue
        const tables = [
          "page_events",
          "page_state",
          "page_state_revisions",
          "page_deletes",
          "share_failures",
          "page_owners",
        ]
        const conflict = await this.db.get(
          `SELECT 1 FROM (${[...tables, "shares", "share_requests"].map((table) => `SELECT page,page_id FROM ${table}`).join(" UNION ALL ")}) dest WHERE page=? AND page_id=? LIMIT 1`,
          page,
          id,
        )
        if (conflict || (await readUiState(this.db)).panes?.[page]?.pages?.[id]) continue
        if (
          await this.db.get(
            "SELECT 1 FROM page_owners WHERE page=? AND page_id=? AND owner_ref<>? UNION ALL SELECT 1 FROM shares WHERE page=? AND page_id=? AND owner_ref<>?",
            from,
            id,
            owner,
            from,
            id,
            owner,
          )
        )
          continue
        for (const table of tables)
          await this.db.run(`UPDATE ${table} SET page=? WHERE page=? AND page_id=?`, page, from, id)
        await movePageTab(this.db, from, page, id, address)
        await this.db.run(
          "UPDATE share_requests SET page=? WHERE owner_ref=? AND page=? AND page_id=?",
          page,
          owner,
          from,
          id,
        )
        const moved = await this.db.get<{ slug: string }>(
          "UPDATE shares SET page=? WHERE owner_ref=? AND page=? AND page_id=? RETURNING slug",
          page,
          owner,
          from,
          id,
        )
        if (moved) this.db.afterCommit(() => this.disconnect(moved.slug))
      }
    })
  }
  async remove(page: string, id?: string, ref?: string) {
    this.writable(page)
    const rows = await this.db.tx(async () => {
      await this.db.run(
        "UPDATE share_requests SET superseded=1 WHERE page=? AND (?::text IS NULL OR page_id=?) AND (?::text IS NULL OR owner_ref=?)",
        page,
        id,
        id,
        ref,
        ref,
      )
      const rows = await this.db.all<Row>(
        `UPDATE shares SET status='deleting',revision=gen_random_uuid()::text,generation=slug||'-delete',retry_at=0 WHERE page=? AND (?::text IS NULL OR page_id=?) AND (?::text IS NULL OR owner_ref=?) RETURNING *,page_id AS id`,
        page,
        id,
        id,
        ref,
        ref,
      )
      await this.db.run(
        "DELETE FROM page_events WHERE share_slug IN (SELECT slug FROM shares WHERE page=? AND status='deleting' AND (?::text IS NULL OR owner_ref=?))",
        page,
        ref,
        ref,
      )
      return rows
    })
    for (const r of rows) {
      this.disconnect(r.slug)
      this.background("delete:" + r.slug, () => this.erase(r))
    }
    return rows.length
  }
  private async erase(r: Row) {
    try {
      if ((await this.hosts()).some((h) => h.host === r.host && (!h.slug || h.slug === r.slug)))
        await (await this.edge(r)).post("delete")
      await this.forget(r.page, r.id, r.slug)
    } catch (e) {
      await this.failed(r, e)
    }
  }
  async forget(page: string, id: string, slug: string) {
    this.writable(page)
    await this.db.tx(async () => {
      if (
        !(
          await this.db.run(
            "DELETE FROM shares WHERE page=? AND page_id=? AND slug=? AND status='deleting'",
            page,
            id,
            slug,
          )
        ).changes
      )
        return
      await this.db.run("DELETE FROM page_deletes WHERE page=? AND page_id=?", page, id)
      await this.db.run(
        "UPDATE page_state SET source='lasso' WHERE page=? AND page_id=? AND scope='shared'",
        page,
        id,
      )
    })
  }
  async resend(page: string, id: string, email: string) {
    this.writable(page)
    const r = await this.row(page, id)
    if (!r || !Object.hasOwn(config(r).people, email) || config(r).visibility === "private")
      throw Error(shareErrors.listed)
    await this.run("share-invite", {
      account: r.account,
      host: r.host,
      slug: r.slug,
      generation: r.generation,
      email,
      resend: crypto.randomUUID(),
    })
  }
  async signout(page: string, id: string) {
    this.writable(page)
    const r = await this.row(page, id)
    if (r) await (await this.edge(r)).post("signout")
  }
  private async settle(req: Proposal) {
    let done = true
    try {
      const ask = await this.asks.get(req.ask)
      if (ask.state === "open" || ask.reopen_until) {
        done = false
        return
      }
      if (ask.state !== "answered" || ask.answer?.choice !== "approve") return
      if (req.superseded) throw Error(shareErrors.superseded)
      const result = await this.save(
        req.page,
        req.page_id,
        JSON.parse(req.config),
        undefined,
        !!req.local_setup,
        req,
      )
      if (Array.isArray(result)) {
        const error = result.find((r) => r.id === req.page_id)?.error
        if (error) await this.asks.reportFailure(req.ask, "Sharing failed and will retry. " + error)
      }
    } catch (e) {
      const reason = "Sharing was not changed. " + failure(e).slice(0, 300)
      await this.db.tx(async () => {
        // A Doc's deletion removes its failures in the same transaction. Wait
        // for it, and record nothing for a Doc that is gone.
        if (
          req.page === docScope &&
          !(await this.db.get("SELECT 1 FROM docs WHERE id=? AND deleted=0 FOR SHARE", req.page_id))
        )
          return
        await this.db.run(
          "INSERT INTO share_failures VALUES(?,?,?) ON CONFLICT(page,page_id) DO UPDATE SET reason=excluded.reason",
          req.page,
          req.page_id,
          reason,
        )
      })
      await this.asks.reportFailure(req.ask, reason)
    } finally {
      if (done) await this.db.run("DELETE FROM share_requests WHERE ask=?", req.ask)
    }
  }
  async tick() {
    if (this.busy) return
    this.busy = true
    try {
      for (const req of await this.db.all<Proposal>("SELECT * FROM share_requests"))
        this.background("ask:" + req.ask, () => this.settle(req))

      const owners = await this.owners?.()
      for (const r of await this.db.all<Row>(select))
        this.background("tick:" + r.slug, () => this.advance(r, owners))
    } finally {
      this.busy = false
    }
  }
  private async advance(r: Row, owners?: Set<string>) {
    if (r.status === "deleting") {
      this.disconnect(r.slug)
      if (r.retry_at <= Date.now()) this.background("delete:" + r.slug, () => this.erase(r))
      return
    }
    // Recover a deletion even if throne stopped between the Doc commit and its change callback.
    const doc =
      r.page === docScope
        ? await this.db.get<{ title: string }>(
            "SELECT title FROM docs WHERE id=? AND deleted=0",
            r.id,
          )
        : undefined
    if (r.page === docScope && !doc) {
      await this.remove(docScope, r.id)
      return
    }
    // Follow the committed configuration, whichever process changed it: a relay
    // opened for an older generation still serves that generation's audience.
    const relay = this.docLinks.get(r.slug)
    if (relay && relay.generation !== r.generation) this.disconnect(r.slug)
    if (r.page !== docScope && owners && !owners.has(r.owner_ref)) {
      this.disconnect(r.slug)
      await this.db.run(
        "UPDATE page_events SET state='held',until=0 WHERE share_slug=? AND state='queued'",
        r.slug,
      )
      return
    }
    if (r.status === "pending") {
      await this.process(r)
      return
    }
    if (r.status === "failed" && r.retry_at <= Date.now()) {
      await this.db.run(
        "UPDATE shares SET status='pending',generation=? WHERE slug=? AND generation=?",
        crypto.randomUUID(),
        r.slug,
        r.generation,
      )
      return
    }
    if (!r.version) return
    if (doc) {
      if (digest(doc.title) !== r.fingerprint && r.status === "live") {
        await this.db.run(
          "UPDATE shares SET generation=?,status='pending' WHERE generation=?",
          crypto.randomUUID(),
          r.generation,
        )
        return
      }
      if (
        // Never stream a Doc against an older access list after a failed publish.
        r.version !== r.generation ||
        !this.docs?.writer ||
        !this.docSockets ||
        this.docLinks.has(r.slug) ||
        config(r).visibility === "private"
      )
        return
      const edge = await this.edge(r)
      if (
        !(await this.db.get(
          "SELECT 1 FROM shares WHERE slug=? AND generation=? AND status<>'deleting'",
          r.slug,
          r.generation,
        ))
      )
        return
      const link = new DocShareLink(
        { slug: r.slug, id: r.id, generation: r.generation },
        edge,
        this.db,
        this.docs,
        this.docSockets,
      )
      this.docLinks.set(r.slug, link)
      link.connect()
      return
    }
    if (!this.links.has(r.slug)) {
      const edge = await this.edge(r)
      if (
        !(await this.db.get(
          "SELECT 1 FROM shares WHERE slug=? AND generation=? AND status<>'deleting'",
          r.slug,
          r.generation,
        ))
      )
        return
      const link = new ShareLink(
        { ...r, pushAnonymous: config(r).pushAnonymous },
        edge,
        this.db,
        this.events,
        this.state,
        this.messages,
      )
      this.links.set(r.slug, link)
      link.connect()
    }
    const source = await this.source(r.page, r.id).catch(() => null)
    if (!source) return
    const stamp = await this.stamp(source).catch(() => null)
    if (!stamp || stamp === r.fingerprint) {
      this.changes.delete(r.slug)
      return
    }
    const change = this.changes.get(r.slug)
    if (change?.stamp !== stamp) this.changes.set(r.slug, { stamp, at: Date.now() })
    else if (Date.now() - change.at >= 3000 && r.status === "live")
      await this.db.run(
        "UPDATE shares SET generation=?,status='pending' WHERE generation=?",
        crypto.randomUUID(),
        r.generation,
      )
  }
}
