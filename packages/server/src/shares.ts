import type { Db } from "@lasso/chat-server/pg"
import type { PageState } from "./page-state.ts"
import type { PageEvents } from "./page-events.ts"
import type { PageMessages } from "./page-messages.ts"
import type { Call } from "./files.ts"
import type { AgentAsks, Asker } from "./agent-asks.ts"
import type { DurableWork, ShareJob } from "./durable.ts"
import { readUiState } from "./api-settings.ts"
import { CfAccounts } from "./cf-accounts.ts"
import { accountKey, setup, type Host } from "./share-setup.ts"
import { digest, Edge, emailPattern, ShareLink } from "./share-edge.ts"
import { publish, type Source } from "./share-publish.ts"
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
const base = (r: Row) => `https://${r.host}/${r.host.startsWith("share.") ? r.slug + "/" : ""}`
const config = (r: Row) => JSON.parse(r.config) as Config
const failure = (e: unknown) => (e instanceof Error ? e.message : "Publishing failed.")
export class Shares {
  private links = new Map<string, ShareLink>()
  private changes = new Map<string, { stamp: string; at: number }>()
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
  private row(page: string, id: string) {
    return this.db.get<Row>(select + " WHERE page=? AND page_id=?", page, id)
  }
  private async source(page: string, id: string): Promise<Source> {
    const opened = (await readUiState(this.db)).panes?.[page]?.pages?.[id]
    const saved = await this.db.get<{ source: string | null }>(
      "SELECT source FROM shares WHERE page=? AND page_id=?",
      page,
      id,
    )
    const pinned = saved?.source ? (JSON.parse(saved.source) as Source) : null
    if (!opened && pinned) return pinned
    if (!opened) throw new ActionError("Open the Page first.")
    if (!("path" in opened))
      throw new ActionError("Address Pages cannot be shared. Open an HTML file or folder.")
    if (
      pinned &&
      (pinned.path !== opened.path ||
        pinned.host !== opened.host ||
        !!pinned.folder !== !!opened.folder)
    )
      throw new ActionError(
        "The Page source changed. Unshare it before choosing a different source.",
      )
    return opened
  }
  private async edge(r: Row) {
    return this.edgeFor(r.slug, r.host, await accountKey(this.db, r.account))
  }
  hosts() {
    return this.db.all<Host>("SELECT * FROM share_hosts ORDER BY host")
  }
  async list(page: string) {
    return Promise.all(
      (await this.db.all<Row>(select + " WHERE page=?", page)).map(async (r) => ({
        id: r.id,
        ...config(r),
        url: base(r),
        status: r.status,
        error: r.error,
        version: r.version,
        held: (await this.db.get<{ n: number }>(
          "SELECT coalesce(sum(coalesce(count,1)),0) AS n FROM page_events WHERE share_slug=? AND state='held' AND audience='anonymous'",
          r.slug,
        ))!.n,
        viewers: this.links.get(r.slug)?.viewers ?? [],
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
    if (!work?.share) throw Error("Durable sharing is unavailable.")
    await work.share(
      job,
      text,
      job + "-" + digest(text) + (input.generation ? "" : crypto.randomUUID()),
    )
  }
  async prepare(account: string, host: string) {
    if (!host.startsWith("share.")) throw Error("Use share followed by your zone.")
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
      await this.access(r, edge, source.title)
      const stamp = await this.stamp(source)
      const version = await publish(this.call, source, edge)
      await this.db.run(
        "UPDATE shares SET version=?,fingerprint=?,source=? WHERE slug=? AND generation=?",
        version,
        stamp,
        JSON.stringify(source),
        slug,
        generation,
      )
    })
  }
  private async access(r: Row, edge: Edge, title: string) {
    const { visibility, people, anonymousWrite } = config(r)
    await edge.post("access", {
      base: base(r),
      title,
      owner: "Lasso",
      visibility,
      people,
      anonymousWrite,
    })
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
  async save(page: string, id: string, input: Partial<Config>, asker?: Asker) {
    const source = await this.source(page, id),
      old = await this.row(page, id),
      prior = old ? config(old) : undefined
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
      throw new ActionError("Check the sharing options.")
    const people = Object.entries(c.people)
    if (
      people.some(
        ([email, role]) =>
          !emailPattern.test(email) || /[<>,;"]/u.test(email) || !["view", "edit"].includes(role),
      )
    )
      throw new ActionError("Enter a valid email and choose view or edit.")
    c.people = Object.fromEntries(people.map(([k, v]) => [k.toLowerCase(), v]))
    const hosts = await this.hosts(),
      selected =
        hosts.find((h) => h.host === c.host) ??
        hosts.find(
          (h) =>
            !h.slug &&
            (!c.account || h.account === c.account) &&
            (!c.host || c.host.endsWith("." + h.zone)),
        )
    if (!selected) throw new ActionError("Set up a host in Settings › Cloudflare.")
    c.account = selected.account
    c.host ||= selected.host
    if (
      !c.host.endsWith("." + selected.zone) ||
      !/^[a-z0-9][a-z0-9-]{0,62}$/.test(c.host.slice(0, -selected.zone.length - 1))
    )
      throw new ActionError("Choose a valid subdomain.")
    if (old && (old.account !== c.account || old.host !== c.host))
      throw new ActionError("Unshare before changing hosts.")
    if (old?.status === "deleting") throw new ActionError("Unsharing is in progress.")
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
    if (mail.length && !selected.sender)
      throw new ActionError(
        "Enable Email Sending for " +
          selected.zone +
          " and check the host in Settings › Cloudflare.",
      )
    if (
      asker &&
      ((c.visibility === "public" && prior?.visibility !== "public") ||
        mail.length ||
        (c.visibility !== "private" &&
          Object.keys(c.people).some((e) => !prior?.people[e] || prior.visibility === "private")) ||
        (c.anonymousWrite && !prior?.anonymousWrite) ||
        (c.pushAnonymous && !prior?.pushAnonymous) ||
        people.some(([e, role]) => role === "edit" && prior?.people[e] !== "edit") ||
        (!old && c.host !== selected.host))
    ) {
      const why = `${c.visibility === "public" ? "Anyone with the link can view and send events." : "Visibility is " + c.visibility + "."} ${c.anonymousWrite ? "Strangers can change shared data." : ""} ${c.pushAnonymous ? "Anonymous events can enter the session." : ""} ${mail.length ? "Invite by email: " + mail.join(", ") : "No invitations."} Access: ${JSON.stringify(c.people)}. ${source.folder ? "All visible files in the folder will be published." : ""}`
      if (why.length > 7900) throw new ActionError("Invite fewer people at once.")
      const { ask } = await this.asks.create(asker, {
        question: `Share ${source.title.slice(0, 200)} on ${c.host}?`,
        why,
        options: [
          { id: "approve", label: "Share" },
          { id: "deny", label: "Cancel" },
        ],
        allow_other: false,
      })
      await this.db.run(
        "INSERT INTO share_requests VALUES (?,?,?,?,?,?)",
        ask.id,
        page,
        id,
        JSON.stringify(c),
        old?.generation ?? null,
        JSON.stringify(source),
      )
      return { ask_id: ask.id }
    }
    const slug = old?.slug ?? crypto.randomUUID(),
      generation = crypto.randomUUID()
    await this.serial(c.account, () =>
      this.db.tx(async () => {
        if ((await this.row(page, id))?.generation !== old?.generation)
          throw Error("Sharing changed. Refresh and try again.")
        await this.db.run(
          `INSERT INTO shares(slug,page,page_id,account,host,config,generation,source) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(page,page_id) DO UPDATE SET config=excluded.config,generation=excluded.generation,status='pending',error=NULL`,
          slug,
          page,
          id,
          c.account,
          c.host,
          JSON.stringify(c),
          generation,
          JSON.stringify(source),
        )
        await this.db.run("UPDATE share_people SET role=NULL WHERE slug=?", slug)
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
    await this.process((await this.row(page, id))!)
    return this.list(page)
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
      )
        await this.run("share-setup", input)
      await this.run("share-publish", input)
      if (config(r).visibility !== "private")
        for (const email of Object.keys(config(r).people))
          await this.run("share-invite", { ...input, email })
      await this.db.run("UPDATE shares SET status='live',error=NULL WHERE generation=?", generation)
    } catch (e) {
      await this.db.run(
        "UPDATE shares SET status='failed',error=? WHERE generation=?",
        failure(e).slice(0, 400),
        generation,
      )
    } finally {
      this.active.delete(generation)
    }
  }
  close() {
    for (const slug of this.links.keys()) this.disconnect(slug)
  }
  private disconnect(slug: string) {
    this.links.get(slug)?.close()
    this.links.delete(slug)
    this.changes.delete(slug)
  }
  async remove(page: string, id?: string) {
    await this.db.run(
      "DELETE FROM share_requests WHERE page=? AND (?::text IS NULL OR page_id=?)",
      page,
      id,
      id,
    )
    for (const r of await this.db.all<Row>(
      select + " WHERE page=? AND (?::text IS NULL OR page_id=?)",
      page,
      id,
      id,
    ))
      await this.serial(r.account, async () => {
        this.disconnect(r.slug)
        await this.db.run(
          "UPDATE shares SET status='deleting',generation=? WHERE slug=?",
          crypto.randomUUID(),
          r.slug,
        )
        if ((await this.hosts()).some((h) => h.host === r.host && (!h.slug || h.slug === r.slug)))
          await (await this.edge(r)).post("delete")
        await this.db.tx(async () => {
          await this.db.run("DELETE FROM shares WHERE slug=?", r.slug)
          await this.db.run("DELETE FROM page_deletes WHERE page=? AND page_id=?", r.page, r.id)
          await this.db.run(
            "UPDATE page_state SET source='lasso' WHERE page=? AND page_id=? AND scope='shared'",
            r.page,
            r.id,
          )
        })
      })
  }
  async resend(page: string, id: string, email: string) {
    const r = await this.row(page, id)
    if (!r || !Object.hasOwn(config(r).people, email) || config(r).visibility === "private")
      throw Error("Choose a listed person.")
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
    const r = await this.row(page, id)
    if (r) await (await this.edge(r)).post("signout")
  }
  async tick() {
    if (this.busy) return
    this.busy = true
    try {
      for (const req of await this.db.all<{
        ask: string
        page: string
        page_id: string
        config: string
        prior: string | null
        source: string
      }>("SELECT * FROM share_requests")) {
        const ask = await this.asks.get(req.ask).catch(() => undefined)
        if (ask?.state === "open") continue
        if (
          ask?.state === "answered" &&
          JSON.stringify(await this.source(req.page, req.page_id).catch(() => null)) ===
            req.source &&
          ask.answer?.choice === "approve" &&
          ((await this.row(req.page, req.page_id))?.generation ?? null) === req.prior
        )
          await this.save(req.page, req.page_id, JSON.parse(req.config))
        await this.db.run("DELETE FROM share_requests WHERE ask=?", req.ask)
      }
      for (const r of await this.db.all<Row>(select)) {
        if (r.status === "deleting") {
          await this.remove(r.page, r.id).catch(() => {})
          continue
        }
        if (r.status === "pending") {
          void this.process(r)
          continue
        }
        if (!r.version) continue
        if (!this.links.has(r.slug)) {
          const link = new ShareLink(
            { ...r, pushAnonymous: config(r).pushAnonymous },
            await this.edge(r),
            this.db,
            this.events,
            this.state,
            this.messages,
          )
          this.links.set(r.slug, link)
          link.connect()
        }
        const source = await this.source(r.page, r.id).catch(() => null)
        if (!source) continue
        const stamp = await this.stamp(source).catch(() => null)
        if (!stamp || stamp === r.fingerprint) {
          this.changes.delete(r.slug)
          continue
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
    } finally {
      this.busy = false
    }
  }
}
