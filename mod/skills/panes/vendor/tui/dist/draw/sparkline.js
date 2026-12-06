import { setCell } from "../cells/cells.js";
// A cell filled from the bottom by one to eight eighths.
const BARS = [0x2581, 0x2582, 0x2583, 0x2584, 0x2585, 0x2586, 0x2587, 0x2588];
/**
 * A number's recent history as bars, one value per column with the newest at the right: latency,
 * throughput, prices. Only the last values that fit are shown, and they rise in eighths of a cell
 * through every row of `rect`.
 * @experimental
 */
function drawSparkline(frame, rect, values, options = {}) {
    const given = options.style ?? frame.theme.primary;
    const style = typeof given === "number" ? given : frame.styles.style(given);
    const shown = Math.min(values.length, Math.max(0, rect.columns));
    const first = values.length - shown;
    const min = options.min ?? 0;
    let max = options.max ?? Number.NEGATIVE_INFINITY;
    if (options.max === undefined) {
        for (let index = first; index < values.length; index++) {
            const value = values[index] ?? Number.NaN;
            if (value > max) {
                max = value;
            }
        }
    }
    const range = max - min;
    const height = rect.rows * 8;
    const x = rect.x + rect.columns - shown;
    for (let column = 0; column < shown; column++) {
        const value = values[first + column] ?? Number.NaN;
        if (!(range > 0) || Number.isNaN(value)) {
            continue;
        }
        let eighths = Math.round(((Math.min(max, value) - min) / range) * height);
        for (let row = rect.rows - 1; row >= 0 && eighths > 0; row--) {
            setCell(frame.cells, x + column, rect.y + row, BARS[Math.min(8, eighths) - 1] ?? 0x2588, style);
            eighths -= 8;
        }
    }
}
export { drawSparkline };
