import { setCell } from "../cells/cells.js";
const UPPER = 0x2580;
// A 4 by 4 ordered dither: each pixel's channels round up from its threshold, so a smooth
// gradient keeps its shades between the 32 levels a channel has.
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const THRESHOLDS = BAYER.map((value) => (value + 0.5) / 16);
/**
 * A color from red, green and blue, each 0 to 1 and clamped: what a shader usually returns.
 * @experimental
 */
function rgb(red, green, blue) {
    const r = Math.round(Math.max(0, Math.min(1, red)) * 255);
    const g = Math.round(Math.max(0, Math.min(1, green)) * 255);
    const b = Math.round(Math.max(0, Math.min(1, blue)) * 255);
    return (r << 16) | (g << 8) | b;
}
/**
 * Fills `rect` with a shader: `shade` is called for every pixel of every frame, two to a cell,
 * one above the other, so the rect is `columns` pixels across and `rows * 2` down. Colors are
 * kept in the cells' styles at 32 levels a channel, dithered, so a full screen of them adds no
 * styles and allocates nothing.
 * @experimental
 */
function drawShader(frame, rect, shade) {
    const cells = frame.cells;
    const styles = frame.styles;
    const left = Math.max(0, rect.x | 0);
    const top = Math.max(0, rect.y | 0);
    const right = Math.min(cells.columns, (rect.x + rect.columns) | 0);
    const bottom = Math.min(cells.rows, (rect.y + rect.rows) | 0);
    const time = frame.time / 1000;
    for (let row = top; row < bottom; row++) {
        const y = (row - rect.y) * 2;
        for (let column = left; column < right; column++) {
            const x = column - rect.x;
            const upper = shade(x, y, time);
            const lower = shade(x, y + 1, time);
            // The two pixels are dithered apart: the lower's threshold is a row down the matrix.
            const at = ((y & 3) << 2) | (x & 3);
            const style = styles.rgb(upper, lower, THRESHOLDS[at] ?? 0.5, THRESHOLDS[(at + 4) & 15] ?? 0.5);
            setCell(cells, column, row, UPPER, style);
        }
    }
}
export { drawShader, rgb };
