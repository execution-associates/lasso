import type { Frame } from "../app/frame.js";
import { type Rect } from "../cells/cells.js";
/**
 * An image to draw with `drawImage`, from its pixels: 4 bytes each, red, green, blue and alpha,
 * row by row from the top left. Its pixels are read when it's first drawn at a size.
 * @experimental
 */
declare function createImage(pixels: Uint8Array, width: number, height: number): {
    width: number;
    height: number;
    pixels: Uint8Array<ArrayBufferLike>;
    /** @internal Its id for the terminal. */
    id: number;
    /** @internal Whether the terminal has it. */
    sent: boolean;
    /** @internal The size of its placement in the terminal, in cells. */
    columns: number;
    rows: number;
    /** @internal What it's drawn with in half blocks, and the size it was fitted to. */
    canvas: {
        mode: import("./canvas.js").CanvasMode;
        width: number;
        height: number;
        resize(columns: number, rows: number): void;
        clear(color?: number): void;
        get(x: number, y: number): number;
        set(x: number, y: number, color: number): void;
        line(x0: number, y0: number, x1: number, y1: number, color: number): void;
        rect(x: number, y: number, width: number, height: number, color: number): void;
        circle(x: number, y: number, radius: number, color: number): void;
        pixels: () => Int32Array<ArrayBuffer>;
    };
    fitted: string;
};
/** @experimental */
type Image = ReturnType<typeof createImage>;
/**
 * Draws an image in `rect`, as large as fits with its shape kept. In a terminal with the kitty
 * graphics protocol's placeholders, such as kitty and Ghostty, it's the image itself, sent once:
 * its cells are text, so what's drawn over them covers it. Elsewhere it's drawn in half blocks.
 * @experimental
 */
declare function drawImage(frame: Frame, rect: Rect, image: Image): void;
export { createImage, drawImage, type Image };
