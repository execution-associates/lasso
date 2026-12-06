import { setCell } from "../cells/cells.js";
const EMPTY = -1;
const UPPER = 0x2580;
const LOWER = 0x2584;
const FULL = 0x2588;
const BRAILLE = 0x2800;
// The dot of each pixel in a braille cell, by row then column.
const DOTS = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80];
// The part of a line inside the canvas, from 0 to 1 along it, as `cut` narrows it.
const range = new Float64Array(2);
/** Narrows `into` to where a line stays on one side of an edge; false when it never does. */
function cut(direction, distance, into) {
    if (direction === 0) {
        return distance >= 0;
    }
    const at = distance / direction;
    if (direction < 0) {
        if (at > (into[1] ?? 1)) {
            return false;
        }
        into[0] = Math.max(into[0] ?? 0, at);
    }
    else {
        if (at < (into[0] ?? 0)) {
            return false;
        }
        into[1] = Math.min(into[1] ?? 1, at);
    }
    return true;
}
/**
 * Pixels to draw on and then put on the screen with `drawCanvas`. Each pixel is a color,
 * `0xrrggbb`, or empty, which leaves what's under it. Coordinates are in pixels from the top left;
 * fractions round down, and what falls outside is left out.
 * @experimental
 */
function createCanvas(mode = "blocks") {
    const across = mode === "blocks" ? 1 : 2;
    const down = mode === "blocks" ? 2 : 4;
    let pixels = new Int32Array(0);
    const canvas = {
        mode,
        /** Pixels across. */
        width: 0,
        /** Pixels down. */
        height: 0,
        /** Sizes the canvas to `columns` by `rows` cells, and empties it. */
        resize(columns, rows) {
            const width = Math.max(0, columns | 0) * across;
            const height = Math.max(0, rows | 0) * down;
            if (width * height !== pixels.length) {
                pixels = new Int32Array(width * height);
            }
            canvas.width = width;
            canvas.height = height;
            pixels.fill(EMPTY);
        },
        /** Sets every pixel to `color`, or empties them all. */
        clear(color = EMPTY) {
            pixels.fill(color < 0 ? EMPTY : color & 0xffffff);
        },
        /** A pixel's color, or -1 when it's empty or outside. */
        get(x, y) {
            const column = Math.floor(x);
            const row = Math.floor(y);
            if (column < 0 || row < 0 || column >= canvas.width || row >= canvas.height) {
                return EMPTY;
            }
            return pixels[row * canvas.width + column] ?? EMPTY;
        },
        /** Sets a pixel to `color`, or empties it with -1. */
        set(x, y, color) {
            const column = Math.floor(x);
            const row = Math.floor(y);
            if (column < 0 || row < 0 || column >= canvas.width || row >= canvas.height) {
                return;
            }
            pixels[row * canvas.width + column] = color < 0 ? EMPTY : color & 0xffffff;
        },
        /**
         * A line from one pixel to another, both ends included. It's cut to the canvas first, so
         * one reaching far outside costs only what it shows.
         */
        line(x0, y0, x1, y1, color) {
            const spanX = x1 - x0;
            const spanY = y1 - y0;
            if (!Number.isFinite(spanX) || !Number.isFinite(spanY)) {
                return;
            }
            range[0] = 0;
            range[1] = 1;
            if (!cut(-spanX, x0, range) ||
                !cut(spanX, canvas.width - 0.5 - x0, range) ||
                !cut(-spanY, y0, range) ||
                !cut(spanY, canvas.height - 0.5 - y0, range)) {
                return;
            }
            const from = range[0] ?? 0;
            const to = range[1] ?? 1;
            let x = Math.floor(x0 + spanX * from);
            let y = Math.floor(y0 + spanY * from);
            const endX = Math.floor(x0 + spanX * to);
            const endY = Math.floor(y0 + spanY * to);
            const dx = Math.abs(endX - x);
            const dy = -Math.abs(endY - y);
            const stepX = x < endX ? 1 : -1;
            const stepY = y < endY ? 1 : -1;
            let error = dx + dy;
            let left = dx - dy + 1;
            while (left-- > 0) {
                canvas.set(x, y, color);
                if (x === endX && y === endY) {
                    return;
                }
                const twice = error * 2;
                if (twice >= dy) {
                    error += dy;
                    x += stepX;
                }
                if (twice <= dx) {
                    error += dx;
                    y += stepY;
                }
            }
        },
        /** A filled rectangle of `width` by `height` pixels. */
        rect(x, y, width, height, color) {
            const left = Math.max(0, Math.floor(x));
            const top = Math.max(0, Math.floor(y));
            const right = Math.min(canvas.width, Math.floor(x + width));
            const bottom = Math.min(canvas.height, Math.floor(y + height));
            const value = color < 0 ? EMPTY : color & 0xffffff;
            for (let row = top; row < bottom; row++) {
                pixels.fill(value, row * canvas.width + left, row * canvas.width + Math.max(left, right));
            }
        },
        /** A filled circle around a point. */
        circle(x, y, radius, color) {
            const reach = Math.max(0, radius);
            const top = Math.max(0, Math.floor(y - reach));
            const bottom = Math.min(canvas.height - 1, Math.floor(y + reach));
            for (let row = top; row <= bottom; row++) {
                const offset = row + 0.5 - y;
                const half = Math.sqrt(Math.max(0, reach * reach - offset * offset));
                canvas.rect(x - half + 0.5, row, half * 2, 1, color);
            }
        },
        /** @internal */
        pixels: () => pixels,
    };
    return canvas;
}
/**
 * Puts a canvas on the screen at `rect`'s top left, as far as both reach. A cell with no pixels
 * set is left as it was, so text or a background drawn first shows through.
 * @experimental
 */
function drawCanvas(frame, rect, canvas) {
    const pixels = canvas.pixels();
    const width = canvas.width;
    const blocks = canvas.mode === "blocks";
    const columns = Math.min(rect.columns, blocks ? width : width >> 1);
    const rows = Math.min(rect.rows, blocks ? canvas.height >> 1 : canvas.height >> 2);
    const styles = frame.styles;
    for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
            const x = rect.x + column;
            const y = rect.y + row;
            if (blocks) {
                const at = row * 2 * width + column;
                const top = pixels[at] ?? EMPTY;
                const bottom = pixels[at + width] ?? EMPTY;
                if (top === EMPTY && bottom === EMPTY) {
                    continue;
                }
                if (top === bottom) {
                    setCell(frame.cells, x, y, FULL, styles.colors(top, EMPTY));
                }
                else if (bottom === EMPTY) {
                    setCell(frame.cells, x, y, UPPER, styles.colors(top, EMPTY));
                }
                else if (top === EMPTY) {
                    setCell(frame.cells, x, y, LOWER, styles.colors(bottom, EMPTY));
                }
                else {
                    setCell(frame.cells, x, y, UPPER, styles.colors(top, bottom));
                }
                continue;
            }
            let dots = 0;
            let color = EMPTY;
            for (let dot = 0; dot < 8; dot++) {
                const value = pixels[(row * 4 + (dot >> 1)) * width + column * 2 + (dot & 1)] ?? EMPTY;
                if (value !== EMPTY) {
                    dots |= DOTS[dot] ?? 0;
                    if (color === EMPTY) {
                        color = value;
                    }
                }
            }
            if (dots) {
                setCell(frame.cells, x, y, BRAILLE + dots, styles.colors(color, EMPTY));
            }
        }
    }
}
export { createCanvas, drawCanvas };
