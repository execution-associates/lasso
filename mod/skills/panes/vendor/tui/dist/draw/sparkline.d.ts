import type { Frame } from "../app/frame.js";
import { type Rect } from "../cells/cells.js";
import type { StyleInput } from "../cells/style.js";
/** @experimental */
interface SparklineOptions {
    /** The value at the bottom; 0 by default. */
    min?: number;
    /** The value at the top; the largest shown by default. */
    max?: number;
    /** The theme's `primary` by default. */
    style?: number | StyleInput;
}
/**
 * A number's recent history as bars, one value per column with the newest at the right: latency,
 * throughput, prices. Only the last values that fit are shown, and they rise in eighths of a cell
 * through every row of `rect`.
 * @experimental
 */
declare function drawSparkline(frame: Frame, rect: Rect, values: readonly number[], options?: SparklineOptions): void;
export { drawSparkline, type SparklineOptions };
