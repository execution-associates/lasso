import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { type Attachment, Limits, type Message } from "@throne/chat-protocol"
import { ApiError, invalid, notFound } from "./errors.ts"
import { newId } from "./ids.ts"
import type { ConversationRow, DeviceAuth, Store, StoreOptions } from "./store.ts"

interface FileRow {
  id: string
  person_id: string
  role: "person" | "bot"
  bot_id: string | null
  thread_id: string | null
  message_id: string | null
  name: string
  type: string
  kind: "image" | "file"
  size: number
}

const COLS =
  "a.id, a.person_id, a.role, a.bot_id, a.thread_id, a.message_id, a.name, a.type, a.kind, a.size"

const toAttachment = (r: FileRow): Attachment => ({
  id: r.id,
  name: r.name,
  type: r.type,
  size: r.size,
  kind: r.kind,
})

const starts = (bytes: Uint8Array, sig: readonly number[], at = 0): boolean =>
  sig.every((b, i) => bytes[at + i] === b)
const ascii = (text: string): number[] => [...text].map((c) => c.charCodeAt(0))

const heifBrands = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"])

/**
 * What the bytes are, read from the bytes alone: the file's name and the
 * type its sender claimed are never consulted. Only PNG, JPEG, GIF and WebP
 * are images; HEIC is named as such but kept a file. Anything that decodes as text is `text/plain`, so SVG and HTML
 * are text files here and never something a client would render.
 */
export function sniff(bytes: Uint8Array): { type: string; kind: "image" | "file"; ext?: string[] } {
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { type: "image/png", kind: "image", ext: ["png"] }
  }
  if (starts(bytes, [0xff, 0xd8, 0xff])) {
    return { type: "image/jpeg", kind: "image", ext: ["jpg", "jpeg"] }
  }
  if (starts(bytes, ascii("GIF87a")) || starts(bytes, ascii("GIF89a"))) {
    return { type: "image/gif", kind: "image", ext: ["gif"] }
  }
  if (starts(bytes, ascii("RIFF")) && starts(bytes, ascii("WEBP"), 8)) {
    return { type: "image/webp", kind: "image", ext: ["webp"] }
  }
  // HEIC/HEIF, an iPhone's photos: an ISO box whose type is ftyp and whose brand says so.
  // Kept as a file: few browsers and no model read it.
  if (
    starts(bytes, ascii("ftyp"), 4) &&
    heifBrands.has(String.fromCharCode(...bytes.slice(8, 12)))
  ) {
    return { type: "image/heic", kind: "file", ext: ["heic", "heif"] }
  }
  if (starts(bytes, ascii("%PDF-"))) return { type: "application/pdf", kind: "file", ext: ["pdf"] }
  if (starts(bytes, [0x50, 0x4b, 0x03, 0x04])) return { type: "application/zip", kind: "file" }
  if (!bytes.includes(0)) {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      return { type: "text/plain", kind: "file" }
    } catch {}
  }
  return { type: "application/octet-stream", kind: "file" }
}

/**
 * A file's name as Chat keeps it: its last path segment, in letters, digits,
 * `.`, `_` and `-`, never hidden, never empty. A type with known extensions
 * gets one of them, so a PNG called `a.html` is kept as `a.html.png`.
 */
export function safeName(raw: string | undefined, ext?: readonly string[]): string {
  const last = (raw ?? "").split(/[/\\]/).pop() ?? ""
  let name = last
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^[._]+/, "")
    .slice(0, Limits.fileName)
  if (!name) name = "file"
  if (ext && ext[0] && !ext.includes(name.split(".").pop()?.toLowerCase() ?? "")) {
    name = `${name.slice(0, Limits.fileName - ext[0].length - 1)}.${ext[0]}`
  }
  return name
}

/**
 * Attachments: files people put on a message and files a bot sends back. The
 * bytes live under the data directory, each in a file named by its id alone;
 * the row holds the name, the type the bytes showed, and whose it is.
 */
export class Files {
  readonly maxBytes: number
  private readonly quotaBytes: number
  private readonly quotaFiles: number
  private readonly dir: string

  constructor(
    private readonly store: Store,
    dataDir: string,
    options: StoreOptions,
  ) {
    this.dir = join(dataDir, "attachments")
    this.maxBytes = options.attachmentMaxBytes ?? 10 * 1024 * 1024
    this.quotaBytes = options.quotaBytes ?? 500 * 1024 * 1024
    this.quotaFiles = options.quotaFiles ?? 2000
  }

  private get db() {
    return this.store.db
  }

  private path(id: string): string {
    // Ids are minted here, never taken from a request.
    if (!/^att_[A-Za-z0-9_-]{16}$/.test(id)) throw notFound()
    return join(this.dir, id)
  }

  private async save(
    bytes: Uint8Array,
    rawName: string | undefined,
    owner: { personId: string; role: "person" | "bot"; botId?: string; conversation?: string },
  ): Promise<Attachment> {
    if (bytes.byteLength === 0) throw invalid("An attachment cannot be empty.")
    if (bytes.byteLength > this.maxBytes) throw tooLarge(this.maxBytes)
    const found = sniff(bytes)
    const id = newId("att")
    const row: Attachment = {
      id,
      name: safeName(rawName, found.ext),
      type: found.type,
      size: bytes.byteLength,
      kind: found.kind,
    }
    // Written before its row, and taken away again should the row not be
    // made: the transaction may run more than once (pg.ts), the file must not.
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    writeFileSync(this.path(id), bytes, { mode: 0o600, flag: "wx" })
    try {
      await this.insertRow(id, row, owner)
    } catch (err) {
      rmSync(this.path(id), { force: true })
      throw err
    }
    return row
  }

  /** The row of an attachment whose file is written, within the person's quota. */
  private async insertRow(
    id: string,
    row: Attachment,
    owner: { personId: string; role: "person" | "bot"; botId?: string; conversation?: string },
  ): Promise<void> {
    await this.store.tx(async () => {
      const used = (await this.db.get<{ n: number; bytes: number }>(
        "SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM chat_attachments WHERE person_id = ?",
        owner.personId,
      )) ?? { n: 0, bytes: 0 }
      if (used.n + 1 > this.quotaFiles || used.bytes + row.size > this.quotaBytes) {
        throw new ApiError(
          413,
          "quota_exceeded",
          "This person's attachment storage is full: delete some files first.",
        )
      }
      await this.db.run(
        `INSERT INTO chat_attachments (id, person_id, role, bot_id, thread_id, name, type, kind, size, created_ms, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        owner.personId,
        owner.role,
        owner.botId ?? null,
        owner.conversation ?? null,
        row.name,
        row.type,
        row.kind,
        row.size,
        this.store.clock(),
        this.store.iso(),
      )
    })
  }

  /** A person's upload. It is theirs alone until a message of theirs takes it. */
  async upload(auth: DeviceAuth, bytes: Uint8Array, name?: string): Promise<Attachment> {
    return await this.save(bytes, name, { personId: auth.personId, role: "person" })
  }

  /**
   * A bot's upload, for the conversation an open reply token of its opens. It
   * reaches the person only on the bot's reply there.
   */
  async botUpload(
    botId: string,
    replyToken: string,
    bytes: Uint8Array,
    name?: string,
  ): Promise<Attachment> {
    const t = await this.store.conversationForKey(botId, replyToken)
    return await this.save(bytes, name, {
      personId: t.person_id,
      role: "bot",
      botId,
      conversation: t.id,
    })
  }

  /** Puts a person's own unattached uploads on their message; any other id is the one 404. */
  async attachToPersonMessage(
    personId: string,
    thread: ConversationRow,
    messageId: string,
    ids: readonly string[],
  ): Promise<void> {
    for (const id of ids) {
      const r = await this.db.run(
        `UPDATE chat_attachments SET message_id = ?, thread_id = ?, bot_id = ?
           WHERE id = ? AND person_id = ? AND role = 'person' AND message_id IS NULL`,
        messageId,
        thread.id,
        thread.bot_id,
        id,
        personId,
      )
      if (r.changes === 0) throw notFound()
    }
  }

  /** Puts a bot's own uploads for this conversation on its reply. */
  async attachToBotMessage(
    botId: string,
    thread: ConversationRow,
    messageId: string,
    ids: readonly string[],
  ): Promise<void> {
    for (const id of ids) {
      const r = await this.db.run(
        `UPDATE chat_attachments SET message_id = ?
           WHERE id = ? AND bot_id = ? AND thread_id = ? AND role = 'bot' AND message_id IS NULL`,
        messageId,
        id,
        botId,
        thread.id,
      )
      if (r.changes === 0) throw notFound()
    }
  }

  // Files read in upload order: two uploads in the same millisecond fall back to seq, which
  // only grows, where the random id would shuffle them.
  async ofMessage(messageId: string): Promise<Attachment[]> {
    return (
      await this.db.all<FileRow>(
        `SELECT ${COLS} FROM chat_attachments a WHERE a.message_id = ? ORDER BY a.created_ms, a.seq`,
        messageId,
      )
    ).map(toAttachment)
  }

  /** Adds each message's files to it. */
  async onMessages(messages: Message[]): Promise<Message[]> {
    if (messages.length === 0) return messages
    const rows = await this.db.all<FileRow>(
      `SELECT ${COLS} FROM chat_attachments a WHERE a.message_id IN (${messages.map(() => "?").join(", ")})
         ORDER BY a.created_ms, a.seq`,
      ...messages.map((m) => m.id),
    )
    if (rows.length === 0) return messages
    const by = new Map<string, Attachment[]>()
    for (const r of rows) {
      const list = by.get(r.message_id as string) ?? []
      list.push(toAttachment(r))
      by.set(r.message_id as string, list)
    }
    return messages.map((m) => {
      const files = by.get(m.id)
      return files ? { ...m, attachments: files } : m
    })
  }

  /**
   * A file this person may read, or the one 404: their own upload, or a file
   * on a message in their conversation with a bot they still hold.
   */
  private async forPerson(personId: string, id: string): Promise<FileRow> {
    const row = await this.db.get<FileRow>(
      `SELECT ${COLS} FROM chat_attachments a
         WHERE a.id = ? AND a.person_id = ? AND (
           (a.role = 'person' AND a.message_id IS NULL)
           OR (a.message_id IS NOT NULL AND EXISTS
             (SELECT 1 FROM chat_grants g WHERE g.person_id = a.person_id AND g.bot_id = a.bot_id)))`,
      id,
      personId,
    )
    if (!row) throw notFound()
    return row
  }

  /** A file a person put on a message to this bot, while they still hold it. */
  private async forBot(botId: string, id: string): Promise<FileRow> {
    const row = await this.db.get<FileRow>(
      `SELECT ${COLS} FROM chat_attachments a
         JOIN chat_grants g ON g.person_id = a.person_id AND g.bot_id = a.bot_id
         JOIN chat_people p ON p.id = a.person_id AND p.disabled = 0
         WHERE a.id = ? AND a.bot_id = ? AND a.role = 'person' AND a.message_id IS NOT NULL`,
      id,
      botId,
    )
    if (!row) throw notFound()
    return row
  }

  private read(row: FileRow): { attachment: Attachment; bytes: Uint8Array } {
    try {
      return { attachment: toAttachment(row), bytes: readFileSync(this.path(row.id)) }
    } catch {
      throw notFound()
    }
  }

  async readForPerson(
    personId: string,
    id: string,
  ): Promise<{ attachment: Attachment; bytes: Uint8Array }> {
    return this.read(await this.forPerson(personId, id))
  }

  async readForBot(
    botId: string,
    id: string,
  ): Promise<{ attachment: Attachment; bytes: Uint8Array }> {
    return this.read(await this.forBot(botId, id))
  }

  /** Deletes a file the person may read: the bytes go, and the message no longer lists it. */
  async delete(personId: string, id: string): Promise<void> {
    const row = await this.store.tx(async () => {
      const r = await this.forPerson(personId, id)
      await this.db.run("DELETE FROM chat_attachments WHERE id = ?", r.id)
      await this.store.emit(personId, r.message_id ? (r.bot_id ?? "") : "", "attachment_removed", {
        attachment_id: r.id,
        ...(r.bot_id ? { bot: (await this.store.botConfig(r.bot_id)).bot } : {}),
        ...(r.message_id ? { message_id: r.message_id } : {}),
      })
      return r
    })
    rmSync(this.path(row.id), { force: true })
    this.store.wake("person", personId)
  }

  /** Removes every file that belongs to a bot's conversations: the bot is being deleted. */
  async deleteOfBot(botId: string): Promise<void> {
    const rows = await this.db.all<{ id: string }>(
      "DELETE FROM chat_attachments WHERE bot_id = ? RETURNING id",
      botId,
    )
    for (const r of rows) rmSync(this.path(r.id), { force: true })
  }

  /** Removes uploads no message took within a day. */
  async sweep(): Promise<number> {
    const stale = await this.db.all<{ id: string }>(
      "DELETE FROM chat_attachments WHERE message_id IS NULL AND created_ms < ? RETURNING id",
      this.store.clock() - 24 * 60 * 60 * 1000,
    )
    for (const r of stale) rmSync(this.path(r.id), { force: true })
    return stale.length
  }
}

export const tooLarge = (max: number) =>
  new ApiError(413, "too_large", `That is over the limit of ${max} bytes.`)
