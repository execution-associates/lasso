import type { Frame } from "../app/frame.js";
import { type Rect } from "../cells/cells.js";
/**
 * How a canvas packs its pixels into cells. `blocks` has a pixel of any color above another in
 * each cell, for images, games and effects. `braille` has 2 by 4 dots in each cell, one color
 * per cell, for sharp lines and charts.
 * @experimental
 */
type CanvasMode = "blocks" | "braille";
/**
 * Pixels to draw on and then put on the screen with `drawCanvas`. Each pixel is a color,
 * `0xrrggbb`, or empty, which leaves what's under it. Coordinates are in pixels from the top left;
 * fractions round down, and what falls outside is left out.
 * @experimental
 */
declare function createCanvas(mode?: CanvasMode): {
    mode: CanvasMode;
    /** Pixels across. */
    width: number;
    /** Pixels down. */
    height: number;
    /** Sizes the canvas to `columns` by `rows` cells, and empties it. */
    resize(columns: number, rows: number): void;
    /** Sets every pixel to `color`, or empties them all. */
    clear(color?: number): void;
    /** A pixel's color, or -1 when it's empty or outside. */
    get(x: number, y: number): number;
    /** Sets a pixel to `color`, or empties it with -1. */
    set(x: number, y: number, color: number): void;
    /**
     * A line from one pixel to another, both ends included. It's cut to the canvas first, so
     * one reaching far outside costs only what it shows.
     */
    line(x0: number, y0: number, x1: number, y1: number, color: number): void;
    /** A filled rectangle of `width` by `height` pixels. */
    rect(x: number, y: number, width: number, height: number, color: number): void;
    /** A filled circle around a point. */
    circle(x: number, y: number, radius: number, color: number): void;
    /** @internal */
    pixels: () => Int32Array<ArrayBuffer>;
};
/** @experimental */
type Canvas = ReturnType<typeof createCanvas>;
/**
 * Puts a canvas on the screen at `rect`'s top left, as far as both reach. A cell with no pixels
 * set is left as it was, so text or a background drawn first shows through.
 * @experimental
 */
declare function drawCanvas(frame: Frame, rect: Rect, canvas: Canvas): void;
export { type Canvas, type CanvasMode, createCanvas, drawCanvas };
