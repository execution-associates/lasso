// The log: everything that passes through lasso, kept and searchable. What is
// pushed in (webhooks, MCP events, channels), the messages agents, bots, Duet
// and the person send one another, and the calls agents make through the MCP
// gateway. settings.ts says what is kept; clean.ts takes out what must not be.
//
// `record` joins the caller's transaction, so what was accepted is in the log.
// `later` is for what must never wait on the log or fail with it (a tool
// call): a bounded queue in memory, whose overflow is counted and shown.
import type { Db } from "@lasso/chat-server/pg"
import { cleanText, excludedBy, type Mask } from "./clean.ts"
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
  /** Where it came in: `mcp:<server>`, `channel:<name>`, `webhook:<id>`, `chat`, `agents`, `duet`. */
  readonly source: string
  /** The source's own id for it: the same one again is kept once. */
  readonly externalId?: string | undefined
  /** `agent:<address>`, `bot:<name>`, `duet:<channel>`, `server:<id>`, or a person. */
  readonly from: string
  readonly to: string
  readonly thread?: string | undefined
  readonly title?: string | undefined
  readonly text: string
  readonly data?: unknown
  readonly namesOnly?: boolean
}

/** What the rest of lasso is handed to write to the log. Neither ever throws. */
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
}

export interface LogEntry {
  readonly id: number
  readonly at: string
  readonly kind: LogKind
  readonly source: string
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
  readonly who?: string | undefined
  readonly since?: number | undefined
  readonly until?: number | undefined
  readonly before?: number | undefined
  readonly limit?: number | undefined
}

/** Whose view of the log: everything, or one bot's own. */
export type LogView = { readonly bot?: string }

const queueCap = 2000
const queueBytes = 64 * 1024 * 1024
const columns =
  "id, at, kind, source, external_id, from_who, to_who, thread, title, data, state, why, cut"

const entryOf = (row: Row): LogEntry => ({
  id: row.id,
  at: new Date(row.at).toISOString(),
  kind: row.kind,
  source: row.source,
  from: row.from_who,
  to: row.to_who,
  ...(row.thread === null ? {} : { thread: row.thread }),
  ...(row.title === "" ? {} : { title: row.title }),
  state: row.state,
  ...(row.why === null ? {} : { why: row.why }),
})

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
  /** Entries the queue had no room for, or the database refused, since this lasso started. */
  dropped = 0

  constructor(
    private readonly db: Db,
    /** The secrets lasso knows; undefined until they are first read. */
    private readonly masks: () => ReadonlyArray<Mask> | undefined = () => [],
    private readonly now: () => number = Date.now,
  ) {}

  /** The settings, read again when another lasso on this database may have changed them. */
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

  /** Keeps an entry, in the caller's transaction. Its id; undefined when its kind is off. */
  async record(entry: NewEntry): Promise<number | undefined> {
    const settings = await this.settings()
    if (!settings.kinds[entry.kind]) return undefined
    const masks = this.masks()
    // jsonb takes neither a NUL nor half a surrogate pair.
    const data =
      entry.data === undefined
        ? ""
        : JSON.stringify(entry.data, (_key, value: unknown) =>
            typeof value === "string"
              ? value.replaceAll("\0", "").replace(/\p{Surrogate}/gu, "\ufffd")
              : value,
          )
    const title = entry.title ?? ""
    const excluded = excludedBy(
      [entry.from, entry.to, entry.thread ?? "", title, entry.text, data].join("\n"),
      settings.exclusions,
    )
    // A tool answers with anything at all: not kept while the secrets to look for are unknown.
    const unready = entry.kind === "tool_call" && masks === undefined
    const bare = excluded !== undefined || entry.namesOnly === true || unready
    const text = cleanText(bare ? "" : entry.text, masks ?? [])
    const clean = cleanText(bare ? "" : data, masks ?? [])
    const head = cleanText(excluded === undefined ? title.slice(0, 1000) : "", masks ?? [])
    const state: LogState =
      excluded !== undefined
        ? "excluded"
        : bare
          ? "names"
          : text.masked || clean.masked || head.masked
            ? "masked"
            : "full"
    let kept: string | null = null
    if (clean.text !== "") {
      try {
        kept = clean.cut ? null : JSON.stringify(JSON.parse(clean.text))
      } catch {
        kept = null
      }
    }
    // An excluded entry says that something came, never who sent it.
    const hide = excluded !== undefined
    const row = await this.db.get<{ id: number }>(
      `INSERT INTO log_entries
         (at,kind,source,external_id,from_who,to_who,thread,title,body,data,state,why,cut)
       VALUES (?,?,?,?,?,?,?,?,?,?::jsonb,?,?,?)
       ON CONFLICT (source,external_id) WHERE external_id IS NOT NULL DO NOTHING RETURNING id`,
      entry.at ?? this.now(),
      entry.kind,
      entry.source,
      entry.externalId ?? null,
      hide ? "" : entry.from,
      hide ? "" : entry.to,
      hide ? null : (entry.thread ?? null),
      head.text,
      text.text,
      kept,
      state,
      excluded ?? (unready ? "lasso's secrets were not read yet" : null),
      text.cut || clean.cut ? 1 : 0,
    )
    if (row) return row.id
    return (
      await this.db.get<{ id: number }>(
        "SELECT id FROM log_entries WHERE source=? AND external_id=?",
        entry.source,
        entry.externalId,
      )
    )?.id
  }

  /** `keep` says how much of it is kept, by the settings at the time it is written. */
  later(entry: NewEntry, keep?: (settings: LogSettings) => Keep): void {
    const bytes = entry.text.length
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

  /** What `later` holds, written. */
  async flush(): Promise<void> {
    while (this.writing) await this.writing
  }

  // ---- reading -----------------------------------------------------------------

  /**
   * A bot's own: what it sent or was sent. Its chats are left out when others
   * than the owner can write to it, as one person's words are not another's
   * (history_read answers those by conversation).
   */
  private async scope(view: LogView): Promise<{ sql: string; params: string[] }> {
    if (view.bot === undefined) return { sql: "", params: [] }
    const settings = await this.settings()
    if (settings.wholeLogBots.includes(view.bot)) return { sql: "", params: [] }
    const who = `bot:${view.bot}`
    const others = await this.db.get(
      `SELECT 1 FROM chat_grants g JOIN chat_bots b ON b.id=g.bot_id
         WHERE b.name=? OFFSET 1 LIMIT 1`,
      view.bot,
    )
    return {
      sql: ` AND (from_who=? OR to_who=?)${others ? " AND source<>'chat'" : ""}`,
      params: [who, who],
    }
  }

  async search(
    query: LogQuery,
    view: LogView = {},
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
    if (query.source) add("source ILIKE ?", like(query.source))
    if (query.who) add("(from_who || ' ' || to_who) ILIKE ?", like(query.who))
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
        : await run(
            "(words @@ websearch_to_tsquery('english',?) OR (title || ' ' || from_who || ' ' || to_who) ILIKE ?)",
            [text, like(text)],
          )
    // Nothing by its words: part of a word, an id, an address.
    if (rows.length === 0 && text.length >= 3)
      rows = await run("(title || ' ' || body) ILIKE ?", [like(text)])
    const page = rows.slice(0, limit)
    return {
      entries: page.map((row) => ({ ...entryOf(row), snippet: row.snippet })),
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
        ...entryOf(row),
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
