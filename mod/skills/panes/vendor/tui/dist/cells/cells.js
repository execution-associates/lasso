import { clusterEnd, clusterWidth, isControl, scan } from "../text/text.js";
const SPACE = 0x20;
const CLUSTER = 0x80000000;
const CONTINUATION = 0;
/**
 * A screen of cells, row by row: a character, its style and its width in each. A wide
 * character's second cell is a continuation (width 0). Characters of more than one code point,
 * like a family emoji, are kept in `clusters`, and the cell holds their index.
 * @experimental
 */
function createCells(columns, rows) {
    const size = Math.max(0, columns) * Math.max(0, rows);
    const cells = {
        columns: Math.max(0, columns) | 0,
        rows: Math.max(0, rows) | 0,
        chars: new Uint32Array(size).fill(SPACE),
        styles: new Uint32Array(size),
        widths: new Uint8Array(size).fill(1),
        clusters: [],
        ambiguousWidth: 1,
    };
    return cells;
}
/** The character a control code is drawn as, so it never reaches the terminal. */
function pictureOf(codePoint) {
    if (codePoint === 0x09) {
        return SPACE;
    }
    if (codePoint < 0x20) {
        return 0x2400 + codePoint;
    }
    if (codePoint === 0x7f) {
        return 0x2421;
    }
    return 0xfffd;
}
function blank(cells, at, style) {
    cells.chars[at] = SPACE;
    cells.widths[at] = 1;
    cells.styles[at] = style;
}
/** Clears what a write at `at` breaks: half of a wide character on either side. */
function release(cells, at, rowStart, rowEnd) {
    if (cells.widths[at] === 0 && at > rowStart) {
        blank(cells, at - 1, cells.styles[at - 1]);
    }
    if (cells.widths[at] === 2 && at + 1 < rowEnd) {
        blank(cells, at + 1, cells.styles[at + 1]);
    }
}
/**
 * Writes one line of `text` at column `x` of row `y`, in `style`, clipped to `right` (exclusive)
 * and the screen. Returns the column after the last cell written. A wide character that would
 * cross the edge is left out and its cell filled with a space.
 * @experimental
 */
function write(cells, x, y, text, style = 0, right = cells.columns) {
    let column = x | 0;
    const row = y | 0;
    const edge = Math.min(right | 0, cells.columns);
    if (row < 0 || row >= cells.rows || column >= edge) {
        return column;
    }
    const rowStart = row * cells.columns;
    const rowEnd = rowStart + cells.columns;
    const chars = cells.chars;
    const widths = cells.widths;
    const styles = cells.styles;
    const length = text.length;
    let index = 0;
    while (index < length && column < edge) {
        const unit = text.charCodeAt(index);
        // Printable ASCII before ASCII is a cell of its own: nothing after it joins it.
        if (unit >= 0x20 &&
            unit < 0x7f &&
            column >= 0 &&
            (index + 1 === length || text.charCodeAt(index + 1) < 0x80)) {
            const at = rowStart + column;
            if (widths[at] !== 1) {
                release(cells, at, rowStart, rowEnd);
            }
            chars[at] = unit;
            widths[at] = 1;
            styles[at] = style;
            column++;
            index++;
            continue;
        }
        const packed = scan(text, index, cells.ambiguousWidth);
        const end = clusterEnd(packed);
        const width = clusterWidth(packed);
        const start = index;
        index = end;
        if (width === 0) {
            continue;
        }
        if (column < 0) {
            column += width;
            continue;
        }
        const at = rowStart + column;
        if (column + width > edge) {
            release(cells, at, rowStart, rowEnd);
            blank(cells, at, style);
            column = edge;
            break;
        }
        if (cells.widths[at] !== 1) {
            release(cells, at, rowStart, rowEnd);
        }
        if (end === start + 1 && unit >= 0x20 && unit < 0x7f) {
            cells.chars[at] = unit;
            cells.widths[at] = 1;
            cells.styles[at] = style;
            column += 1;
            continue;
        }
        const codePoint = text.codePointAt(start) ?? SPACE;
        if (end - start === (codePoint > 0xffff ? 2 : 1)) {
            cells.chars[at] = isControl(codePoint) ? pictureOf(codePoint) : codePoint;
        }
        else {
            cells.chars[at] = (CLUSTER | cells.clusters.length) >>> 0;
            cells.clusters.push(text.slice(start, end));
        }
        cells.widths[at] = width;
        cells.styles[at] = style;
        if (width === 2) {
            if (cells.widths[at + 1] !== 1) {
                release(cells, at + 1, rowStart, rowEnd);
            }
            cells.chars[at + 1] = CONTINUATION;
            cells.widths[at + 1] = 0;
            cells.styles[at + 1] = style;
        }
        column += width;
    }
    return column;
}
/**
 * Sets one cell to a single-width character, without the work of `write`: what a canvas,
 * meter or sparkline draws with, cell by cell. Outside the screen it does nothing.
 * @experimental
 */
function setCell(cells, x, y, codePoint, style = 0) {
    const column = x | 0;
    const row = y | 0;
    if (column < 0 || row < 0 || column >= cells.columns || row >= cells.rows) {
        return;
    }
    const rowStart = row * cells.columns;
    const at = rowStart + column;
    if (cells.widths[at] !== 1) {
        release(cells, at, rowStart, rowStart + cells.columns);
    }
    // A control code is drawn as its picture, as text is: one from a sprite, a tilemap, or anyone's
    // data never reaches the terminal as a command.
    cells.chars[at] = isControl(codePoint) ? pictureOf(codePoint) : codePoint;
    cells.widths[at] = 1;
    cells.styles[at] = style;
}
/**
 * Sets one cell to a character of several code points kept as they are, one cell wide: what an
 * image's placeholders are drawn with. Outside the screen it does nothing.
 * @experimental
 */
function setCluster(cells, x, y, cluster, style = 0) {
    const column = x | 0;
    const row = y | 0;
    if (column < 0 || row < 0 || column >= cells.columns || row >= cells.rows) {
        return;
    }
    const rowStart = row * cells.columns;
    const at = rowStart + column;
    if (cells.widths[at] !== 1) {
        release(cells, at, rowStart, rowStart + cells.columns);
    }
    // A cluster with a control code in it is drawn as one replacement character, never sent as is.
    for (let index = 0; index < cluster.length; index++) {
        if (isControl(cluster.charCodeAt(index))) {
            cells.chars[at] = 0xfffd;
            cells.widths[at] = 1;
            cells.styles[at] = style;
            return;
        }
    }
    cells.chars[at] = (CLUSTER | cells.clusters.length) >>> 0;
    cells.clusters.push(cluster);
    cells.widths[at] = 1;
    cells.styles[at] = style;
}
/**
 * Fills a rectangle with spaces in `style`.
 * @experimental
 */
function fill(cells, rect, style = 0) {
    const left = Math.max(0, rect.x | 0);
    const top = Math.max(0, rect.y | 0);
    const right = Math.min(cells.columns, (rect.x + rect.columns) | 0);
    const bottom = Math.min(cells.rows, (rect.y + rect.rows) | 0);
    for (let row = top; row < bottom; row++) {
        const rowStart = row * cells.columns;
        if (left < right) {
            release(cells, rowStart + left, rowStart, rowStart + cells.columns);
            release(cells, rowStart + right - 1, rowStart, rowStart + cells.columns);
        }
        for (let column = left; column < right; column++) {
            blank(cells, rowStart + column, style);
        }
    }
}
/**
 * Empties the screen for the next frame.
 * @experimental
 */
function clear(cells) {
    cells.chars.fill(SPACE);
    cells.styles.fill(0);
    cells.widths.fill(1);
    cells.clusters.length = 0;
}
/**
 * The text of row `y`, as a person would read it: for tests and agents.
 * @experimental
 */
/** The text of the cell at `at`, or "" for the right half of a wide character. */
function cellText(cells, at) {
    if (cells.widths[at] === 0) {
        return "";
    }
    const value = cells.chars[at] ?? 0x20;
    return value >= CLUSTER ? (cells.clusters[value - CLUSTER] ?? "") : String.fromCodePoint(value);
}
function rowText(cells, y) {
    let text = "";
    const rowStart = (y | 0) * cells.columns;
    for (let column = 0; column < cells.columns; column++) {
        text += cellText(cells, rowStart + column);
    }
    return text;
}
export { cellText, clear, CLUSTER, createCells, fill, rowText, setCell, setCluster, write, };
