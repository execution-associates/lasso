import { type Cells, type Rect } from "../cells/cells.js";
declare const borders: {
    rounded: string[];
    single: string[];
    double: string[];
    heavy: string[];
};
/** @experimental */
type Border = keyof typeof borders;
/**
 * Draws a border around `rect`, with an optional title in its top edge, and returns the rect
 * inside it.
 * @experimental
 */
declare function drawBox(cells: Cells, rect: Rect, options?: {
    border?: Border;
    style?: number;
    title?: string;
    titleStyle?: number;
}): {
    x: number;
    y: number;
    columns: number;
    rows: number;
};
export { type Border, drawBox };
