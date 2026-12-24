// Parking an agent ends its terminal and keeps what is needed to bring it
// back: where it ran, what it was, and the session it ran, whose transcript
// can be read while it is parked. Resume with Claude Code's id or omp's file
// (`--continue` for one parked without a session). Seen marks live
// here too: which turn of each terminal the person has looked at.
import type { Db } from "@throne/chat-server/pg"
import type { Parked, Terminal } from "@throne/protocol"
import { bothLabels, presentLabels, trustedLabel } from "@throne/protocol"
import type { Session } from "./transcript.ts"

/** On an agent started with "Archive when finished": it archives itself when its task is done. */
export const archiveLabel = "throne.archive-when-finished"

/** The label keeping the extra CLI flags an agent was started with, so it starts with them again. */
export const argsLabel = "throne.args"

/** The label keeping which MCP servers are off for it (a fork in its bot's folder). */
export const mcpOffLabel = "throne.mcp-off"

/**
 * Extra flags without those that name a session: each launch names its own,
 * and a kept one would override it or be refused beside it.
 */
export const keptArgs = (args: ReadonlyArray<string>): ReadonlyArray<string> => {
  const kept: Array<string> = []
  for (let at = 0; at < args.length; at++) {
    const [flag] = args[at]!.split("=", 1)
    if (["-c", "--continue", "--fork-session"].includes(flag!)) continue
    if (["-r", "--resume", "--session-id"].includes(flag!)) {
      if (!args[at]!.includes("=") && args[at + 1]?.startsWith("-") === false) at++
      continue
    }
    kept.push(args[at]!)
  }
  return kept
}

export const argsFromLabels = (labels: Record<string, string>): ReadonlyArray<string> => {
  try {
    const parsed: unknown = JSON.parse(labels[argsLabel] ?? "[]")
    return Array.isArray(parsed) ? parsed.filter((one) => typeof one === "string") : []
  } catch {
    return []
  }
}

/** What such an agent is told (--append-system-prompt), at its start and on every resume. */
export const archiveNote = [
  "# Archiving yourself when finished",
  "The person asked for you to archive yourself when your task is done. When it is complete, write your last reply (what you did, and anything the person must know), then call archive_self: you go to Done in throne, where the person can resume you.",
  "Do not archive yourself while anything waits on the person: an open ask, a question in your last reply, a decision left to them, or work you stopped short of. Stay open then. When the person resumes you with more to do, the same holds once that is done.",
].join("\n")

/** argv with the note added to its --append-system-prompt, or as its own when it has none. */
export function withArchiveNote(argv: Array<string>): void {
  const at = argv.indexOf("--append-system-prompt")
  if (at >= 0 && at + 1 < argv.length) argv[at + 1] = `${argv[at + 1]}\n\n${archiveNote}`
  else argv.push("--append-system-prompt", archiveNote)
}

import { ownerIdentity } from "./page-owner.ts"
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
  labels: presentLabels(JSON.parse(row.labels) as Record<string, string>),
  summary: row.summary,
  parkedMs: row.parked_ms,
  session: row.session,
  address: row.address,
  name: row.name,
})

export class ParkedAgents {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  async list(): Promise<ReadonlyArray<Parked>> {
    return (await this.db.all<Row>("SELECT * FROM parked ORDER BY parked_ms DESC")).map(view)
  }

  /** Records a terminal so it can be brought back. Only throne's own agents park. */
  async park(
    terminal: Terminal,
    session?: Session,
    gateway: string | null = null,
  ): Promise<Parked | undefined> {
    if (terminal.labels["throne.kind"] !== "agent" || !terminal.cwd) return undefined
    const slash = terminal.address.indexOf("/")
    const identity = ownerIdentity(terminal)
    const sharing = await this.db.get(
      "SELECT 1 FROM shares WHERE owner_ref=? UNION ALL SELECT 1 FROM share_requests WHERE owner_ref=? UNION ALL SELECT 1 FROM page_owners WHERE owner_ref=? LIMIT 1",
      identity,
      identity,
      identity,
    )
    const row = await this.db.get<Row>(
      `INSERT INTO parked (title, cwd, machine, labels, summary, parked_ms, session, transcript, address, name, gateway)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      terminal.name ?? (terminal.title !== "" ? terminal.title : "agent"),
      terminal.cwd,
      slash >= 0 ? terminal.address.slice(0, slash) : null,
      JSON.stringify(
        bothLabels(
          sharing ? { ...terminal.labels, "throne.shareOwner": identity } : terminal.labels,
        ),
      ),
      terminal.status?.msg ?? null,
      this.now(),
      session?.id ?? null,
      session?.path ?? null,
      terminal.address,
      terminal.name,
      gateway,
    )
    return row ? view(row) : undefined
  }

  /** Save selections before an address can be reused and detached from its archive. */
  async captureGateway(selection: (address: string) => string): Promise<void> {
    const pending = await this.db.all<Row>(
      "SELECT * FROM parked WHERE gateway IS NULL AND address IS NOT NULL",
    )
    for (const row of pending)
      await this.db.run("UPDATE parked SET gateway=? WHERE id=?", selection(row.address!), row.id)
  }

  /** Terminals already looked at by `taken`, so a fleet change writes only for new ones. */
  private readonly known = new Set<string>()

  /**
   * A terminal started after an agent was parked took its address or name: an
   * old link with it means the newer one, so the parked agent no longer answers to it.
   */
  async taken(terminals: ReadonlyArray<Terminal>): Promise<void> {
    for (const terminal of terminals) {
      const key = `${terminal.address} ${terminal.createdMs}`
      if (this.known.has(key)) continue
      this.known.add(key)
      await this.db.run(
        "UPDATE parked SET address = NULL WHERE address = ? AND parked_ms < ?",
        terminal.address,
        terminal.createdMs,
      )
      if (terminal.name !== null)
        await this.db.run(
          "UPDATE parked SET name = NULL WHERE name = ? AND parked_ms < ?",
          terminal.name,
          terminal.createdMs,
        )
    }
  }

  /** The session a parked agent ran, to read its transcript; undefined when it was not kept. */
  async sessionOf(id: number): Promise<Session | undefined> {
    const row = await this.db.get<Row>("SELECT * FROM parked WHERE id = ?", id)
    if (!row?.session || !row.transcript) return undefined
    return {
      id: row.session,
      path: row.transcript,
      machine: row.machine,
      ...(view(row).labels["throne.harness"] === "omp" ? { kind: "omp" } : {}),
    }
  }

  /** Gives a parked agent another title. */
  async rename(id: number, title: string): Promise<Parked | undefined> {
    const row = await this.db.get<Row>(
      "UPDATE parked SET title = ? WHERE id = ? RETURNING *",
      title,
      id,
    )
    return row ? view(row) : undefined
  }

  /** Takes a parked agent off the list and answers how to run it again. */
  async take(
    id: number,
    message?: string,
  ): Promise<{ params: Record<string, unknown>; parked: Parked; row: Row } | undefined> {
    const row = await this.db.get<Row>("DELETE FROM parked WHERE id = ? RETURNING *", id)
    if (!row) return undefined
    const parked = view(row)
    // Its own session when kept; a message given goes in as the first turn.
    const omp = parked.labels["throne.harness"] === "omp"
    const resume = omp ? row.transcript : row.session
    const argv = [omp ? "omp" : "claude", ...(resume ? ["--resume", resume] : ["--continue"])]
    if (parked.labels[archiveLabel] === "1") withArchiveNote(argv)
    // Before the resume flag, so a flag taking many values ends there, not at the message.
    argv.splice(1, 0, ...argsFromLabels(parked.labels))
    if (message) argv.push(...(omp ? ["--", message] : [message]))
    const params: Record<string, unknown> = {
      argv,
      cwd: parked.cwd,
      // The folder it ran in before: throne answers the trust dialog there.
      labels: parked.cwd ? { ...parked.labels, [trustedLabel]: parked.cwd } : parked.labels,
    }
    if (parked.machine) params.on = parked.machine
    return { params, parked, row }
  }

  /** Puts one back, under its own id, for when it could not be started after all. */
  async restore(row: Row): Promise<void> {
    await this.db.run(
      `INSERT INTO parked (id, title, cwd, machine, labels, summary, parked_ms, session, transcript, address, name, gateway)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      row.id,
      row.title,
      row.cwd,
      row.machine,
      row.labels,
      row.summary,
      row.parked_ms,
      row.session,
      row.transcript,
      row.address,
      row.name,
      row.gateway,
    )
  }

  async forget(id: number): Promise<boolean> {
    return (await this.db.run("DELETE FROM parked WHERE id = ?", id)).changes > 0
  }
}

/** Which turn of each terminal the person has looked at, shared by every browser. */
export class Seen {
  constructor(private readonly db: Db) {}

  async all(): Promise<Record<string, number>> {
    const row = await this.db.get<{ value: string }>("SELECT value FROM kv WHERE key = 'seen'")
    return row ? (JSON.parse(row.value) as Record<string, number>) : {}
  }

  /** Marks a turn seen, and drops marks for terminals that no longer exist. */
  mark(address: string, turn: number, live: ReadonlySet<string>): Promise<Record<string, number>> {
    // Read, change, write: two browsers marking at once must not drop each other's mark.
    return this.db.tx(async () => {
      const next: Record<string, number> = {}
      for (const [key, value] of Object.entries(await this.all()))
        if (live.has(key)) next[key] = value
      next[address] = turn
      await this.db.run(
        "INSERT INTO kv (key, value) VALUES ('seen', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        JSON.stringify(next),
      )
      return next
    })
  }
}
