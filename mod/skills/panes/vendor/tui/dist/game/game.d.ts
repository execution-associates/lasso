import { type Rect } from "../cells/cells.js";
import type { StyleInput, Styles } from "../cells/style.js";
import type { Frame } from "../app/frame.js";
/**
 * How a sprite or tilemap draws one of its characters: the character it draws, when that isn't
 * the character itself, and its style.
 * @experimental
 */
interface Paint extends StyleInput {
    /** What it draws instead of the key: `"r": { char: "█", fg: "#ff5f5f" }`. */
    char?: string;
}
/**
 * One kind of tile of a tilemap: how it draws, and whether bodies stop at it.
 * @experimental
 */
interface Tile extends Paint {
    /** Whether `moveBody` stops a body at it. */
    solid?: boolean;
}
/**
 * A picture of characters, a string a row, that a game draws where its thing is. Each character
 * draws as itself, or as its `palette` says: `{ r: { char: "█", fg: "#ff5f5f" } }`. A space, and a
 * character that isn't one cell wide, is transparent: what's under it shows through.
 * @experimental
 */
declare function createSprite(art: readonly string[], palette?: Record<string, Paint>): {
    columns: number;
    rows: number;
    chars: Int32Array<ArrayBuffer>;
    paints: Uint16Array<ArrayBuffer>;
    idsFor: (styles: Styles) => number[];
};
/** @experimental */
type Sprite = ReturnType<typeof createSprite>;
/**
 * Draws a sprite with its top left at a cell, rounded, and only inside `clip`: the frame by
 * default, or the part of the screen the game is in.
 * @experimental
 */
declare function drawSprite(frame: Frame, sprite: Sprite, x: number, y: number, clip?: Rect): void;
/**
 * A grid of tiles, a string a row, a character a tile: `#` for a wall, `.` for the floor, as
 * `tiles` says. A character `tiles` doesn't name draws as itself, and isn't solid. Outside the
 * map is solid, so nothing walks off it.
 * @experimental
 */
declare function createTilemap(rows: readonly string[], tiles: Record<string, Tile>): {
    columns: number;
    rows: number;
    /** @internal Each cell's tile, by its index in `keys`. */
    cells: Uint16Array<ArrayBuffer>;
    /** @internal */
    keys: string[];
    /** @internal */
    drawn: number[];
    /** @internal */
    solids: number[];
    /** @internal */
    idsFor: (styles: Styles) => number[];
    /** The tile's character at a cell, or "" outside the map. */
    get(x: number, y: number): string;
    /** Puts a tile at a cell: a gem picked up becomes floor. Outside the map it does nothing. */
    set(x: number, y: number, key: string): void;
    /** Whether the cell is a solid tile, or outside the map. */
    solid(x: number, y: number): boolean;
    /** Where each tile of a character is, top to bottom: where the player and gems start. */
    find(key: string): {
        x: number;
        y: number;
    }[];
};
/** @experimental */
type Tilemap = ReturnType<typeof createTilemap>;
/**
 * Where a game's view of a map is: the map cell at the view's top left. `follow` keeps a point,
 * the player, in the middle of the view, and the view inside the map.
 * @experimental
 */
declare function createCamera(): {
    x: number;
    y: number;
    /** Centers `x`, `y` in a view of `columns` by `rows`, kept inside `map` when it's bigger. */
    follow(x: number, y: number, columns: number, rows: number, map: Tilemap): void;
};
/** @experimental */
type Camera = ReturnType<typeof createCamera>;
/**
 * Draws the part of a map that `camera` sees into `rect`. Draw the map first, then the sprites
 * at `rect.x + x - camera.x`, `rect.y + y - camera.y`.
 * @experimental
 */
declare function drawTilemap(frame: Frame, map: Tilemap, rect: Rect, camera: Camera): void;
/**
 * Whether two boxes overlap: a box is a rect in cells, which can be fractions of one. Boxes that
 * only touch don't.
 * @experimental
 */
declare function overlaps(a: Rect, b: Rect): boolean;
/**
 * Which sides of a body `moveBody` stopped it on: `hit & Hit.bottom` is standing on the ground.
 * @experimental
 */
declare const Hit: {
    readonly left: 1;
    readonly right: 2;
    readonly top: 4;
    readonly bottom: 8;
};
/**
 * Moves a body, a box in cells, by `dx` across then `dy` down, and stops it against the map's
 * solid tiles: it ends flush with what it hit. Returns the sides it hit, as `Hit`'s bits, 0 when
 * it hit nothing.
 * @experimental
 */
declare function moveBody(map: Tilemap, body: Rect, dx: number, dy: number): number;
/**
 * Whether any cell under the box holds one of a tile's character: a player on a gem, or in lava.
 * @experimental
 */
declare function touches(map: Tilemap, box: Rect, key: string): boolean;
/** @experimental */
interface FixedStepOptions {
    /** How many times a second `tick` runs. 60 by default. */
    rate?: number;
    /**
     * The most time one frame catches up, in milliseconds: after a stall, the game slows for a
     * moment rather than running hundreds of ticks at once. 250 by default.
     */
    most?: number;
}
/**
 * Runs a game's `tick` at a fixed rate, whatever the frame rate: the same moves give the same
 * game on every machine. Call `update(frame)` in the view each frame; it runs as many ticks as the
 * time since the last frame holds, and returns how far it is to the next one, 0 to 1, to draw
 * things between where they were and where they are with `lerp`. It asks for the next frame, so
 * an app without `fps` keeps drawing.
 * @experimental
 */
declare function createFixedStep(tick: (seconds: number) => void, options?: FixedStepOptions): {
    /** How far it is between the last tick and the next, as of the last `update`. */
    alpha: number;
    /** The ticks it has run. */
    ticks: number;
    /** Runs the ticks this frame owes, and returns `alpha`. */
    update(frame: Frame): number;
    /** Starts again from the next frame, after a pause: the time paused isn't caught up. */
    reset(): void;
};
/** @experimental */
type FixedStep = ReturnType<typeof createFixedStep>;
/**
 * The number `amount` of the way from `from` to `to`: where to draw a thing between ticks.
 * @experimental
 */
declare function lerp(from: number, to: number, amount: number): number;
export { type Camera, createCamera, createFixedStep, createSprite, createTilemap, drawSprite, drawTilemap, type FixedStep, type FixedStepOptions, Hit, lerp, moveBody, overlaps, type Paint, type Sprite, type Tile, type Tilemap, touches, };
