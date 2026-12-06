import type { Frame } from "../app/frame.js";
import { type Rect } from "../cells/cells.js";
/**
 * What a shader gives each pixel: its color, `0xrrggbb`, from where it is, in pixels from the
 * rect's top left, and `time`, the frame's in seconds.
 * @experimental
 */
type Shade = (x: number, y: number, time: number) => number;
/**
 * A color from red, green and blue, each 0 to 1 and clamped: what a shader usually returns.
 * @experimental
 */
declare function rgb(red: number, green: number, blue: number): number;
/**
 * Fills `rect` with a shader: `shade` is called for every pixel of every frame, two to a cell,
 * one above the other, so the rect is `columns` pixels across and `rows * 2` down. Colors are
 * kept in the cells' styles at 32 levels a channel, dithered, so a full screen of them adds no
 * styles and allocates nothing.
 * @experimental
 */
declare function drawShader(frame: Frame, rect: Rect, shade: Shade): void;
export { drawShader, rgb, type Shade };
