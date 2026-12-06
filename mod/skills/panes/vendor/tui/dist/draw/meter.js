import { setCell } from "../cells/cells.js";
// A cell filled from the left by one to seven eighths.
const EIGHTHS = [0x258f, 0x258e, 0x258d, 0x258c, 0x258b, 0x258a, 0x2589];
const FULL = 0x2588;
const TRACK = 0x2591;
/**
 * A bar filled from the left to `value`, from 0 to 1, in eighths of a cell: progress, a quota,
 * CPU or memory, health. It fills every row of `rect`.
 * @experimental
 */
function drawMeter(frame, rect, value, options = {}) {
    const fill = options.style ?? frame.theme.primary;
    const rest = options.track ?? frame.theme.muted;
    const style = typeof fill === "number" ? fill : frame.styles.style(fill);
    const track = typeof rest === "number" ? rest : frame.styles.style(rest);
    const share = Number.isNaN(value) ? 0 : Math.max(0, Math.min(1, value));
    const eighths = Math.round(share * rect.columns * 8);
    const full = eighths >> 3;
    const part = eighths & 7;
    for (let row = 0; row < rect.rows; row++) {
        const y = rect.y + row;
        for (let column = 0; column < rect.columns; column++) {
            const x = rect.x + column;
            if (column < full) {
                setCell(frame.cells, x, y, FULL, style);
            }
            else if (column === full && part) {
                setCell(frame.cells, x, y, EIGHTHS[part - 1] ?? FULL, style);
            }
            else {
                setCell(frame.cells, x, y, TRACK, track);
            }
        }
    }
}
export { drawMeter };
