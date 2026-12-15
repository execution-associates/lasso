// @vitest-environment happy-dom
//
// kittyPlacements.ts and kittyPlaceholders.ts reach into private parts of the
// pinned @xterm/xterm and @xterm/addon-image (see package.json). When those
// change shape, both switch themselves off with a console warning and the
// terminal quietly loses Claude Code's inline images. This runs them against
// a REAL Terminal and ImageAddon, so a version bump that moves the internals
// fails here instead. Run it after bumping either package.
import { ImageAddon } from "@xterm/addon-image"
import type { Terminal } from "@xterm/xterm"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { createTerminal } from "./createTerminal.ts"
import { DIACRITICS, installKittyPlaceholders, PLACEHOLDER } from "./kittyPlaceholders.ts"
import { installKittyPlacementTracking } from "./kittyPlacements.ts"

/** Every private path the two files touch, and what it must be. */
const shape: ReadonlyArray<readonly [string, "function" | "map" | "number" | "object"]> = [
  ["addon._handlers", "map"],
  ["kitty", "object"],
  ["kitty._parseControlDataString", "function"],
  ["kitty._createBitmap", "function"],
  ["kitty._handleDelete", "function"],
  ["kitty._displayImage", "function"],
  ["kitty._renderer", "object"],
  ["kitty._kittyStorage", "object"],
  ["kitty._kittyStorage.storeImage", "function"],
  ["kitty._kittyStorage.getImage", "function"],
  ["kitty._kittyStorage.addImage", "function"],
  ["kitty._kittyStorage._kittyIdToStorageId", "map"],
  ["kitty._kittyStorage._storageIdToKittyId", "map"],
  ["kitty._kittyStorage._storage._images", "map"],
  ["kitty._kittyStorage._storage._lastId", "number"],
  ["kitty._kittyStorage._storage._writeToCell", "function"],
  ["kitty._kittyStorage._storage.render", "function"],
  ["kitty._kittyStorage._storage.deleteImage", "function"],
  ["core._inputHandler.print", "function"],
  ["core.buffer.getNullCell", "function"],
  ["core.buffer.lines.get", "function"],
]

const at = (root: Record<string, unknown>, path: string): unknown =>
  path.split(".").reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], root)

const is = (v: unknown, kind: string) =>
  kind === "map"
    ? v instanceof Map
    : kind === "object"
      ? typeof v === "object" && v !== null
      : typeof v === kind

function make() {
  const term = createTerminal({ cols: 20, rows: 6 })
  const addon = new ImageAddon({ kittySupport: true })
  term.loadAddon(addon)
  return { term, addon }
}

const write = (term: Terminal, data: string) =>
  new Promise<void>((resolve) => term.write(data, resolve))

/** A kitty APC command. */
const apc = (control: string, payload = "") =>
  `\x1b_G${control}${payload ? `;${payload}` : ""}\x1b\\`

/** A placeholder cell for (row, col) of the image whose id is in the foreground colour. */
const cell = (row: number, col: number) =>
  String.fromCodePoint(PLACEHOLDER, DIACRITICS[row]!, DIACRITICS[col]!)

// It needs a DOM, so `bun test` at the root (which has none) skips it; vitest runs it.
describe.skipIf(typeof document === "undefined")(
  "the pinned xterm and image addon still have the private parts the kitty hooks use",
  () => {
    let term: Terminal
    let addon: ImageAddon
    const warn = vi.spyOn(console, "warn")

    beforeEach(() => {
      ;({ term, addon } = make())
    })
    afterEach(() => {
      term.dispose()
      vi.unstubAllGlobals()
    })

    test("every path is there, with the right kind of value", () => {
      const a = addon as unknown as { _handlers?: Map<string, unknown> }
      const root = {
        addon: a,
        kitty: a._handlers?.get("kitty"),
        core: (term as unknown as { _core: unknown })._core,
      } as Record<string, unknown>
      const missing = shape
        .filter(([path, kind]) => !is(at(root, path), kind))
        .map(([p, k]) => `${p} (${k})`)
      expect(
        missing,
        "private parts the kitty hooks need are gone; see kittyPlaceholders.ts",
      ).toEqual([])
    })

    test("both hooks attach", () => {
      expect(installKittyPlacementTracking(addon, term), "kittyPlacements.ts would be off").toBe(
        true,
      )
      expect(installKittyPlaceholders(addon, term), "kittyPlaceholders.ts would be off").toBe(true)
      expect(warn).not.toHaveBeenCalled()
    })

    test("a U=1 picture's placeholder cells become tiles in the addon's storage", async () => {
      // happy-dom decodes nothing and measures no cells: stand in for both.
      vi.stubGlobal(
        "createImageBitmap",
        vi.fn(async () => ({ width: 20, height: 10, close() {} }) as unknown as ImageBitmap),
      )
      const kitty = (
        addon as unknown as { _handlers: Map<string, { _renderer: object }> }
      )._handlers.get("kitty")!
      Object.defineProperty(kitty._renderer, "cellSize", { get: () => ({ width: 10, height: 10 }) })
      expect(installKittyPlacementTracking(addon, term)).toBe(true)
      expect(installKittyPlaceholders(addon, term)).toBe(true)

      // Image 7: 2×1 RGBA pixels, a virtual placement 2 columns by 1 row, quiet.
      const pixels = btoa(String.fromCharCode(255, 0, 0, 255, 0, 0, 255, 255))
      await write(term, apc("a=T,U=1,i=7,f=32,s=2,v=1,c=2,r=1,q=2", pixels))
      // A U=1 transmit is kept, not drawn at the cursor.
      expect(term.buffer.active.cursorX).toBe(0)
      expect(term.buffer.active.cursorY).toBe(0)

      // Two placeholder cells, id 7 in the foreground (256-colour index 7).
      await write(term, `\x1b[38;5;7m${cell(0, 0)}${cell(0, 1)}\x1b[39m`)
      await vi.waitFor(() => expect(createImageBitmap).toHaveBeenCalled())

      const core = (
        term as unknown as {
          _core: {
            buffer: {
              lines: {
                get(y: number): {
                  getExtended(x: number): { payload: unknown }
                  getString(x: number): string
                }
              }
            }
          }
        }
      )._core
      const line = core.buffer.lines.get(0)
      const tiles = [0, 1].map(
        (x) => line.getExtended(x).payload as { imageId?: number; tileId?: number } | undefined,
      )
      expect(tiles.map((t) => t?.tileId)).toEqual([0, 1])
      expect(tiles[0]?.imageId).toBeGreaterThan(0)
      expect(tiles[1]?.imageId).toBe(tiles[0]?.imageId)
      // The placeholder text is blanked, so no box shows.
      expect([line.getString(0), line.getString(1)]).toEqual([" ", " "])

      // The tile's storage entry is the picture, fitted to the 2×1 cells.
      const storage = (
        kitty as unknown as {
          _kittyStorage: {
            _storage: { _images: Map<number, { orig?: { width: number; height: number } }> }
          }
        }
      )._kittyStorage._storage
      await vi.waitFor(() => expect(storage._images.get(tiles[0]!.imageId!)?.orig).toBeDefined())
      const orig = storage._images.get(tiles[0]!.imageId!)!.orig!
      expect([orig.width, orig.height]).toEqual([20, 10])
      expect(warn).not.toHaveBeenCalled()
    })
  },
)
