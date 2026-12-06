import type { Frame } from "../app/frame.js";
import { type Rect } from "../cells/cells.js";
import type { StyleInput } from "../cells/style.js";
/** @experimental */
interface MeterOptions {
    /** The filled part; the theme's `primary` by default. */
    style?: number | StyleInput;
    /** The rest; the theme's `muted` by default. */
    track?: number | StyleInput;
}
/**
 * A bar filled from the left to `value`, from 0 to 1, in eighths of a cell: progress, a quota,
 * CPU or memory, health. It fills every row of `rect`.
 * @experimental
 */
declare function drawMeter(frame: Frame, rect: Rect, value: number, options?: MeterOptions): void;
export { drawMeter, type MeterOptions };
