// Parking an agent ends its terminal and keeps what is needed to bring it
// back: where it ran and what it was. Claude Code keeps the conversation in
// that folder, so resuming is `claude --continue` there. Seen marks live
// here too: which turn of each terminal the person has looked at.
import type { Database } from "bun:sqlite"
import type { Parked, Terminal } from "@lasso/protocol"

export function migrateParked(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS parked (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      title     TEXT NOT NULL,
      cwd       TEXT NOT NULL,
      machine   TEXT,
      labels    TEXT NOT NULL,
      summary   TEXT,
      parked_ms INTEGER NOT NULL
    );
  `)
}

interface Row {
  id: number
  title: string
  cwd: string
  machine: string | null
  labels: string
  summary: string | null
  parked_ms: number
}

const view = (row: Row): Parked => ({
  id: row.id,
  title: row.title,
  cwd: row.cwd,
  machine: row.machine,
  labels: JSON.parse(row.labels) as Record<string, string>,
  summary: row.summary,
  parkedMs: row.parked_ms,
})

export class ParkedAgents {
  constructor(
    private readonly db: Database,
    private readonly now: () => number = Date.now,
  ) {
    migrateParked(db)
  }

  list(): ReadonlyArray<Parked> {
    return this.db.query<Row, []>("SELECT * FROM parked ORDER BY parked_ms DESC").all().map(view)
  }

  /** Records a terminal so it can be brought back. Only lasso's own agents park. */
  park(terminal: Terminal): Parked | undefined {
    if (terminal.labels["lasso.kind"] !== "agent" || !terminal.cwd) return undefined
    const slash = terminal.address.indexOf("/")
    const row = this.db
      .query<Row, Record<string, string | number | null>>(
        `INSERT INTO parked (title, cwd, machine, labels, summary, parked_ms)
         VALUES ($title, $cwd, $machine, $labels, $summary, $now) RETURNING *`,
      )
      .get({
        title: terminal.name ?? (terminal.title !== "" ? terminal.title : "agent"),
        cwd: terminal.cwd,
        machine: slash >= 0 ? terminal.address.slice(0, slash) : null,
        labels: JSON.stringify(terminal.labels),
        summary: terminal.status?.msg ?? null,
        now: this.now(),
      })
    return row ? view(row) : undefined
  }

  /** Takes a parked agent off the list and answers how to run it again. */
  take(id: number): { params: Record<string, unknown>; parked: Parked } | undefined {
    const row = this.db
      .query<Row, { id: number }>("DELETE FROM parked WHERE id = $id RETURNING *")
      .get({ id })
    if (!row) return undefined
    const parked = view(row)
    const params: Record<string, unknown> = {
      argv: ["claude", "--continue"],
      cwd: parked.cwd,
      labels: parked.labels,
    }
    if (parked.machine) params.on = parked.machine
    return { params, parked }
  }

  /** Puts one back, for when it could not be started after all. */
  restore(parked: Parked): void {
    this.db
      .query(
        `INSERT INTO parked (title, cwd, machine, labels, summary, parked_ms)
         VALUES ($title, $cwd, $machine, $labels, $summary, $now)`,
      )
      .run({
        title: parked.title,
        cwd: parked.cwd,
        machine: parked.machine,
        labels: JSON.stringify(parked.labels),
        summary: parked.summary,
        now: parked.parkedMs,
      })
  }

  forget(id: number): boolean {
    return this.db.query("DELETE FROM parked WHERE id = $id").run({ id }).changes > 0
  }
}

/** Which turn of each terminal the person has looked at, shared by every browser. */
export class Seen {
  constructor(private readonly db: Database) {}

  all(): Record<string, number> {
    const row = this.db
      .query<{ value: string }, []>("SELECT value FROM kv WHERE key = 'seen'")
      .get()
    return row ? (JSON.parse(row.value) as Record<string, number>) : {}
  }

  /** Marks a turn seen, and drops marks for terminals that no longer exist. */
  mark(address: string, turn: number, live: ReadonlySet<string>): Record<string, number> {
    const next: Record<string, number> = {}
    for (const [key, value] of Object.entries(this.all())) if (live.has(key)) next[key] = value
    next[address] = turn
    this.db
      .query(
        "INSERT INTO kv (key, value) VALUES ('seen', $value) ON CONFLICT (key) DO UPDATE SET value = $value",
      )
      .run({ value: JSON.stringify(next) })
    return next
  }
}
