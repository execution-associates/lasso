// Follow herdr-core's input gate. Keep a count and bounded escape-parser state,
// never the prompt. A completed terminal reply undoes its provisional typing.
const esc = "\x1b"
const pasteEnd = "\x1b[201~"
const control = (byte: number) => byte < 32 || byte === 127
const uint = (field: string) =>
  /^\d+$/.test(field) && Number(field) <= 0xffff_ffff ? Number(field) : NaN

type Snapshot = { count: number; lastKeyAt: number | null; slash: boolean }
type Reply = Snapshot & { kind: "start" | "code" | "body" | "st" }

class Gate {
  count = 0
  lastKeyAt: number | null = null
  private slash = false
  private sequence = ""
  private before: number | null = null
  private pasting = false
  private reply: Reply | undefined
  private viewer: number | undefined

  private key(code: number, mods = 1, repeat = 1) {
    const modifiers = (Math.max(0, mods - 1) & ~0xc0) + 1
    // In a prompt a trailing backslash turns Enter into a literal newline.
    const newline = code === 13 && this.slash && modifiers === 1
    this.slash = false
    if (newline) return
    if (
      (modifiers === 1 && [13, 3, 21].includes(code)) ||
      (modifiers === 5 && [99, 117].includes(code))
    )
      this.count = 0
    else if (modifiers === 1 && (code === 8 || code === 127))
      this.count = Math.max(0, this.count - repeat)
    else if (
      (modifiers === 1 || modifiers === 2) &&
      code >= 32 &&
      code <= 0x10ffff &&
      !(code >= 127 && code <= 159) &&
      !(code >= 0xd800 && code <= 0xf8ff)
    ) {
      this.count += repeat
      this.slash = code === 92
    }
  }

  private escape(seq: string) {
    if (seq === "\x1b[200~") {
      this.pasting = true
      this.slash = false
      return
    }
    if (!seq.startsWith("\x1b[")) return
    const body = seq.slice(2, -1)
    if (
      /^(?:[IO]|[?>=]?[\d;]*c|\??\d+;\d+R|\??[\d;]+n|[\d;]+t|\?[\d;]+\$y|\?[\d;]+u)$/.test(
        seq.slice(2),
      )
    ) {
      this.lastKeyAt = this.before
      return
    }
    if (seq.endsWith("u")) {
      const [first = "", second = ""] = body.split(";")
      const [mods, event] = second.split(":")
      const code = uint(first.split(":")[0]!)
      const modifiers = uint(mods || "1")
      if (event !== "3" && Number.isFinite(code) && Number.isFinite(modifiers))
        this.key(code, modifiers)
    } else if (seq.endsWith("_")) {
      // Win32 press reports count a UTF-16 pair once and may carry repeats.
      const fields = body.split(";")
      if (fields.length > 6 || fields.some((field) => field && !Number.isFinite(uint(field))))
        return
      const raw = Number(fields[2] || 0),
        down = Number(fields[3] || 0),
        flags = Number(fields[4] || 0),
        repeat = Number(fields[5] || 1)
      if (!down || !repeat || (raw >= 0xdc00 && raw <= 0xdfff)) return
      const code = raw >= 0xd800 && raw <= 0xdbff ? 0xfffd : raw
      const alt = !!(flags & 3),
        ctrl = !!(flags & 12),
        shift = !!(flags & 16)
      const mods =
        alt && ctrl && code >= 32
          ? 1
          : 1 + Number(shift) + 2 * Number(alt) + 4 * Number(ctrl && code !== 3 && code !== 21)
      this.key(code, mods, repeat)
    }
  }

  private replyByte(byte: number): boolean {
    const reply = this.reply
    if (!reply) return false
    const afterEsc = this.sequence === esc
    if (reply.kind === "start" || reply.kind === "code") {
      if (byte >= 48 && byte <= 57) reply.kind = "code"
      else if (reply.kind === "code" && byte === 59) reply.kind = "body"
      else this.reply = undefined
    } else if ((afterEsc && byte === 92) || (!afterEsc && reply.kind === "body" && byte === 7)) {
      this.count = reply.count
      this.lastKeyAt = reply.lastKeyAt
      this.slash = reply.slash
      this.sequence = ""
      this.reply = undefined
      return true
    } else if (afterEsc || (byte !== 27 && control(byte))) this.reply = undefined
    return false
  }

  track(bytes: Uint8Array, now: number, viewer?: number) {
    const same = this.viewer === viewer
    if (!same) {
      this.reply = undefined
      this.viewer = viewer
    }
    for (const [index, byte] of bytes.entries()) {
      if (this.replyByte(byte)) continue
      if (!this.sequence) this.before = this.lastKeyAt
      this.lastKeyAt = now
      const char = String.fromCharCode(byte)
      if (this.pasting) {
        if (byte === 27 || this.sequence) {
          this.sequence += char
          if (this.sequence === pasteEnd) {
            this.pasting = false
            this.sequence = ""
          } else if (!pasteEnd.startsWith(this.sequence)) {
            for (const ch of this.sequence) if ((ch.charCodeAt(0) & 0xc0) !== 0x80) this.count++
            this.sequence = byte === 27 ? esc : ""
            if (this.sequence) this.count--
          }
        } else if ((byte & 0xc0) !== 0x80) this.count++
      } else if (this.sequence === esc && (byte === 27 || (index === 0 && control(byte)))) {
        this.sequence = byte === 27 ? esc : ""
        if (byte !== 27) this.key(byte)
      } else if (byte === 27 || this.sequence) {
        this.sequence += char
        const seq = this.sequence
        if (seq === esc || seq === "\x1b[" || seq === "\x1bO") continue
        if (seq.length === 2 && "PX]^_".includes(char) && (index !== 0 || same)) {
          this.reply = {
            kind: char === "]" ? "start" : "st",
            count: this.count,
            lastKeyAt: this.before,
            slash: this.slash,
          }
        }
        if (
          seq.startsWith("\x1b[M")
            ? seq.length < 6
            : seq.startsWith("\x1b[") && (byte < 64 || byte > 126) && seq.length < 128
        )
          continue
        this.escape(seq)
        this.sequence = ""
      } else if (byte < 128) this.key(byte)
      else if ((byte & 0xc0) !== 0x80) {
        this.count++
        this.slash = false
      }
    }
  }
}

export class HumanInput {
  private readonly activity = new Map<string, Gate>()
  constructor(private readonly now: () => number = Date.now) {}

  read(address: string) {
    const gate = this.activity.get(address)
    return { lastKeyAt: gate?.lastKeyAt ?? null, typing: (gate?.count ?? 0) > 0 }
  }

  keys(address: string, bytes: Uint8Array, viewer?: number, blocked = false): void {
    const gate = this.activity.get(address) ?? new Gate()
    // A dialog consumes the key. Keep the draft under it intact.
    const count = gate.count
    gate.track(bytes, this.now(), viewer)
    if (blocked) gate.count = count
    this.activity.set(address, gate)
  }

  composer(address: string, typing: boolean): void {
    const gate = new Gate()
    gate.count = Number(typing)
    gate.lastKeyAt = this.now()
    this.activity.set(address, gate)
  }

  prune(live: ReadonlySet<string>): void {
    for (const address of this.activity.keys())
      if (!live.has(address)) this.activity.delete(address)
  }
}
