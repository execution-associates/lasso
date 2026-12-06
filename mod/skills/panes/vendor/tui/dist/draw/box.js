import { write } from "../cells/cells.js";
import { truncate } from "../text/text.js";
const borders = {
    rounded: ["╭", "╮", "╰", "╯", "─", "│"],
    single: ["┌", "┐", "└", "┘", "─", "│"],
    double: ["╔", "╗", "╚", "╝", "═", "║"],
    heavy: ["┏", "┓", "┗", "┛", "━", "┃"],
};
/**
 * Draws a border around `rect`, with an optional title in its top edge, and returns the rect
 * inside it.
 * @experimental
 */
function drawBox(cells, rect, options = {}) {
    const [topLeft, topRight, bottomLeft, bottomRight, across, down] = borders[options.border ?? "rounded"];
    const style = options.style ?? 0;
    const right = rect.x + rect.columns;
    const bottom = rect.y + rect.rows - 1;
    if (rect.columns < 2 || rect.rows < 2) {
        return { x: rect.x, y: rect.y, columns: 0, rows: 0 };
    }
    const line = across.repeat(rect.columns - 2);
    write(cells, rect.x, rect.y, topLeft + line + topRight, style, right);
    write(cells, rect.x, bottom, bottomLeft + line + bottomRight, style, right);
    for (let row = rect.y + 1; row < bottom; row++) {
        write(cells, rect.x, row, down, style, right);
        write(cells, right - 1, row, down, style, right);
    }
    if (options.title && rect.columns > 4) {
        const title = ` ${truncate(options.title, rect.columns - 4)} `;
        write(cells, rect.x + 1, rect.y, title, options.titleStyle ?? style, right - 1);
    }
    return { x: rect.x + 1, y: rect.y + 1, columns: rect.columns - 2, rows: rect.rows - 2 };
}
export { drawBox };
