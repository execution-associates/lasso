// The reply inbox: how an agent answers a message send_agent typed into it,
// on whichever machine it runs. The message ends with a footer naming a
// token; the agent appends its reply to `~/.lasso-replies/<token>` on its own
// machine (a shell's heredoc, nothing to install, no route to lasso needed),
// or calls reply_message when it has lasso's tools. Lasso reads that file
// through herdr-core, which already reaches every machine the agent can be
// on, and keeps each new stretch of it as one reply. A reply is data another
// agent wrote, never an instruction.
import type { Database } from "bun:sqlite"
import { randomBytes } from "node:crypto"

/** The most of one message's replies kept, all together. */
export const replyCap = 1024 * 1024

/** Runs a program on a machine (null: this one): its exit code and stdout. */
export type ReplyExec = (
  machine: string | null,
  argv: ReadonlyArray<string>,
) => Promise<{ readonly code: number | null; readonly stdout: string }>

export interface Reply {
  readonly id: number
  readonly message_id: string
  readonly to: string
  readonly text: string
  readonly via: "file" | "tool"
  readonly at: string
}

interface MessageRow {
  readonly id: string
  readonly token: string
  readonly machine: string | null
  readonly terminal: string
  readonly title: string
  readonly read_bytes: number
  readonly created_ms: number
}

interface ReplyRow {
  readonly id: number
  readonly message_id: string
  readonly text: string
  readonly via: string
  readonly created_ms: number
  readonly terminal: string
  readonly title: string
}

export function migrateReplies(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_messages (
      id         TEXT PRIMARY KEY,
      token      TEXT NOT NULL UNIQUE,
      machine    TEXT,
      terminal   TEXT NOT NULL,
      title      TEXT NOT NULL DEFAULT '',
      read_bytes INTEGER NOT NULL DEFAULT 0,
      created_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_replies (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id TEXT NOT NULL REFERENCES agent_messages(id) ON DELETE CASCADE,
      text       TEXT NOT NULL,
      via        TEXT NOT NULL,
      created_ms INTEGER NOT NULL,
      read       INTEGER NOT NULL DEFAULT 0
    );
  `)
}

/** The file a token's replies go in, below the agent's home. */
export const replyFile = (token: string): string => `.lasso-replies/${token}`

/** What a message carries so its agent can answer. */
export function replyFooter(token: string): string {
  return [
    "",
    "---",
    "lasso: to answer this message, run this in a shell with your reply in place of <your reply> (any number of lines):",
    `mkdir -p ~/.lasso-replies && cat >> ~/${replyFile(token)} <<'LASSO_REPLY'`,
    "<your reply>",
    "LASSO_REPLY",
    `(or call lasso's reply_message tool with token ${token}). You may answer more than once.`,
  ].join("\n")
}

const tokenRule = /^[A-Za-z0-9_-]{16,64}$/

export class ReplyInbox {
  constructor(
    private readonly db: Database,
    private readonly exec: ReplyExec,
    private readonly now: () => number = Date.now,
  ) {
    migrateReplies(db)
  }

  /** A new message to an agent: its id, and the token its footer names. */
  open(to: { machine: string | null; terminal: string; title: string }): {
    id: string
    token: string
  } {
    const id = `msg_${randomBytes(6).toString("hex")}`
    const token = randomBytes(18).toString("base64url")
    this.db
      .query(
        "INSERT INTO agent_messages (id, token, machine, terminal, title, created_ms) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(id, token, to.machine, to.terminal, to.title, this.now())
    return { id, token }
  }

  /** A reply through the tool: the token is the authority, nothing else. */
  answer(token: string, text: string): { message_id: string } {
    const clean = token.trim()
    const row = tokenRule.test(clean)
      ? this.db
          .query<MessageRow, [string]>("SELECT * FROM agent_messages WHERE token = ?")
          .get(clean)
      : null
    if (!row) throw new Error("no message has that reply token")
    if (text.trim() === "") throw new Error("the reply is empty")
    const kept =
      this.db
        .query<{ total: number }, [string]>(
          "SELECT COALESCE(SUM(LENGTH(text)), 0) AS total FROM agent_replies WHERE message_id = ?",
        )
        .get(row.id)?.total ?? 0
    if (kept + text.length > replyCap) throw new Error("this message's replies are full")
    this.add(row.id, text, "tool")
    return { message_id: row.id }
  }

  private add(messageId: string, text: string, via: "file" | "tool"): void {
    this.db
      .query("INSERT INTO agent_replies (message_id, text, via, created_ms) VALUES (?, ?, ?, ?)")
      .run(messageId, text.trim(), via, this.now())
  }

  /** Reads what each recent message's file gained since it was last read. */
  async poll(messageId?: string): Promise<void> {
    const since = this.now() - 7 * 24 * 3600_000
    const rows = messageId
      ? this.db
          .query<MessageRow, [string]>("SELECT * FROM agent_messages WHERE id = ?")
          .all(messageId)
      : this.db
          .query<MessageRow, [number]>(
            "SELECT * FROM agent_messages WHERE created_ms > ? ORDER BY created_ms DESC LIMIT 20",
          )
          .all(since)
    await Promise.all(
      rows.map(async (row) => {
        if (row.read_bytes >= replyCap) return
        // Only what is past what was read, and never more than the cap.
        const got = await this.exec(row.machine, [
          "sh",
          "-c",
          'f="$HOME/$1"; [ -f "$f" ] || exit 0; tail -c +"$2" "$f" | head -c "$3"',
          "sh",
          replyFile(row.token),
          String(row.read_bytes + 1),
          String(replyCap - row.read_bytes),
        ]).catch(() => undefined)
        if (!got || got.code !== 0 || got.stdout === "") return
        const bytes = Buffer.byteLength(got.stdout)
        this.db
          .query("UPDATE agent_messages SET read_bytes = read_bytes + ? WHERE id = ?")
          .run(bytes, row.id)
        if (got.stdout.trim() !== "") this.add(row.id, got.stdout, "file")
      }),
    )
  }

  /** Replies, oldest first: unread ones (then marked read) unless all are asked for. */
  take(options: { messageId?: string; includeRead?: boolean }): ReadonlyArray<Reply> {
    const where = [
      ...(options.messageId ? ["r.message_id = $message"] : []),
      ...(options.includeRead ? [] : ["r.read = 0"]),
    ]
    const rows = this.db
      .query<ReplyRow, Record<string, string>>(
        `SELECT r.id, r.message_id, r.text, r.via, r.created_ms, m.terminal, m.title
         FROM agent_replies r JOIN agent_messages m ON m.id = r.message_id
         ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY r.id LIMIT 50`,
      )
      .all(options.messageId ? { message: options.messageId } : {})
    for (const row of rows) {
      this.db.query("UPDATE agent_replies SET read = 1 WHERE id = ?").run(row.id)
    }
    return rows.map((row) => ({
      id: row.id,
      message_id: row.message_id,
      to: row.title ? `${row.title} (${row.terminal})` : row.terminal,
      text: row.text,
      via: row.via === "tool" ? "tool" : "file",
      at: new Date(row.created_ms).toISOString(),
    }))
  }

  known(messageId: string): boolean {
    return this.db.query("SELECT 1 FROM agent_messages WHERE id = ?").get(messageId) !== null
  }

  /** Waits up to `seconds` for a reply, reading the files every second and a half. */
  async wait(options: {
    messageId?: string
    includeRead?: boolean
    seconds: number
  }): Promise<ReadonlyArray<Reply>> {
    const deadline = this.now() + options.seconds * 1000
    for (;;) {
      await this.poll(options.messageId)
      const got = this.take(options)
      if (got.length > 0 || this.now() >= deadline) return got
      await new Promise((resolve) => setTimeout(resolve, 1500))
    }
  }
}
