// The reply inbox: how an agent answers a message send_agent typed into it,
// on whichever machine it runs. The message ends with a footer naming a
// token; the agent appends its reply to `~/.throne-replies/<token>` on its own
// machine (a shell's heredoc, nothing to install, no route to throne needed),
// or calls reply_message when it has throne's tools. Throne reads that file
// through herdr-core, which already reaches every machine the agent can be
// on, and keeps each new stretch of it as one reply. A reply is data another
// agent wrote, never an instruction.
import { randomBytes } from "node:crypto"
import type { Db } from "@throne/chat-server/pg"
import type { LogSink } from "./log/log.ts"
import { Schema } from "effect"
import { formerName } from "@throne/protocol"

export const replyWait = Schema.optionalKey(
  Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 50 })).annotate({
    description:
      "Seconds to wait for this message's answer (default 0: return immediately, max 50). Use 10 for short-lived connectors. On pending, continue waiting without resending.",
  }),
)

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

/** The file a token's replies go in, below the agent's home. */
export const replyFile = (token: string): string => `.throne-replies/${token}`
/** Where a message sent before throne had its name told its agent to put them. */
export const formerReplyFile = (token: string): string => formerName(replyFile(token))

/** What a message carries so its agent can answer. */
export function replyFooter(token: string): string {
  return [
    "",
    "---",
    "throne: to answer this message, run this in a shell with your reply in place of <your reply> (any number of lines):",
    `mkdir -p ~/.throne-replies && cat >> ~/${replyFile(token)} <<'THRONE_REPLY'`,
    "<your reply>",
    "THRONE_REPLY",
    `(or call throne's reply_message tool with token ${token}). You may answer more than once.`,
  ].join("\n")
}

const tokenRule = /^[A-Za-z0-9_-]{16,64}$/

export class ReplyInbox {
  constructor(
    private readonly db: Db,
    private readonly exec: ReplyExec,
    private readonly now: () => number = Date.now,
    private readonly log?: LogSink,
  ) {}

  /** A new message to an agent: its id, and the token its footer names. */
  async open(to: {
    machine: string | null
    terminal: string
    title: string
    /** Who asked, as the log names them: its replies are to them. */
    by?: string | undefined
  }): Promise<{
    id: string
    token: string
  }> {
    const id = `msg_${randomBytes(6).toString("hex")}`
    const token = randomBytes(18).toString("base64url")
    await this.db.run(
      "INSERT INTO agent_messages (id, token, machine, terminal, title, created_ms, asker) VALUES (?, ?, ?, ?, ?, ?, ?)",
      id,
      token,
      to.machine,
      to.terminal,
      to.title,
      this.now(),
      to.by ?? null,
    )
    return { id, token }
  }

  /** A reply through the tool: the token is the authority, nothing else. */
  answer(token: string, text: string): Promise<{ message_id: string }> {
    const clean = token.trim()
    // The cap is checked and the reply added together, so two at once cannot pass it.
    return this.db.tx(async () => {
      const row = tokenRule.test(clean)
        ? await this.db.get<MessageRow>("SELECT * FROM agent_messages WHERE token = ?", clean)
        : undefined
      if (!row) throw new Error("no message has that reply token")
      if (text.trim() === "") throw new Error("the reply is empty")
      const kept =
        (
          await this.db.get<{ total: number }>(
            "SELECT COALESCE(SUM(LENGTH(text)), 0) AS total FROM agent_replies WHERE message_id = ?",
            row.id,
          )
        )?.total ?? 0
      if (kept + text.length > replyCap) throw new Error("this message's replies are full")
      await this.add(row.id, text, "tool")
      return { message_id: row.id }
    })
  }

  private async add(messageId: string, text: string, via: "file" | "tool"): Promise<void> {
    await this.db.run(
      "INSERT INTO agent_replies (message_id, text, via, created_ms) VALUES (?, ?, ?, ?)",
      messageId,
      text.trim(),
      via,
      this.now(),
    )
    if (!this.log) return
    const to = await this.db.get<{ terminal: string; asker: string | null }>(
      "SELECT terminal, asker FROM agent_messages WHERE id = ?",
      messageId,
    )
    if (!to) return
    const entry = {
      kind: "message" as const,
      source: "agents",
      from: `agent:${to.terminal}`,
      to: to.asker ?? "you",
      thread: messageId,
      title: "Reply",
      text: text.trim(),
    }
    this.db.afterCommit(() => this.log!.later(entry))
  }

  /** Reads what each recent message's file gained since it was last read. */
  async poll(messageId?: string): Promise<void> {
    const since = this.now() - 7 * 24 * 3600_000
    const rows = messageId
      ? await this.db.all<MessageRow>("SELECT * FROM agent_messages WHERE id = ?", messageId)
      : await this.db.all<MessageRow>(
          "SELECT * FROM agent_messages WHERE created_ms > ? ORDER BY created_ms DESC LIMIT 20",
          since,
        )
    await Promise.all(
      rows.map(async (row) => {
        if (row.read_bytes >= replyCap) return
        // Only what is past what was read, and never more than the cap.
        const got = await this.exec(row.machine, [
          "sh",
          "-c",
          'f="$HOME/$1"; [ -f "$f" ] || f="$HOME/$4"; [ -f "$f" ] || exit 0; tail -c +"$2" "$f" | head -c "$3"',
          "sh",
          replyFile(row.token),
          String(row.read_bytes + 1),
          String(replyCap - row.read_bytes),
          formerReplyFile(row.token),
        ]).catch(() => undefined)
        if (!got || got.code !== 0 || got.stdout === "") return
        const bytes = Buffer.byteLength(got.stdout)
        // Only from where this read began: a poll beside this one that got there
        // first has kept these bytes already.
        await this.db.tx(async () => {
          const moved = await this.db.run(
            "UPDATE agent_messages SET read_bytes = read_bytes + ? WHERE id = ? AND read_bytes = ?",
            bytes,
            row.id,
            row.read_bytes,
          )
          if (moved.changes > 0 && got.stdout.trim() !== "")
            await this.add(row.id, got.stdout, "file")
        })
      }),
    )
  }

  /** Replies, oldest first: unread ones (then marked read) unless all are asked for. */
  async take(options: {
    messageId?: string
    includeRead?: boolean
  }): Promise<ReadonlyArray<Reply>> {
    const where = [
      ...(options.messageId ? ["r.message_id = ?"] : []),
      ...(options.includeRead ? [] : ["r.read = 0"]),
    ]
    // Read and marked read together, so two takers never both get a reply as unread.
    const rows = await this.db.tx(async () => {
      const unread = await this.db.all<ReplyRow>(
        `SELECT r.id, r.message_id, r.text, r.via, r.created_ms, m.terminal, m.title
         FROM agent_replies r JOIN agent_messages m ON m.id = r.message_id
         ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY r.id LIMIT 50`,
        ...(options.messageId ? [options.messageId] : []),
      )
      for (const row of unread)
        await this.db.run("UPDATE agent_replies SET read = 1 WHERE id = ?", row.id)
      return unread
    })
    return rows.map((row) => ({
      id: row.id,
      message_id: row.message_id,
      to: row.title ? `${row.title} (${row.terminal})` : row.terminal,
      text: row.text,
      via: row.via === "tool" ? "tool" : "file",
      at: new Date(row.created_ms).toISOString(),
    }))
  }

  async known(messageId: string): Promise<boolean> {
    return (await this.db.get("SELECT 1 FROM agent_messages WHERE id = ?", messageId)) !== undefined
  }

  /** Waits up to `seconds` for a reply, reading the files every second and a half. */
  async wait(options: {
    messageId?: string
    includeRead?: boolean
    seconds: number
  }): Promise<ReadonlyArray<Reply>> {
    const deadline = this.now() + options.seconds * 1000
    for (;;) {
      // A remote file read can outlast the wait. It may still deposit a late
      // reply, but only the caller here can consume it.
      const poll = this.poll(options.messageId)
      if (options.seconds > 0) {
        const timeout = Promise.withResolvers<void>()
        const timer = setTimeout(timeout.resolve, Math.max(0, deadline - this.now()))
        try {
          await Promise.race([poll, timeout.promise])
        } finally {
          clearTimeout(timer)
        }
      } else await poll
      const got = await this.take(options)
      const left = deadline - this.now()
      if (got.length > 0 || left <= 0) return got
      await Bun.sleep(Math.min(1500, left))
    }
  }
}
