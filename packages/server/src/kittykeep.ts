// Pictures drawn with kitty's Unicode placeholders, kept for the next viewer.
//
// herdr-core passes a program's kitty graphics to the viewers attached when
// it writes them, and leaves them out of an attach's replay. A picture drawn
// with placeholders (Claude Code's inline images) is two things: the image,
// transmitted once with `U=1`, and text cells that say where its pieces go.
// The replay has the text, so a page that reloads (or a second device) gets
// the cells but never the image. Throne keeps each such transmission as it
// passes to a viewer and sends it to every new viewer of that terminal before
// the replay; the terminal page keeps a `U=1` image without drawing anything
// (terminal/kittyPlaceholders.ts), so sending it again is harmless. Replayed
// commands are made quiet (`q=2`), so the page never answers the program.
//
// Only `U=1` transmissions are kept: a direct placement draws at the cursor,
// which a replay would put somewhere else.

const ESC = 0x1b
const APC = 0x5f // _
const ST = 0x5c // \
const G = 0x47

/** The most kept per terminal, and in all; the oldest goes first. */
const perTerminal = 32 * 1024 * 1024
const inAll = 128 * 1024 * 1024
/** One transmission larger than this is not kept. */
const perImage = 16 * 1024 * 1024

interface Kept {
  readonly bytes: Uint8Array
}

const keys = (control: string): Map<string, string> => {
  const out = new Map<string, string>()
  for (const pair of control.split(",")) {
    const eq = pair.indexOf("=")
    if (eq > 0) out.set(pair.slice(0, eq), pair.slice(eq + 1))
  }
  return out
}

/** The same command made quiet. */
export function quiet(control: string): string {
  return control
    .split(",")
    .filter((pair) => pair !== "" && !pair.startsWith("q="))
    .concat("q=2")
    .join(",")
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const apc = (control: string, payload: Uint8Array | undefined): Uint8Array => {
  const head = encoder.encode(`\x1b_G${control}${payload ? ";" : ""}`)
  const out = new Uint8Array(head.length + (payload?.length ?? 0) + 2)
  out.set(head, 0)
  if (payload) out.set(payload, head.length)
  out[out.length - 2] = ESC
  out[out.length - 1] = ST
  return out
}

/** Every terminal's kept pictures. */
export class KittyKeep {
  /** terminal -> image id -> transmission, oldest first. */
  private readonly byTerminal = new Map<string, Map<number, Kept>>()
  private total = 0

  /** What a new viewer of the terminal is sent before the replay. */
  replay(terminal: string): Uint8Array | undefined {
    const kept = this.byTerminal.get(terminal)
    if (!kept || kept.size === 0) return undefined
    let size = 0
    for (const one of kept.values()) size += one.bytes.length
    const out = new Uint8Array(size)
    let at = 0
    for (const one of kept.values()) {
      out.set(one.bytes, at)
      at += one.bytes.length
    }
    return out
  }

  /** A reader of one viewer's stream of the terminal. */
  reader(terminal: string): KittyReader {
    return new KittyReader(this, terminal)
  }

  put(terminal: string, imageId: number, bytes: Uint8Array): void {
    if (bytes.length > perImage) return
    // A picture sent again goes to the back, as the newest.
    this.remove(terminal, imageId)
    let kept = this.byTerminal.get(terminal)
    if (!kept) {
      kept = new Map()
      this.byTerminal.set(terminal, kept)
    }
    kept.set(imageId, { bytes })
    this.total += bytes.length
    let size = 0
    for (const one of kept.values()) size += one.bytes.length
    for (const [id, one] of kept) {
      if (size <= perTerminal) break
      size -= one.bytes.length
      this.remove(terminal, id)
    }
    while (this.total > inAll) {
      const [oldest] = this.byTerminal.keys()
      if (oldest === undefined) break
      this.forget(oldest)
    }
  }

  remove(terminal: string, imageId: number): void {
    const kept = this.byTerminal.get(terminal)
    const one = kept?.get(imageId)
    if (!kept || !one) return
    kept.delete(imageId)
    this.total -= one.bytes.length
    if (kept.size === 0) this.byTerminal.delete(terminal)
  }

  forget(terminal: string): void {
    const kept = this.byTerminal.get(terminal)
    if (!kept) return
    for (const one of kept.values()) this.total -= one.bytes.length
    this.byTerminal.delete(terminal)
  }

  /** How many bytes are kept in all (for tests). */
  get size(): number {
    return this.total
  }
}

/**
 * Follows one viewer's stream for kitty commands. A transmission is kept only
 * once its last chunk has passed, so two viewers of one terminal never mix
 * their chunks.
 */
export class KittyReader {
  /** 0 outside, 1 after ESC, 2 after ESC _, 3 inside a G command, 4 inside after ESC. */
  private state = 0
  private body: Array<number> = []
  private ignoring = false
  /** The transmission being received: its id and its commands so far. */
  private pending: { id: number; parts: Array<Uint8Array>; size: number } | undefined

  constructor(
    private readonly keep: KittyKeep,
    private readonly terminal: string,
  ) {}

  feed(bytes: Uint8Array): void {
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i]!
      switch (this.state) {
        case 0:
          if (b === ESC) this.state = 1
          break
        case 1:
          this.state = b === APC ? 2 : b === ESC ? 1 : 0
          break
        case 2:
          if (b === G) {
            this.state = 3
            this.body = []
            this.ignoring = false
          } else {
            this.state = b === ESC ? 1 : 0
          }
          break
        case 3: {
          if (b === ESC) {
            this.state = 4
            break
          }
          if (this.ignoring) break
          // A command bigger than any kept picture is not read further.
          if (this.body.length > perImage) {
            this.ignoring = true
            this.pending = undefined
            break
          }
          // Fast path: copy a run of plain bytes at once.
          let end = i
          while (end < bytes.length && bytes[end] !== ESC) end++
          for (let j = i; j < end; j++) this.body.push(bytes[j]!)
          i = end - 1
          break
        }
        case 4:
          if (b === ST) {
            this.state = 0
            if (!this.ignoring) this.command(Uint8Array.from(this.body))
            this.body = []
          } else {
            // ESC inside a command is not ours to judge: start over.
            this.state = b === ESC ? 1 : 0
            this.body = []
          }
          break
      }
    }
  }

  private command(body: Uint8Array): void {
    const semi = body.indexOf(0x3b)
    const control = decoder.decode(semi === -1 ? body : body.subarray(0, semi))
    const payload = semi === -1 ? undefined : body.subarray(semi + 1)
    const k = keys(control)
    const action = k.get("a") ?? "t"
    const id = Number(k.get("i"))
    const more = k.get("m") === "1"

    if (action === "d") {
      const what = k.get("d") ?? "a"
      if ((what === "i" || what === "I") && Number.isInteger(id)) {
        this.keep.remove(this.terminal, id)
      } else if (what === "A") {
        this.keep.forget(this.terminal)
      }
      return
    }
    // A continuation chunk names no action or id, only `m` (and `q`).
    const continuation = !k.has("a") && !k.has("i") && k.has("m") && this.pending !== undefined
    if (continuation) {
      const pending = this.pending!
      const part = apc(quiet(control), payload)
      pending.parts.push(part)
      pending.size += part.length
      if (pending.size > perImage) {
        this.pending = undefined
        return
      }
      if (!more) this.commit()
      return
    }
    this.pending = undefined
    if ((action !== "T" && action !== "t") || k.get("U") !== "1") return
    if (!Number.isInteger(id) || id <= 0) return
    const part = apc(quiet(control), payload)
    this.pending = { id, parts: [part], size: part.length }
    if (!more) this.commit()
  }

  private commit(): void {
    const pending = this.pending
    this.pending = undefined
    if (!pending) return
    const out = new Uint8Array(pending.size)
    let at = 0
    for (const part of pending.parts) {
      out.set(part, at)
      at += part.length
    }
    this.keep.put(this.terminal, pending.id, out)
  }
}
