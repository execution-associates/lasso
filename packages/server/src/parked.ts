// Parking an agent ends its terminal and keeps what is needed to bring it
// back: where it ran, what it was, and the session it ran, whose transcript
// can be read while it is parked. Resume with Claude Code's id or omp's file
// (`--continue` for one parked without a session). Seen marks live
// here too: which turn of each terminal the person has looked at.
import type { Database } from "bun:sqlite"
import type { Parked, Terminal } from "@lasso/protocol"
import { trustedLabel } from "@lasso/protocol"
import type { Session } from "./transcript.ts"

/** On an agent started with "Archive when finished": it archives itself when its task is done. */
export const archiveLabel = "lasso.archive-when-finished"

/** What such an agent is told (--append-system-prompt), at its start and on every resume. */
export const archiveNote = [
  "# Archiving yourself when finished",
  "The person asked for you to archive yourself when your task is done. When it is complete, write your last reply (what you did, and anything the person must know), then call archive_self: you go to Done in lasso, where the person can resume you.",
  "Do not archive yourself while anything waits on the person: an open ask, a question in your last reply, a decision left to them, or work you stopped short of. Stay open then. When the person resumes you with more to do, the same holds once that is done.",
].join("\n")

/** argv with the note added to its --append-system-prompt, or as its own when it has none. */
export function withArchiveNote(argv: Array<string>): void {
  const at = argv.indexOf("--append-system-prompt")
  if (at >= 0 && at + 1 < argv.length) argv[at + 1] = `${argv[at + 1]}\n\n${archiveNote}`
  else argv.push("--append-system-prompt", archiveNote)
}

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
  const columns = db.query<{ name: string }, []>("PRAGMA table_info(parked)").all()
  if (!columns.some((one) => one.name === "gateway"))
    db.exec("ALTER TABLE parked ADD COLUMN gateway TEXT")
  if (!columns.some((one) => one.name === "session")) {
    db.exec("ALTER TABLE parked ADD COLUMN session TEXT")
    db.exec("ALTER TABLE parked ADD COLUMN transcript TEXT")
  }
  if (!columns.some((one) => one.name === "address")) {
    db.transaction(() => {
      db.exec("ALTER TABLE parked ADD COLUMN address TEXT")
      db.exec("ALTER TABLE parked ADD COLUMN name TEXT")
    })()
  }
}

interface Row {
  id: number
  title: string
  cwd: string
  machine: string | null
  labels: string
  summary: string | null
  gateway: string | null
  parked_ms: number
  session: string | null
  transcript: string | null
  address: string | null
  name: string | null
}

const view = (row: Row): Parked => ({
  id: row.id,
  title: row.title,
  cwd: row.cwd,
  machine: row.machine,
  labels: JSON.parse(row.labels) as Record<string, string>,
  summary: row.summary,
  parkedMs: row.parked_ms,
  session: row.session,
  address: row.address,
  name: row.name,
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
  park(terminal: Terminal, session?: Session, gateway: string | null = null): Parked | undefined {
    if (terminal.labels["lasso.kind"] !== "agent" || !terminal.cwd) return undefined
    const slash = terminal.address.indexOf("/")
    const row = this.db
      .query<Row, Record<string, string | number | null>>(
        `INSERT INTO parked (title, cwd, machine, labels, summary, parked_ms, session, transcript, address, name, gateway)
         VALUES ($title, $cwd, $machine, $labels, $summary, $now, $session, $transcript, $address, $name, $gateway) RETURNING *`,
      )
      .get({
        title: terminal.name ?? (terminal.title !== "" ? terminal.title : "agent"),
        cwd: terminal.cwd,
        machine: slash >= 0 ? terminal.address.slice(0, slash) : null,
        labels: JSON.stringify(terminal.labels),
        summary: terminal.status?.msg ?? null,
        now: this.now(),
        session: session?.id ?? null,
        transcript: session?.path ?? null,
        gateway,
        address: terminal.address,
        name: terminal.name,
      })
    return row ? view(row) : undefined
  }

  /** Save selections before an address can be reused and detached from its archive. */
  captureGateway(selection: (address: string) => string): void {
    const pending = this.db
      .query<Row, []>("SELECT * FROM parked WHERE gateway IS NULL AND address IS NOT NULL")
      .all()
    for (const row of pending)
      this.db.query("UPDATE parked SET gateway=? WHERE id=?").run(selection(row.address!), row.id)
  }

  /** Terminals already looked at by `taken`, so a fleet change writes only for new ones. */
  private readonly known = new Set<string>()

  /**
   * A terminal started after an agent was parked took its address or name: an
   * old link with it means the newer one, so the parked agent no longer answers to it.
   */
  taken(terminals: ReadonlyArray<Terminal>): void {
    for (const terminal of terminals) {
      const key = `${terminal.address} ${terminal.createdMs}`
      if (this.known.has(key)) continue
      this.known.add(key)
      const at = { address: terminal.address, created: terminal.createdMs }
      this.db
        .query("UPDATE parked SET address = NULL WHERE address = $address AND parked_ms < $created")
        .run(at)
      if (terminal.name !== null)
        this.db
          .query("UPDATE parked SET name = NULL WHERE name = $name AND parked_ms < $created")
          .run({ name: terminal.name, created: terminal.createdMs })
    }
  }

  /** The session a parked agent ran, to read its transcript; undefined when it was not kept. */
  sessionOf(id: number): Session | undefined {
    const row = this.db
      .query<Row, { id: number }>("SELECT * FROM parked WHERE id = $id")
      .get({ id })
    if (!row?.session || !row.transcript) return undefined
    return {
      id: row.session,
      path: row.transcript,
      machine: row.machine,
      ...(view(row).labels["lasso.harness"] === "omp" ? { kind: "omp" } : {}),
    }
  }

  /** Gives a parked agent another title. */
  rename(id: number, title: string): Parked | undefined {
    const row = this.db
      .query<Row, { id: number; title: string }>(
        "UPDATE parked SET title = $title WHERE id = $id RETURNING *",
      )
      .get({ id, title })
    return row ? view(row) : undefined
  }

  /** Takes a parked agent off the list and answers how to run it again. */
  take(
    id: number,
    message?: string,
  ): { params: Record<string, unknown>; parked: Parked; row: Row } | undefined {
    const row = this.db
      .query<Row, { id: number }>("DELETE FROM parked WHERE id = $id RETURNING *")
      .get({ id })
    if (!row) return undefined
    const parked = view(row)
    // Its own session when kept; a message given goes in as the first turn.
    const omp = parked.labels["lasso.harness"] === "omp"
    const resume = omp ? row.transcript : row.session
    const argv = [omp ? "omp" : "claude", ...(resume ? ["--resume", resume] : ["--continue"])]
    if (parked.labels[archiveLabel] === "1") withArchiveNote(argv)
    if (message) argv.push(...(omp ? ["--", message] : [message]))
    const params: Record<string, unknown> = {
      argv,
      cwd: parked.cwd,
      // The folder it ran in before: lasso answers the trust dialog there.
      labels: parked.cwd ? { ...parked.labels, [trustedLabel]: parked.cwd } : parked.labels,
    }
    if (parked.machine) params.on = parked.machine
    return { params, parked, row }
  }

  /** Puts one back, under its own id, for when it could not be started after all. */
  restore(row: Row): void {
    this.db
      .query(
        `INSERT INTO parked (id, title, cwd, machine, labels, summary, parked_ms, session, transcript, address, name, gateway)
         VALUES ($id, $title, $cwd, $machine, $labels, $summary, $parked_ms, $session, $transcript, $address, $name, $gateway)`,
      )
      .run({ ...row })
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
