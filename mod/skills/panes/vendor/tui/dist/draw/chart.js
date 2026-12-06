import { text } from "../app/frame.js";
import { setCell } from "../cells/cells.js";
import { createCanvas } from "./canvas.js";
const BRAILLE = 0x2800;
// The dot of each pixel in a braille cell, by row then column.
const DOTS = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80];
const AXIS = 0x2502;
const TICK = 0x2524;
function formatValue(value) {
    return String(Math.round(value * 100) / 100);
}
/**
 * A line chart: series of values drawn in braille dots, 2 by 4 to a cell, with the axis on the
 * left labeled with the top and bottom values. It keeps its pixels between frames.
 * @experimental
 */
function createChart() {
    const canvas = createCanvas("braille");
    const styles = [];
    function draw(frame, rect, options) {
        const series = options.series;
        let min = options.min ?? Number.POSITIVE_INFINITY;
        let max = options.max ?? Number.NEGATIVE_INFINITY;
        for (const line of series) {
            for (const value of line.values) {
                if (Number.isFinite(value)) {
                    if (options.min === undefined && value < min) {
                        min = value;
                    }
                    if (options.max === undefined && value > max) {
                        max = value;
                    }
                }
            }
        }
        if (!Number.isFinite(min) || !Number.isFinite(max)) {
            min = 0;
            max = 1;
        }
        if (max <= min) {
            max = min + 1;
        }
        const format = options.format ?? formatValue;
        const top = format(max);
        const bottom = format(min);
        const gutter = Math.max(top.length, bottom.length);
        const labeled = rect.columns > gutter + 2 && rect.rows > 1;
        const left = labeled ? gutter + 1 : 0;
        const area = { x: rect.x + left, y: rect.y, columns: rect.columns - left, rows: rect.rows };
        if (labeled) {
            const muted = frame.styles.style(frame.theme.muted);
            text(frame, rect.x + gutter - top.length, rect.y, top, muted, rect);
            text(frame, rect.x + gutter - bottom.length, rect.y + rect.rows - 1, bottom, muted, rect);
            for (let row = 0; row < rect.rows; row++) {
                const tick = row === 0 || row === rect.rows - 1;
                setCell(frame.cells, rect.x + gutter, rect.y + row, tick ? TICK : AXIS, muted);
            }
        }
        canvas.resize(area.columns, area.rows);
        const width = canvas.width;
        const height = canvas.height;
        styles.length = 0;
        for (let index = 0; index < series.length; index++) {
            const line = series[index];
            if (!line) {
                continue;
            }
            const given = line.style ?? frame.theme.primary;
            styles.push(typeof given === "number" ? given : frame.styles.style(given));
            const values = line.values;
            const last = values.length - 1;
            let lastX = Number.NaN;
            let lastY = Number.NaN;
            for (let at = 0; at <= last; at++) {
                const value = values[at] ?? Number.NaN;
                if (!Number.isFinite(value)) {
                    lastX = Number.NaN;
                    continue;
                }
                const x = last > 0 ? (at * (width - 1)) / last : 0;
                const share = (Math.max(min, Math.min(max, value)) - min) / (max - min);
                const y = (height - 1) * (1 - share);
                if (Number.isNaN(lastX)) {
                    canvas.set(x, y, index + 1);
                }
                else {
                    canvas.line(lastX, lastY, x, y, index + 1);
                }
                lastX = x;
                lastY = y;
            }
        }
        const pixels = canvas.pixels();
        for (let row = 0; row < area.rows; row++) {
            for (let column = 0; column < area.columns; column++) {
                let dots = 0;
                let owner = -1;
                for (let dot = 0; dot < 8; dot++) {
                    const value = pixels[(row * 4 + (dot >> 1)) * width + column * 2 + (dot & 1)] ?? -1;
                    if (value > 0) {
                        dots |= DOTS[dot] ?? 0;
                        if (owner < 0) {
                            owner = value - 1;
                        }
                    }
                }
                if (dots) {
                    setCell(frame.cells, area.x + column, area.y + row, BRAILLE + dots, styles[owner] ?? 0);
                }
            }
        }
    }
    return { draw };
}
export { createChart };
