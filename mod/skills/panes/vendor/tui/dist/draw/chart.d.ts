import { type Frame } from "../app/frame.js";
import { type Rect } from "../cells/cells.js";
import type { StyleInput } from "../cells/style.js";
/** @experimental */
interface ChartSeries {
    /** The values, spread evenly across the chart; one that isn't a number is a gap. */
    values: readonly number[];
    /** Its line's style; the theme's `primary` by default. */
    style?: number | StyleInput;
}
/** @experimental */
interface ChartOptions {
    series: readonly ChartSeries[];
    /** The value at the bottom; the smallest shown by default. */
    min?: number;
    /** The value at the top; the largest shown by default. */
    max?: number;
    /** How the axis writes a value; up to two decimals by default. */
    format?: (value: number) => string;
}
/**
 * A line chart: series of values drawn in braille dots, 2 by 4 to a cell, with the axis on the
 * left labeled with the top and bottom values. It keeps its pixels between frames.
 * @experimental
 */
declare function createChart(): {
    draw: (frame: Frame, rect: Rect, options: ChartOptions) => void;
};
/** @experimental */
type Chart = ReturnType<typeof createChart>;
export { type Chart, type ChartOptions, type ChartSeries, createChart };
