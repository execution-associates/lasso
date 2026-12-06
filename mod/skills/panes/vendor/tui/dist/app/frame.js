import { fill, write } from "../cells/cells.js";
import { defaultTheme } from "./theme.js";
let serials = 0;
function createFrame(cells, styles, redraw, theme = defaultTheme) {
    return {
        cells,
        styles,
        theme,
        rect: { x: 0, y: 0, columns: cells.columns, rows: cells.rows },
        cursor: null,
        time: 0,
        delta: 0,
        fps: 0,
        held: () => false,
        copy: () => { },
        animate: () => { },
        animating: false,
        pointer: { x: -1, y: -1 },
        graphics: false,
        graphicsOut: [],
        mouse: false,
        regions: [],
        owner: "",
        focusables: [],
        focused: "",
        serial: serials++,
        generation: 0,
        seen: new Set(),
        trapDepth: 0,
        traps: [],
        agents: [],
        redraw,
    };
}
/**
 * Writes one line of text at a point of the frame, clipped to `rect`'s right edge when given.
 * @experimental
 */
function text(frame, x, y, value, style = 0, clip = frame.rect) {
    if (y < clip.y || y >= clip.y + clip.rows) {
        return x;
    }
    const id = typeof style === "number" ? style : frame.styles.style(style);
    return write(frame.cells, Math.max(x, clip.x), y, value, id, clip.x + clip.columns);
}
/**
 * Fills a rect of the frame with spaces in `style`: a background.
 * @experimental
 */
function paint(frame, rect, style = 0) {
    fill(frame.cells, rect, typeof style === "number" ? style : frame.styles.style(style));
}
/**
 * Splits a rect into rows or columns. A positive size is that many cells, a negative one a share
 * of what's left: `[3, -1, -2]` is three cells, then a third and two thirds of the rest.
 * @experimental
 */
function split(rect, direction, sizes, gap = 0) {
    const total = direction === "rows" ? rect.rows : rect.columns;
    let fixed = gap * Math.max(0, sizes.length - 1);
    let shares = 0;
    for (const size of sizes) {
        if (size >= 0) {
            fixed += size;
        }
        else {
            shares -= size;
        }
    }
    const left = Math.max(0, total - fixed);
    const out = [];
    let at = 0;
    let given = 0;
    sizes.forEach((size, index) => {
        let length = size >= 0 ? size : Math.floor((left * -size) / Math.max(1, shares));
        if (size < 0) {
            given += length;
            // The last share takes what rounding left over.
            if (sizes.slice(index + 1).every((later) => later >= 0)) {
                length += left - given;
            }
        }
        length = Math.max(0, Math.min(length, total - at));
        out.push(direction === "rows"
            ? { x: rect.x, y: rect.y + at, columns: rect.columns, rows: length }
            : { x: rect.x + at, y: rect.y, columns: length, rows: rect.rows });
        at += length + gap;
    });
    return out;
}
/**
 * The rect inside another, by `padding` cells on every side, or `[vertical, horizontal]`.
 * @experimental
 */
function inset(rect, padding) {
    const vertical = typeof padding === "number" ? padding : padding[0];
    const horizontal = typeof padding === "number" ? padding : padding[1];
    return {
        x: rect.x + horizontal,
        y: rect.y + vertical,
        columns: Math.max(0, rect.columns - horizontal * 2),
        rows: Math.max(0, rect.rows - vertical * 2),
    };
}
/**
 * A rect of `columns` by `rows` centered in another: where a dialog goes.
 * @experimental
 */
function center(rect, columns, rows) {
    const width = Math.min(columns, rect.columns);
    const height = Math.min(rows, rect.rows);
    return {
        x: rect.x + Math.floor((rect.columns - width) / 2),
        y: rect.y + Math.floor((rect.rows - height) / 2),
        columns: width,
        rows: height,
    };
}
export { center, createFrame, inset, paint, split, text };
