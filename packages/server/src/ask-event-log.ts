// The ask event log: one JSON line for every change of an ask, an agent's
// (agent-asks.ts) or a bot's (chat's), appended to
// `<state dir>/ask-events/<UTC date>.jsonl`, so a local reader (Intake, for
// Duet) can follow every ask as it happens without a login or the network.
//
// The database's trigger (`ask_event`, schema.ts) records each change in
// `ask_events` within the transaction that makes it, so no change is missed,
// whichever code path makes it. `drain` moves those rows to the file and
// deletes them: a row deleted is a line written, and a line written before a
// crash that kept its row is recognised by its event id and not written twice.
// Lines land in the file of the day they are written, so a reader of today's
// file sees each the moment it is.
//
// The kinds: raised, revised, answered, dismissed, reopened, expired and
// withdrawn. throne's "dropped" is dismissed. An ask that throne closes on its
// asker's behalf (the agent was closed or is gone, its dialog was answered in
// its terminal, the person lost the bot, the bot's session moved past an
// approval) is withdrawn or expired with `settled_by: "throne"` and a `reason`.
//
// The folder is 0700 and each file 0600. Files older than 30 days are deleted.
// The switch is THRONE_ASK_EVENT_LOG (Settings › Notifications › Advanced): off, changes are
// dropped unwritten.
//
// Each change is also handed to `onChange` inside the same transaction, the
// file's switch on or off: main.ts makes it the jobs' `ask_changed` event, so
// a row taken is an event recorded, never one lost or doubled.
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, writeSync } from "node:fs"
import { readFile, readdir, unlink } from "node:fs/promises"
import { join } from "node:path"
import type { Db } from "@throne/chat-server/pg"
import { FORMER_NAME } from "@throne/protocol"

export type AskEventKind =
  | "raised"
  | "revised"
  | "answered"
  | "dismissed"
  | "reopened"
  | "expired"
  | "withdrawn"

/** Who settled an ask: the person, the asker itself, its deadline, or throne on the asker's behalf. */
export type SettledBy = "person" | "asker" | "expiry" | "throne"

export interface AskEventLine {
  readonly event_id: string
  readonly kind: AskEventKind
  readonly at: string
  readonly ask_id: string
  readonly source: "agent" | "bot"
  readonly asker:
    | { readonly agent: string; readonly title: string; readonly page?: string }
    | { readonly bot: string }
  readonly question: string
  readonly why: string | null
  readonly category: string
  readonly options: ReadonlyArray<{ id: string; label: string; url?: string }>
  readonly allow_other: boolean
  /** Throne's own notice: it asks nothing and takes no answer. */
  readonly alert?: boolean
  readonly state: "open" | "answered" | "dismissed" | "expired" | "withdrawn"
  readonly revision: number
  readonly task?: string
  readonly deadline?: string
  readonly answer?: { choice: string; label: string; url?: string } | { other: string }
  readonly settled_by?: SettledBy
  readonly reason?: string
}

/**
 * Names who closes the asks the current transaction closes, when that is
 * throne on the asker's behalf: `reason` says why. Call it inside `db.tx`.
 */
export const askedBy = async (db: Db, reason: string): Promise<void> => {
  await db.get("SELECT set_config('lasso.ask_by', ?, true) AS v", `throne:${reason}`)
}

interface EventRow {
  seq: string | number
  source: "agent" | "bot"
  kind: AskEventKind
  settled_by: string | null
  ask: Record<string, unknown>
}

const KEEP_DAYS = 30
const DAY = /^(\d{4}-\d{2}-\d{2})\.jsonl$/

const str = (v: unknown): string | null => (typeof v === "string" ? v : null)
const num = (v: unknown): number | null =>
  typeof v === "number" ? v : typeof v === "string" && v !== "" ? Number(v) : null
const isoMs = (v: unknown): string | null => {
  const n = num(v)
  return n === null || !Number.isFinite(n) ? null : new Date(n).toISOString()
}
const parsed = <T>(v: unknown, fallback: T): T => {
  if (typeof v !== "string") return (v as T) ?? fallback
  try {
    return JSON.parse(v) as T
  } catch {
    return fallback
  }
}

/** One outbox row as its line. */
export function eventLineOf(row: EventRow): AskEventLine {
  const a = row.ask
  const agent = row.source === "agent"
  const id = str(a.id) as string
  const revision = num(a.revision) ?? 1
  const state = str(a.state) ?? "open"
  const at = agent
    ? isoMs(a.updated_ms)
    : (str(a.updated_at) ?? str(a.closed_at) ?? str(a.created_at))
  const options = parsed<Array<{ id: string; label: string; url?: string }>>(a.options, []).map(
    (o) => ({ id: o.id, label: o.label, ...(o.url ? { url: o.url } : {}) }),
  )
  const stored = parsed<Record<string, unknown> | null>(a.answer, null)
  const answer =
    state === "answered" && stored
      ? typeof stored.choice === "string"
        ? {
            choice: stored.choice,
            label: String(stored.label ?? ""),
            ...(typeof stored.url === "string" ? { url: stored.url } : {}),
          }
        : { other: String(stored.other ?? stored.text ?? "") }
      : undefined
  const deadline = agent ? isoMs(a.deadline_ms) : isoMs(a.deadline_at)
  const by = row.settled_by?.split(":") ?? []
  const settled: SettledBy | undefined =
    (by[0] === "throne" || by[0] === FORMER_NAME) &&
    (row.kind === "withdrawn" || row.kind === "expired")
      ? "throne"
      : row.kind === "answered" || row.kind === "dismissed" || row.kind === "reopened"
        ? "person"
        : row.kind === "expired"
          ? "expiry"
          : row.kind === "withdrawn"
            ? "asker"
            : undefined
  return {
    event_id: `${id}.r${revision}.${row.kind}.${row.seq}`,
    kind: row.kind,
    at: at ?? new Date().toISOString(),
    ask_id: id,
    source: row.source,
    asker: agent
      ? {
          agent: str(a.terminal) ?? "",
          title: str(a.title) ?? "",
          ...(str(a.page) ? { page: str(a.page) as string } : {}),
        }
      : { bot: str(a.bot_name) ?? str(a.bot_id) ?? "" },
    question: str(a.question) ?? "",
    why: str(a.why),
    category: str(a.category) ?? "other",
    options,
    allow_other: num(a.allow_other) === 1,
    ...(agent && num(a.alert) === 1 ? { alert: true } : {}),
    state: state === "dropped" ? "dismissed" : (state as AskEventLine["state"]),
    revision,
    ...(str(a.task_id) ? { task: str(a.task_id) as string } : {}),
    ...(deadline ? { deadline } : {}),
    ...(answer ? { answer } : {}),
    ...(settled ? { settled_by: settled } : {}),
    ...(settled === "throne" && by[1] ? { reason: by[1] } : {}),
  }
}

export interface AskEventLogOptions {
  /** The folder the day files go in: `<state dir>/ask-events`. */
  readonly dir: string
  /** Whether the log is on (THRONE_ASK_EVENT_LOG), read at every drain. */
  readonly enabled?: () => boolean
  /** Whether this process is the one that writes (the runner lease's holder). */
  readonly active?: () => boolean
  readonly now?: () => number
  readonly log?: (line: string) => void
  /** Called for every change taken, inside the transaction that takes it. */
  readonly onChange?: (line: AskEventLine) => Promise<void>
}

export class AskEventLog {
  private running = false
  /** Event ids already in the recent day files, read once: a row a crash kept is not written twice. */
  private written: Set<string> | undefined
  private prunedDay = ""

  constructor(
    private readonly db: Db,
    private readonly options: AskEventLogOptions,
  ) {}

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  private day(ms: number): string {
    return new Date(ms).toISOString().slice(0, 10)
  }

  private ensureDir(): void {
    mkdirSync(this.options.dir, { recursive: true, mode: 0o700 })
    chmodSync(this.options.dir, 0o700)
  }

  private async recent(): Promise<Set<string>> {
    if (this.written) return this.written
    const ids = new Set<string>()
    const now = this.now()
    for (const day of [this.day(now - 86_400_000), this.day(now)]) {
      const text = await readFile(join(this.options.dir, `${day}.jsonl`), "utf8").catch(() => "")
      for (const line of text.split("\n")) {
        const id = /^\{"event_id":"([^"]+)"/.exec(line)?.[1]
        if (id) ids.add(id)
      }
    }
    this.written = ids
    return ids
  }

  /** Moves what the outbox holds to the day's file. Returns the lines written. */
  async drain(): Promise<number> {
    if (this.running || this.options.active?.() === false) return 0
    this.running = true
    try {
      let total = 0
      for (;;) {
        const n = await this.batch()
        total += n.written
        if (n.taken < 200) break
      }
      await this.prune()
      return total
    } finally {
      this.running = false
    }
  }

  private async batch(): Promise<{ taken: number; written: number }> {
    const on = this.options.enabled?.() ?? true
    return this.db.tx(async () => {
      const rows = await this.db.all<EventRow>(
        "SELECT seq, source, kind, settled_by, ask FROM ask_events ORDER BY seq LIMIT 200 FOR UPDATE SKIP LOCKED",
      )
      if (rows.length === 0) return { taken: 0, written: 0 }
      if (this.options.onChange)
        for (const row of rows) await this.options.onChange(eventLineOf(row))
      let written = 0
      if (on) {
        const seen = await this.recent()
        const lines: string[] = []
        const ids: string[] = []
        for (const row of rows) {
          const line = eventLineOf(row)
          if (seen.has(line.event_id)) continue
          lines.push(JSON.stringify(line))
          ids.push(line.event_id)
        }
        if (lines.length > 0) {
          this.append(lines)
          for (const id of ids) seen.add(id)
          written = lines.length
        }
      }
      // By each seq taken: a row committed since, even with a lower seq, waits for the next drain.
      await this.db.run(
        `DELETE FROM ask_events WHERE seq IN (${rows.map(() => "?").join(",")})`,
        ...rows.map((row) => row.seq),
      )
      return { taken: rows.length, written }
    })
  }

  private append(lines: string[]): void {
    this.ensureDir()
    const file = join(this.options.dir, `${this.day(this.now())}.jsonl`)
    const fd = openSync(file, "a", 0o600)
    try {
      writeSync(fd, `${lines.join("\n")}\n`)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    chmodSync(file, 0o600)
  }

  /** Deletes the day files older than 30 days, once a day. */
  private async prune(): Promise<void> {
    const today = this.day(this.now())
    if (this.prunedDay === today) return
    this.prunedDay = today
    const oldest = this.day(this.now() - KEEP_DAYS * 86_400_000)
    const names = await readdir(this.options.dir).catch(() => [] as string[])
    for (const name of names) {
      const day = DAY.exec(name)?.[1]
      if (day && day < oldest) {
        await unlink(join(this.options.dir, name)).catch(() => undefined)
        this.options.log?.(`ask event log: removed ${name}`)
      }
    }
    // Ids older than yesterday can no longer come back from the outbox's tail.
    this.written = undefined
  }
}
