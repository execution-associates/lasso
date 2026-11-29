// Kitty's Unicode placeholders for xterm's image addon.
//
// A program can transmit an image with `U=1`: a virtual placement, drawn
// nowhere by itself. It then writes text cells of U+10EEEE where the picture
// goes, each carrying the image id in its foreground colour and its row and
// column in the image as combining marks (kitty's rowcolumn-diacritics). The
// text moves, scrolls and is redrawn like any text, and the terminal paints
// the picture's piece in each cell. Claude Code draws every inline image this
// way under herdr-core (which says it is Ghostty), and has no other way.
//
// @xterm/addon-image 0.10 has no placeholder support: it draws a `U=1` image
// at the cursor as if it were a direct placement (moving the cursor), and the
// cells show as boxes with marks. This file adds it from outside the addon:
//
//   - a `U=1` command is turned into a plain transmit (or a no-op for `a=p`)
//     before the addon acts on it, and its columns and rows are kept;
//   - each picture placed that way gets one entry in the addon's own image
//     storage, the image fitted into its cells, and every placeholder cell is
//     tagged with that entry's tile, so the addon paints it, scrolls it with
//     its text and rescales it with the font, as it does its own images;
//   - the placeholder's text is replaced with a space, so no box shows where
//     the picture leaves a margin or has not arrived yet;
//   - a cell whose image the page has never seen (a picture transmitted before
//     a reload) keeps what it said in a mark of its own, and becomes a tile
//     when that image arrives.
//
// It reaches into private parts of the addon and of xterm, so it checks they
// are there and does nothing when they are not.

/** The cell kitty reserves for a placeholder. */
export const PLACEHOLDER = 0x10eeee

/** kitty's rowcolumn-diacritics: the nth mark means row (or column) n. */
export const DIACRITICS: ReadonlyArray<number> = [
  0x0305, 0x030d, 0x030e, 0x0310, 0x0312, 0x033d, 0x033e, 0x033f, 0x0346, 0x034a, 0x034b, 0x034c,
  0x0350, 0x0351, 0x0352, 0x0357, 0x035b, 0x0363, 0x0364, 0x0365, 0x0366, 0x0367, 0x0368, 0x0369,
  0x036a, 0x036b, 0x036c, 0x036d, 0x036e, 0x036f, 0x0483, 0x0484, 0x0485, 0x0486, 0x0487, 0x0592,
  0x0593, 0x0594, 0x0595, 0x0597, 0x0598, 0x0599, 0x059c, 0x059d, 0x059e, 0x059f, 0x05a0, 0x05a1,
  0x05a8, 0x05a9, 0x05ab, 0x05ac, 0x05af, 0x05c4, 0x0610, 0x0611, 0x0612, 0x0613, 0x0614, 0x0615,
  0x0616, 0x0617, 0x0657, 0x0658, 0x0659, 0x065a, 0x065b, 0x065d, 0x065e, 0x06d6, 0x06d7, 0x06d8,
  0x06d9, 0x06da, 0x06db, 0x06dc, 0x06df, 0x06e0, 0x06e1, 0x06e2, 0x06e4, 0x06e7, 0x06e8, 0x06eb,
  0x06ec, 0x0730, 0x0732, 0x0733, 0x0735, 0x0736, 0x073a, 0x073d, 0x073f, 0x0740, 0x0741, 0x0743,
  0x0745, 0x0747, 0x0749, 0x074a, 0x07eb, 0x07ec, 0x07ed, 0x07ee, 0x07ef, 0x07f0, 0x07f1, 0x07f3,
  0x0816, 0x0817, 0x0818, 0x0819, 0x081b, 0x081c, 0x081d, 0x081e, 0x081f, 0x0820, 0x0821, 0x0822,
  0x0823, 0x0825, 0x0826, 0x0827, 0x0829, 0x082a, 0x082b, 0x082c, 0x082d, 0x0951, 0x0953, 0x0954,
  0x0f82, 0x0f83, 0x0f86, 0x0f87, 0x135d, 0x135e, 0x135f, 0x17dd, 0x193a, 0x1a17, 0x1a75, 0x1a76,
  0x1a77, 0x1a78, 0x1a79, 0x1a7a, 0x1a7b, 0x1a7c, 0x1b6b, 0x1b6d, 0x1b6e, 0x1b6f, 0x1b70, 0x1b71,
  0x1b72, 0x1b73, 0x1cd0, 0x1cd1, 0x1cd2, 0x1cda, 0x1cdb, 0x1ce0, 0x1dc0, 0x1dc1, 0x1dc3, 0x1dc4,
  0x1dc5, 0x1dc6, 0x1dc7, 0x1dc8, 0x1dc9, 0x1dcb, 0x1dcc, 0x1dd1, 0x1dd2, 0x1dd3, 0x1dd4, 0x1dd5,
  0x1dd6, 0x1dd7, 0x1dd8, 0x1dd9, 0x1dda, 0x1ddb, 0x1ddc, 0x1ddd, 0x1dde, 0x1ddf, 0x1de0, 0x1de1,
  0x1de2, 0x1de3, 0x1de4, 0x1de5, 0x1de6, 0x1dfe, 0x20d0, 0x20d1, 0x20d4, 0x20d5, 0x20d6, 0x20d7,
  0x20db, 0x20dc, 0x20e1, 0x20e7, 0x20e9, 0x20f0, 0x2cef, 0x2cf0, 0x2cf1, 0x2de0, 0x2de1, 0x2de2,
  0x2de3, 0x2de4, 0x2de5, 0x2de6, 0x2de7, 0x2de8, 0x2de9, 0x2dea, 0x2deb, 0x2dec, 0x2ded, 0x2dee,
  0x2def, 0x2df0, 0x2df1, 0x2df2, 0x2df3, 0x2df4, 0x2df5, 0x2df6, 0x2df7, 0x2df8, 0x2df9, 0x2dfa,
  0x2dfb, 0x2dfc, 0x2dfd, 0x2dfe, 0x2dff, 0xa66f, 0xa67c, 0xa67d, 0xa6f0, 0xa6f1, 0xa8e0, 0xa8e1,
  0xa8e2, 0xa8e3, 0xa8e4, 0xa8e5, 0xa8e6, 0xa8e7, 0xa8e8, 0xa8e9, 0xa8ea, 0xa8eb, 0xa8ec, 0xa8ed,
  0xa8ee, 0xa8ef, 0xa8f0, 0xa8f1, 0xaab0, 0xaab2, 0xaab3, 0xaab7, 0xaab8, 0xaabe, 0xaabf, 0xaac1,
  0xfe20, 0xfe21, 0xfe22, 0xfe23, 0xfe24, 0xfe25, 0xfe26, 0x10a0f, 0x10a38, 0x1d185, 0x1d186,
  0x1d187, 0x1d188, 0x1d189, 0x1d1aa, 0x1d1ab, 0x1d1ac, 0x1d1ad, 0x1d242, 0x1d243, 0x1d244,
]

const diacriticIndex = new Map(DIACRITICS.map((cp, i) => [cp, i]))

/** What a placeholder cell's marks say: row, column, the id's top byte. */
export interface PlaceholderMarks {
  readonly row?: number
  readonly col?: number
  readonly high?: number
}

/** The marks of a cell's text, or undefined when it is not a placeholder. */
export function marksOf(chars: string): PlaceholderMarks | undefined {
  if (chars.codePointAt(0) !== PLACEHOLDER) return undefined
  const found: Array<number> = []
  // U+10EEEE is two UTF-16 units; the marks follow it.
  for (const ch of chars.slice(2)) {
    const n = diacriticIndex.get(ch.codePointAt(0)!)
    if (n === undefined) break
    found.push(n)
    if (found.length === 3) break
  }
  const [row, col, high] = found
  return {
    ...(row !== undefined ? { row } : {}),
    ...(col !== undefined ? { col } : {}),
    ...(high !== undefined ? { high } : {}),
  }
}

/** One placeholder cell of a row, before its left neighbour is consulted. */
export interface RawPlaceholder {
  readonly marks: PlaceholderMarks
  /** The id's low 24 bits, from the foreground colour. */
  readonly low: number
}

/** Where a placeholder cell is in which image. */
export interface PlaceholderCell {
  readonly imageId: number
  readonly row: number
  readonly col: number
  readonly high: number
  readonly low: number
}

/**
 * kitty's rules for marks left out: a cell with no row continues the
 * placeholder to its left (same row, next column), one with a row but no
 * column continues it when the row matches, and the id's top byte is the left
 * cell's when this one is the next column of the same row.
 */
export function resolveRow(
  cells: ReadonlyArray<RawPlaceholder | undefined>,
): Array<PlaceholderCell | undefined> {
  const out: Array<PlaceholderCell | undefined> = []
  for (let x = 0; x < cells.length; x++) {
    const cell = cells[x]
    if (!cell) {
      out.push(undefined)
      continue
    }
    const left = out[x - 1]
    const same = left !== undefined && left.low === cell.low
    const { marks } = cell
    let row: number
    let col: number
    let high: number
    if (marks.row === undefined) {
      row = same ? left.row : 0
      col = same ? left.col + 1 : 0
      high = same ? left.high : 0
    } else if (marks.col === undefined) {
      const cont = same && left.row === marks.row
      row = marks.row
      col = cont ? left.col + 1 : 0
      high = cont ? left.high : 0
    } else {
      row = marks.row
      col = marks.col
      high = marks.high ?? (same && left.row === row && left.col === col - 1 ? left.high : 0)
    }
    out.push({ imageId: ((high << 24) >>> 0) + cell.low, row, col, high, low: cell.low })
  }
  return out
}

/** A virtual placement as its command gave it. */
export interface VirtualPlacement {
  readonly imageId: number
  readonly columns?: number
  readonly rows?: number
}

/**
 * Reads a kitty command's control data. A `U=1` command comes back with its
 * action changed so the addon only keeps the data (`T` becomes `t`) or does
 * nothing (`p` becomes a query, answered OK), along with its placement.
 */
export function rewriteVirtual(control: string): {
  readonly control: string
  readonly virtual?: VirtualPlacement
} {
  const pairs = control.split(",")
  const keys = new Map<string, string>()
  for (const pair of pairs) {
    const eq = pair.indexOf("=")
    if (eq > 0) keys.set(pair.slice(0, eq), pair.slice(eq + 1))
  }
  if (keys.get("U") !== "1") return { control }
  const action = keys.get("a") ?? "t"
  const id = Number(keys.get("i"))
  if (!Number.isInteger(id) || id <= 0) return { control }
  let next: string
  if (action === "T") next = "t"
  else if (action === "p") next = "q"
  else return { control }
  const rewritten = pairs
    .filter((pair) => !pair.startsWith("U=") && !pair.startsWith("a="))
    .concat(`a=${next}`)
    .join(",")
  const num = (key: string) => {
    const value = Number(keys.get(key))
    return Number.isInteger(value) && value > 0 ? value : undefined
  }
  const columns = num("c")
  const rows = num("r")
  return {
    control: rewritten,
    virtual: {
      imageId: id,
      ...(columns !== undefined ? { columns } : {}),
      ...(rows !== undefined ? { rows } : {}),
    },
  }
}

/** Where kitty draws an image in its cells: fitted, centred. */
export function fitRect(
  image: { readonly width: number; readonly height: number },
  box: { readonly width: number; readonly height: number },
): { x: number; y: number; width: number; height: number } {
  const scale = Math.min(box.width / image.width, box.height / image.height)
  const width = image.width * scale
  const height = image.height * scale
  return { x: (box.width - width) / 2, y: (box.height - height) / 2, width, height }
}

// ---------------------------------------------------------------------------
// The wiring. Everything below talks to private parts of the addon and xterm.

interface Size {
  width: number
  height: number
}

interface ImageSpec {
  orig: HTMLCanvasElement | ImageBitmap | undefined
  origCellSize: Size
  actual: HTMLCanvasElement | ImageBitmap | undefined
  actualCellSize: Size
  marker: undefined
  tileCount: number
  bufferType: "normal" | "alternate"
  layer: "top" | "bottom"
  zIndex: number
}

interface Line {
  length: number
  getString(x: number): string
  getBg(x: number): number
  getExtended(x: number): { payload: unknown }
  loadCell(x: number, cell: Cell): Cell
  setCell(x: number, cell: Cell): void
}

interface Cell {
  content: number
  combinedData: string
  bg: number
  extended: { clone(): { payload: unknown }; payload: unknown }
  getChars(): string
  isFgRGB(): boolean
  isFgPalette(): boolean
  getFgColor(): number
  updateExtended(): void
}

interface Core {
  buffer: {
    ybase: number
    ydisp: number
    y: number
    lines: { length: number; get(i: number): Line | undefined }
    getNullCell(): Cell
  }
  rows: number
  _inputHandler: { print(data: Uint32Array, start: number, end: number): void }
}

interface Storage {
  _images: Map<number, ImageSpec>
  _lastId: number
  _writeToCell(line: Line, x: number, storageId: number, tileId: number): void
  render(range: { start: number; end: number }): void
}

interface KittyData {
  id: number
}

interface Handler {
  _parseControlDataString(): string
  _createBitmap(image: KittyData): Promise<ImageBitmap>
  _handleDelete(cmd: { deleteSelector?: string; id?: number }): boolean
  _renderer: { cellSize: Size; document?: Document }
  _kittyStorage: {
    storeImage(id: number | undefined, data: unknown): number
    getImage(id: number): KittyData | undefined
    _storage: Storage
  }
}

const isFn = (v: unknown): v is (...args: never[]) => unknown => typeof v === "function"

/** A cell whose image has not been seen yet, kept in the cell itself. */
class Waiting {
  constructor(
    readonly imageId: number,
    readonly row: number,
    readonly col: number,
  ) {}
}

interface Entry {
  readonly imageId: number
  storageId: number
  columns?: number
  rows?: number
  bitmap?: ImageBitmap
  /** The cell size the storage entry was drawn for. */
  builtFor?: Size
  tiles: number
  /** Bumped by every transmission, so a stale decode is dropped. */
  generation: number
}

const maxEntries = 64

/** The cell size xterm draws at, when it has one. */
const validSize = (size: Size): boolean => size.width > 0 && size.height > 0

export function installKittyPlaceholders(addon: unknown, terminal: unknown): boolean {
  try {
    const handlers = (addon as { _handlers?: unknown })._handlers
    if (!(handlers instanceof Map)) return false
    const h = handlers.get("kitty") as Partial<Handler> | undefined
    const ks = h?._kittyStorage
    const storage = ks?._storage as Partial<Storage> | undefined
    const core = (terminal as { _core?: Partial<Core> })._core
    if (
      !h ||
      !ks ||
      !storage ||
      !core?.buffer ||
      !isFn(h._parseControlDataString) ||
      !isFn(h._createBitmap) ||
      !isFn(h._handleDelete) ||
      !h._renderer ||
      !isFn(ks.storeImage) ||
      !isFn(ks.getImage) ||
      !(storage._images instanceof Map) ||
      typeof storage._lastId !== "number" ||
      !isFn(storage._writeToCell) ||
      !isFn(storage.render) ||
      !isFn(core._inputHandler?.print) ||
      !isFn(core.buffer.getNullCell)
    ) {
      return false
    }
    wire(
      h as Handler,
      storage as Storage,
      core as Core,
      terminal as {
        onWriteParsed(f: () => void): unknown
        refresh(a: number, b: number): void
      },
    )
    return true
  } catch {
    return false
  }
}

function wire(
  handler: Handler,
  storage: Storage,
  core: Core,
  terminal: { onWriteParsed(f: () => void): unknown; refresh(a: number, b: number): void },
): void {
  const ks = handler._kittyStorage
  const entries = new Map<number, Entry>()
  const CellData = core.buffer.getNullCell().constructor as new () => Cell
  const work = new CellData()
  let waiting = 0

  const entryOf = (imageId: number): Entry => {
    let entry = entries.get(imageId)
    if (!entry) {
      // Pictures are kept across a reconnect (its replay redraws their cells),
      // so the oldest goes once there are many.
      if (entries.size >= maxEntries) drop(entries.values().next().value!)
      entry = { imageId, storageId: ++storage._lastId, tiles: 0, generation: 0 }
      entries.set(imageId, entry)
    }
    return entry
  }
  const drop = (entry: Entry) => {
    entries.delete(entry.imageId)
    entry.bitmap?.close()
    storage._images.delete(entry.storageId)
  }

  // The size of an entry's picture in cells: the placement's, else the image's own.
  const cellsOf = (entry: Entry, cell: Size): { columns: number; rows: number } | undefined => {
    const b = entry.bitmap
    const columns = entry.columns ?? (b ? Math.max(1, Math.ceil(b.width / cell.width)) : undefined)
    const rows = entry.rows ?? (b ? Math.max(1, Math.ceil(b.height / cell.height)) : undefined)
    if (columns === undefined || rows === undefined) return undefined
    // Keep what was worked out, so tiles already tagged keep their meaning.
    entry.columns = columns
    entry.rows = rows
    return { columns, rows }
  }

  // Draws an entry's picture into the addon's storage at the current cell size:
  // floor(columns × width) wide, so the addon counts exactly `columns` tiles a row.
  const build = (entry: Entry) => {
    const cell = handler._renderer.cellSize
    if (!validSize(cell)) return
    const cells = cellsOf(entry, cell)
    if (!cells) return
    const doc = handler._renderer.document ?? document
    const canvas = doc.createElement("canvas")
    canvas.width = Math.max(1, Math.floor(cells.columns * cell.width))
    canvas.height = Math.max(1, Math.floor(cells.rows * cell.height))
    const ctx = canvas.getContext("2d")
    if (ctx && entry.bitmap) {
      const r = fitRect(entry.bitmap, canvas)
      ctx.drawImage(entry.bitmap, r.x, r.y, r.width, r.height)
    }
    const size = { width: cell.width, height: cell.height }
    storage._images.set(entry.storageId, {
      orig: canvas,
      origCellSize: size,
      actual: canvas,
      actualCellSize: { ...size },
      marker: undefined,
      tileCount: Math.max(1, entry.tiles),
      bufferType: "normal",
      layer: "top",
      zIndex: 0,
    })
    entry.builtFor = size
  }

  // Before the addon paints: every picture at the cell size it is painted at
  // (the addon's own rescale rounds up, which would shift the tiles a column).
  const render = storage.render.bind(storage)
  storage.render = (range) => {
    const cell = handler._renderer.cellSize
    for (const entry of entries.values()) {
      const spec = storage._images.get(entry.storageId)
      const stale =
        !spec ||
        entry.builtFor === undefined ||
        entry.builtFor.width !== cell.width ||
        entry.builtFor.height !== cell.height
      if (stale && (entry.bitmap || entry.columns !== undefined)) build(entry)
      else if (spec) spec.tileCount = Math.max(spec.tileCount, 1)
    }
    render(range)
  }

  const refreshAll = () => terminal.refresh(0, core.rows - 1)

  // A `U=1` command keeps its data and nothing else.
  let lastVirtual: VirtualPlacement | undefined
  const parse = handler._parseControlDataString.bind(handler)
  handler._parseControlDataString = () => {
    const { control, virtual } = rewriteVirtual(parse())
    lastVirtual = virtual
    if (virtual) {
      const entry = entryOf(virtual.imageId)
      const changed = entry.columns !== virtual.columns || entry.rows !== virtual.rows
      if (changed && entry.tiles > 0) {
        // Tiles tagged for the old size would mean other pieces: start over.
        drop(entry)
      }
      const fresh = entryOf(virtual.imageId)
      if (virtual.columns !== undefined) fresh.columns = virtual.columns
      if (virtual.rows !== undefined) fresh.rows = virtual.rows
      // Blank until the picture is decoded, so nothing flashes meanwhile.
      if (fresh.columns !== undefined && fresh.rows !== undefined) build(fresh)
    }
    return control
  }

  // Its data arrived: decode it for every placeholder that shows it.
  const storeImage = ks.storeImage.bind(ks)
  ks.storeImage = (id, data) => {
    const imageId = storeImage(id, data)
    const entry = entries.get(imageId)
    if (entry || lastVirtual?.imageId === imageId) {
      const target = entry ?? entryOf(imageId)
      const generation = ++target.generation
      const image = ks.getImage(imageId)
      if (image) {
        handler
          ._createBitmap(image)
          .then((bitmap) => {
            if (entries.get(imageId) !== target || target.generation !== generation) {
              bitmap.close()
              return
            }
            target.bitmap?.close()
            target.bitmap = bitmap
            build(target)
            if (waiting > 0) adoptWaiting(imageId)
            refreshAll()
          })
          .catch(() => undefined)
      }
    }
    return imageId
  }

  // Deleting an image (by id, or all with A) takes its placeholders' picture.
  const handleDelete = handler._handleDelete.bind(handler)
  handler._handleDelete = (cmd) => {
    const selector = cmd.deleteSelector ?? "a"
    if ((selector === "i" || selector === "I") && cmd.id !== undefined) {
      const entry = entries.get(cmd.id)
      if (entry) drop(entry)
    } else if (selector === "A") {
      for (const entry of Array.from(entries.values())) drop(entry)
    }
    return handleDelete(cmd)
  }

  // Which lines a write printed a placeholder on, from the top of the buffer.
  let from: number | undefined
  const print = core._inputHandler.print.bind(core._inputHandler)
  core._inputHandler.print = (data, start, end) => {
    if (from === undefined) {
      for (let i = start; i < end; i++) {
        if (data[i] === PLACEHOLDER) {
          from = core.buffer.ybase + core.buffer.y
          break
        }
      }
    }
    print(data, start, end)
  }

  const blank = (line: Line, x: number) => {
    line.loadCell(x, work)
    work.content = 32 | (1 << 22)
    work.combinedData = ""
    line.setCell(x, work)
  }
  const mark = (line: Line, x: number, payload: unknown) => {
    line.loadCell(x, work)
    const ext = work.extended.clone()
    ext.payload = payload
    work.extended = ext as Cell["extended"]
    work.updateExtended()
    line.setCell(x, work)
  }
  const tile = (line: Line, x: number, cell: PlaceholderCell) => {
    const entry = entries.get(cell.imageId)
    if (!entry || entry.columns === undefined || entry.rows === undefined) {
      mark(line, x, new Waiting(cell.imageId, cell.row, cell.col))
      waiting++
    } else if (cell.row < entry.rows && cell.col < entry.columns) {
      storage._writeToCell(line, x, entry.storageId, cell.row * entry.columns + cell.col)
      entry.tiles++
      const spec = storage._images.get(entry.storageId)
      if (spec) spec.tileCount = Math.max(spec.tileCount, entry.tiles)
    }
    blank(line, x)
  }

  const scanLine = (line: Line) => {
    let raw: Array<RawPlaceholder | undefined> | undefined
    for (let x = 0; x < line.length; x++) {
      const chars = line.getString(x)
      if (chars.codePointAt(0) !== PLACEHOLDER) continue
      const marks = marksOf(chars)
      if (!marks) continue
      line.loadCell(x, work)
      const low = work.isFgRGB() || work.isFgPalette() ? work.getFgColor() & 0xffffff : 0
      raw ??= Array.from<RawPlaceholder | undefined>({ length: line.length })
      raw[x] = { marks, low }
    }
    if (!raw) return false
    const resolved = resolveRow(raw)
    for (let x = 0; x < resolved.length; x++) {
      const cell = resolved[x]
      if (cell) tile(line, x, cell)
    }
    return true
  }

  terminal.onWriteParsed(() => {
    if (from === undefined) return
    const buffer = core.buffer
    // The whole screen, and above it whatever this write scrolled away.
    const top = Math.max(0, Math.min(from, buffer.ybase))
    from = undefined
    const bottom = Math.min(buffer.lines.length - 1, buffer.ybase + core.rows - 1)
    let any = false
    for (let y = top; y <= bottom; y++) {
      const line = buffer.lines.get(y)
      if (line && scanLine(line)) any = true
    }
    if (any) refreshAll()
  })

  // An image arrived that cells were waiting for: they become its tiles.
  const adoptWaiting = (imageId: number) => {
    const entry = entries.get(imageId)
    if (!entry || entry.columns === undefined || entry.rows === undefined) return
    const lines = core.buffer.lines
    for (let y = 0; y < lines.length; y++) {
      const line = lines.get(y)
      if (!line) continue
      for (let x = 0; x < line.length; x++) {
        if (!(line.getBg(x) & 0x10000000)) continue
        const payload = line.getExtended(x).payload
        if (!(payload instanceof Waiting) || payload.imageId !== imageId) continue
        waiting--
        mark(line, x, undefined)
        if (payload.row < entry.rows && payload.col < entry.columns) {
          storage._writeToCell(line, x, entry.storageId, payload.row * entry.columns + payload.col)
          entry.tiles++
        }
      }
    }
    const spec = storage._images.get(entry.storageId)
    if (spec) spec.tileCount = Math.max(spec.tileCount, entry.tiles, 1)
  }
}
