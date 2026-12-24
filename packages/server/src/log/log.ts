// The log: everything that passes through throne, kept and searchable. What is
// pushed in (webhooks, MCP events, channels), the messages agents, bots, Duet
// and the person send one another, and the calls agents make through the MCP
// gateway. settings.ts says what is kept; clean.ts takes out what must not be.
//
// `record` joins the caller's transaction, so what was accepted is in the log.
// `later` is for what must never wait on the log or fail with it (a tool
// call): a bounded queue in memory, whose overflow is counted and shown.
import type { Db } from "@throne/chat-server/pg"
import { createHash } from "node:crypto"
import type { Caller } from "../gateway/registry.ts"
import { timeOr } from "../push/match.ts"
import { cleanData, cleanText, excludedBy, type Mask } from "./clean.ts"
import {
  changeLogSettings,
  type Keep,
  defaultLogSettings,
  type LogKind,
  type LogSettings,
  type LogSettingsInput,
  readLogSettings,
} from "./settings.ts"

/** Whole; something taken out of it; kept out by an exclusion; without its content by a setting. */
export type LogState = "full" | "masked" | "excluded" | "names"

export interface NewEntry {
  readonly at?: number
  readonly kind: LogKind
  /** Where it came in: `mcp:<server>`, `channel:<name>`, `webhook:<id>`, `chat`, `agents`, `duet`, `project`. */
  readonly source: string
  /** What the source is called, when `source` does not say: an exclusion may name it. */
  readonly via?: string | undefined
  /** The source's own id for it: the same one again is kept once. */
  readonly externalId?: string | undefined
  /** `agent:<address>`, `bot:<name>`, `duet:<channel>`, `project:<name>`, `server:<id>`, or a person. */
  readonly from: string
  readonly to: string
  readonly thread?: string | undefined
  readonly title?: string | undefined
  readonly text: string
  readonly data?: unknown
  readonly namesOnly?: boolean
}

/** What the rest of throne is handed to write to the log. Neither ever throws. */
export interface LogSink {
  later(entry: NewEntry, keep?: (settings: LogSettings) => Keep): void
}

interface Row {
  id: number
  at: number
  kind: LogKind
  source: string
  external_id: string | null
  from_who: string
  to_who: string
  thread: string | null
  title: string
  body: string
  data: unknown
  state: LogState
  why: string | null
  cut: number
  via: string | null
}

export interface LogEntry {
  readonly id: number
  readonly at: string
  readonly kind: LogKind
  readonly source: string
  /** What the webhook it came by is called now. */
  readonly via?: string
  readonly from: string
  readonly to: string
  readonly thread?: string
  readonly title?: string
  readonly state: LogState
  /** The exclusion that kept it out, or why it has no content. */
  readonly why?: string
}
export interface LogHit extends LogEntry {
  readonly snippet: string
}
export interface LogWhole extends LogEntry {
  readonly untrusted: true
  readonly text: string
  readonly data?: unknown
  readonly cut?: true
}

export interface LogQuery {
  readonly query?: string | undefined
  readonly kinds?: ReadonlyArray<LogKind> | undefined
  readonly source?: string | undefined
  /** Exactly this source, and exactly this receiver. */
  readonly in?: string | undefined
  readonly to?: string | undefined
  readonly who?: string | undefined
  readonly since?: number | undefined
  readonly until?: number | undefined
  readonly before?: number | undefined
  readonly limit?: number | undefined
}

/** Whose view of the log: everything, or one bot's own. */
export type LogView = { readonly bot?: string }

const searchMs = 5000
const queueCap = 2000
const queueBytes = 64 * 1024 * 1024
const columns =
  "id, at, kind, source, external_id, from_who, to_who, thread, title, data, state, why, cut, (SELECT p.name FROM push_sources p WHERE log_entries.source='webhook:' || p.id) AS via"

/** `who`: whose view it is, told of itself alone where a push went to others too. */
const entryOf = (row: Row, who?: string): LogEntry => ({
  id: row.id,
  at: new Date(row.at).toISOString(),
  kind: row.kind,
  source: row.source,
  ...(row.via === null ? {} : { via: row.via }),
  from: row.from_who,
  to: who !== undefined && row.to_who.split(" ").includes(who) ? who : row.to_who,
  ...(row.thread === null ? {} : { thread: row.thread }),
  ...(row.title === "" ? {} : { title: row.title }),
  state: row.state,
  ...(row.why === null ? {} : { why: row.why }),
})

// As the trigram indexes spell them (schema.ts).
const namesSql = "(source || ' ' || from_who || ' ' || to_who)"
const partsSql = "(title || ' ' || body)"
const like = (value: string) => `%${value.replace(/[\\%_]/g, "\\$&")}%`

export class EventLog implements LogSink {
  private held: LogSettings = defaultLogSettings
  private readAt = 0
  private readonly queue: Array<{
    entry: NewEntry
    bytes: number
    keep: ((settings: LogSettings) => Keep) | undefined
  }> = []
  private bytes = 0
  private writing: Promise<void> | undefined
  /** Entries the queue had no room for, or the database refused, since this throne started. */
  dropped = 0

  constructor(
    private readonly db: Db,
    /** The secrets throne knows; undefined until they are first read. */
    private readonly masks: () => ReadonlyArray<Mask> | undefined = () => [],
    private readonly now: () => number = Date.now,
    /** The bot whose terminal this is, null for an agent's, undefined when throne cannot tell. */
    readonly botAt: (address: string) => string | null | undefined = () => null,
  ) {}

  /**
   * The caller as whoever it is: a bot's own terminal, or an agent working for
   * it, is the bot, which may do no more by asking from there. Undefined for a
   * terminal throne cannot place.
   */
  acting(caller: Caller): Caller | undefined {
    if (!caller.principal?.startsWith("agent:")) return caller
    const bot = this.botAt(caller.principal.slice(6))
    return bot === undefined
      ? undefined
      : bot === null
        ? caller
        : { ...caller, principal: `bot:${bot}` }
  }

  /** Who is behind a call. A bot's own terminal is the bot, whichever way it asked. */
  who(caller: Caller | undefined): string {
    const principal = caller?.principal
    if (principal?.startsWith("agent:")) {
      const bot = this.botAt(principal.slice(6))
      return bot ? `bot:${bot}` : principal
    }
    return principal ?? (caller?.client === "Duet" ? "duet:Claude" : (caller?.email ?? "you"))
  }

  /** The settings, read again when another throne on this database may have changed them. */
  async settings(fresh = false): Promise<LogSettings> {
    if (fresh || this.now() - this.readAt > 5000) {
      this.held = await readLogSettings(this.db)
      this.readAt = this.now()
    }
    return this.held
  }

  async change(input: LogSettingsInput): Promise<LogSettings> {
    this.held = await changeLogSettings(this.db, input)
    this.readAt = this.now()
    return this.held
  }

  /**
   * What of something may leave for a model outside: nothing of what an
   * exclusion keeps out, and the rest without secrets, codes and card numbers.
   */
  async forOutside(given: {
    readonly names: ReadonlyArray<string>
    readonly text: string
    readonly data?: unknown
    readonly facts?: unknown
  }): Promise<{ readonly why: string } | { readonly text: string; readonly facts: unknown }> {
    const { exclusions } = await this.settings()
    const all = [
      ...given.names,
      given.text,
      JSON.stringify(given.data) ?? "",
      JSON.stringify(given.facts) ?? "",
    ]
    if (excludedBy(all.join("\n"), exclusions) !== undefined)
      return { why: "kept out by an exclusion" }
    const masks = this.masks()
    if (masks === undefined) return { why: "throne's secrets were not read yet" }
    const facts = given.facts === undefined ? { data: {} } : cleanData(given.facts, masks)
    if (facts === undefined) return { why: "its facts are too big to look through" }
    return { text: cleanText(given.text, masks).text, facts: facts.data }
  }

  /** Text with throne's secrets, codes and card numbers taken out; none of it while they are unknown. */
  async masked(text: string): Promise<string> {
    const masks = this.masks()
    return masks === undefined ? "" : cleanText(text, masks).text
  }

  /** Keeps an entry, in the caller's transaction. Its id; undefined when its kind is off. */
  async record(entry: NewEntry): Promise<number | undefined> {
    const settings = await this.settings()
    if (!settings.kinds[entry.kind]) return undefined
    const masks = this.masks()
    const title = entry.title ?? ""
    const names = [entry.source, entry.via ?? "", entry.from, entry.to, entry.thread ?? "", title]
    const excluded =
      settings.exclusions.length === 0
        ? undefined
        : excludedBy(
            [...names, entry.text, JSON.stringify(entry.data) ?? ""].join("\n"),
            settings.exclusions,
          )
    // Nothing is kept of what it says while the secrets to look for are unknown.
    const bare = excluded !== undefined || entry.namesOnly === true || masks === undefined
    const text = cleanText(bare ? "" : entry.text, masks ?? [])
    const data = bare || entry.data === undefined ? undefined : cleanData(entry.data, masks ?? [])
    const lost = !bare && entry.data !== undefined && data === undefined
    // An excluded entry says that something came, never who sent it.
    const hide = excluded !== undefined
    const short = (value: string) => cleanText(value, masks ?? []).text.slice(0, 1000)
    const kept = {
      from: hide ? "" : short(entry.from),
      to: hide ? "" : short(entry.to),
      thread: hide || entry.thread === undefined ? null : short(entry.thread),
      // Without the secrets a title could hold one; a tool's name is how its call is known.
      title: hide || (masks === undefined && entry.kind !== "tool_call") ? "" : short(title),
    }
    const state: LogState =
      excluded !== undefined
        ? "excluded"
        : bare
          ? "names"
          : text.masked || data?.masked === true || kept.title !== title.slice(0, 1000)
            ? "masked"
            : "full"
    // The sender's own id may be anything at all: only ever compared.
    const external =
      entry.externalId === undefined
        ? null
        : createHash("sha256").update(entry.externalId).digest("base64url")
    const row = await this.db.get<{ id: number }>(
      `INSERT INTO log_entries
         (at,kind,source,external_id,from_who,to_who,thread,title,body,data,state,why,cut)
       VALUES (?,?,?,?,?,?,?,?,?,?::jsonb,?,?,?)
       ON CONFLICT (source,external_id) WHERE external_id IS NOT NULL DO NOTHING RETURNING id`,
      timeOr(entry.at, this.now()),
      entry.kind,
      entry.source,
      external,
      kept.from,
      kept.to,
      kept.thread,
      kept.title,
      text.text,
      data === undefined ? null : JSON.stringify(data.data),
      state,
      excluded ?? (masks === undefined ? "throne's secrets were not read yet" : null),
      text.cut || lost ? 1 : 0,
    )
    if (row) return row.id
    return (
      await this.db.get<{ id: number }>(
        "SELECT id FROM log_entries WHERE source=? AND external_id=?",
        entry.source,
        external,
      )
    )?.id
  }

  /** `keep` says how much of it is kept, by the settings at the time it is written. */
  later(entry: NewEntry, keep?: (settings: LogSettings) => Keep): void {
    let bytes: number
    try {
      bytes = entry.text.length + (JSON.stringify(entry.data)?.length ?? 0)
    } catch {
      // Nested past what can be written down.
      this.dropped++
      return
    }
    if (this.queue.length >= queueCap || this.bytes + bytes > queueBytes) {
      this.dropped++
      return
    }
    this.queue.push({ entry: { ...entry, at: entry.at ?? this.now() }, bytes, keep })
    this.bytes += bytes
    // Outside the caller's transaction, if it is in one: this must not roll back or wait with it.
    this.writing ??= new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => this.write())
      .finally(() => {
        this.writing = undefined
      })
  }

  private async write(): Promise<void> {
    for (let next = this.queue.shift(); next; next = this.queue.shift()) {
      this.bytes -= next.bytes
      try {
        const how = next.keep?.(await this.settings()) ?? "full"
        if (how !== "off") await this.record({ ...next.entry, namesOnly: how === "names" })
      } catch (error) {
        this.dropped++
        console.log(`log: an entry was not kept: ${error instanceof Error ? error.message : error}`)
      }
    }
  }

  /** What `later` holds, written: before a check of it, and as throne stops. */
  async flush(): Promise<void> {
    while (this.writing) await this.writing
  }

  // ---- reading -----------------------------------------------------------------

  /**
   * A bot's own: what it sent or was sent. Never its chats: several people may
   * write to it, or have, and one's words are not another's (history_read
   * answers those by conversation).
   */
  private async scope(view: LogView): Promise<{ sql: string; params: string[]; who?: string }> {
    if (view.bot === undefined) return { sql: "", params: [] }
    if ((await this.settings()).wholeLogBots.includes(view.bot)) return { sql: "", params: [] }
    const who = `bot:${view.bot}`
    // A push several routes took is to each of them.
    return {
      sql: " AND (from_who=? OR to_who=? OR (kind='push' AND ?=ANY(string_to_array(to_who,' ')))) AND source<>'chat'",
      params: [who, who, who],
      who,
    }
  }

  /** At most `searchMs`: a search must never keep the connections chat and events need. */
  search(
    query: LogQuery,
    view: LogView = {},
  ): Promise<{ entries: ReadonlyArray<LogHit>; next?: number }> {
    return this.db.tx(async () => {
      await this.db.get("SELECT set_config('statement_timeout', ?, true)", String(searchMs))
      return this.find(query, view)
    })
  }

  private async find(
    query: LogQuery,
    view: LogView,
  ): Promise<{ entries: ReadonlyArray<LogHit>; next?: number }> {
    const limit = Math.min(Math.max(1, Math.trunc(query.limit ?? 20)), 100)
    const scope = await this.scope(view)
    const where: string[] = []
    const params: Array<string | number> = []
    const add = (sql: string, ...given: Array<string | number>) => {
      where.push(sql)
      params.push(...given)
    }
    if (query.kinds?.length)
      add("kind IN (SELECT jsonb_array_elements_text(?::jsonb))", JSON.stringify(query.kinds))
    // The first of each pair is what the index answers; the second, that it was that name.
    if (query.source)
      // Or the webhook's name, which it has by its id.
      add(
        `((${namesSql} ILIKE ? AND source ILIKE ?)
           OR source IN (SELECT 'webhook:' || id FROM push_sources WHERE name ILIKE ?))`,
        like(query.source),
        like(query.source),
        like(query.source.replace(/^(?:push|webhook):/, "")),
      )
    if (query.in !== undefined) add("source=?", query.in)
    if (query.to !== undefined) add("to_who=?", query.to)
    if (query.who)
      add(
        `${namesSql} ILIKE ? AND (from_who ILIKE ? OR to_who ILIKE ?)`,
        like(query.who),
        like(query.who),
        like(query.who),
      )
    if (query.since !== undefined) add("at>=?", query.since)
    if (query.until !== undefined) add("at<=?", query.until)
    if (query.before !== undefined) add("id<?", query.before)
    const text = query.query?.trim().slice(0, 1000) ?? ""
    const run = (match: string, given: string[]) =>
      this.db.all<Row & { snippet: string }>(
        `SELECT ${columns}, ${
          text === ""
            ? "left(body,300)"
            : `ts_headline('english',left(body,20000),websearch_to_tsquery('english',?),
                 'MaxFragments=2,MaxWords=30,MinWords=10,ShortWord=0,StartSel=**,StopSel=**')`
        } AS snippet
         FROM log_entries WHERE ${[...where, match].join(" AND ")}${scope.sql}
         ORDER BY id DESC LIMIT ?`,
        ...(text === "" ? [] : [text]),
        ...params,
        ...given,
        ...scope.params,
        limit + 1,
      )
    let rows =
      text === ""
        ? await run("true", [])
        : await run("words @@ websearch_to_tsquery('english',?)", [text])
    // Nothing by its words: part of a name, of a word, of an id. One at a time, each its own index.
    for (const part of [namesSql, partsSql])
      if (rows.length === 0 && text.length >= 3) rows = await run(`${part} ILIKE ?`, [like(text)])
    const page = rows.slice(0, limit)
    return {
      entries: page.map((row) => ({ ...entryOf(row, scope.who), snippet: row.snippet })),
      ...(rows.length > limit ? { next: page.at(-1)!.id } : {}),
    }
  }

  async read(id: number, view: LogView = {}): Promise<LogWhole | undefined> {
    const scope = await this.scope(view)
    const row = await this.db.get<Row>(
      `SELECT ${columns}, body FROM log_entries WHERE id=?${scope.sql}`,
      id,
      ...scope.params,
    )
    return (
      row && {
        ...entryOf(row, scope.who),
        untrusted: true,
        text: row.body,
        ...(row.data === null ? {} : { data: row.data }),
        ...(row.cut ? { cut: true } : {}),
      }
    )
  }

  async delete(ids: ReadonlyArray<number>): Promise<number> {
    return (
      await this.db.run(
        "DELETE FROM log_entries WHERE id IN (SELECT value::bigint FROM jsonb_array_elements_text(?::jsonb))",
        JSON.stringify(ids),
      )
    ).changes
  }

  /** Deletes what is older than its kind is kept, a part at a time. */
  async prune(): Promise<number> {
    const settings = await this.settings(true)
    let gone = 0
    for (const [kind, days] of Object.entries(settings.keepDays)) {
      if (days === null) continue
      for (;;) {
        const { changes } = await this.db.run(
          `DELETE FROM log_entries WHERE id IN
             (SELECT id FROM log_entries WHERE kind=? AND at<? ORDER BY at LIMIT 1000)`,
          kind,
          this.now() - days * 86_400_000,
        )
        gone += changes
        if (changes < 1000) break
      }
    }
    return gone
  }
}
