import { CLUSTER, createCells, rowText } from "./cells.js";
import { BOLD, DEFAULT_COLOR, DIM, INVERSE, ITALIC, PACKED, packedColor, RGB, STRIKETHROUGH, UNDERLINE, } from "./style.js";
// An unchanged stretch this short is rewritten rather than skipped with a cursor move.
const GAP = 4;
function createOutput() {
    const out = { bytes: new Uint8Array(64 * 1024), length: 0 };
    return out;
}
function room(out, more) {
    if (out.length + more <= out.bytes.length) {
        return;
    }
    const grown = new Uint8Array(Math.max(out.bytes.length * 2, out.length + more));
    grown.set(out.bytes.subarray(0, out.length));
    out.bytes = grown;
}
function writeAscii(out, value) {
    room(out, value.length);
    const bytes = out.bytes;
    let length = out.length;
    for (let index = 0; index < value.length; index++) {
        bytes[length++] = value.charCodeAt(index);
    }
    out.length = length;
}
function writeNumber(out, value) {
    room(out, 10);
    const bytes = out.bytes;
    if (value === 0) {
        bytes[out.length++] = 0x30;
        return;
    }
    let divisor = 1;
    while (divisor * 10 <= value) {
        divisor *= 10;
    }
    let length = out.length;
    while (divisor > 0) {
        bytes[length++] = 0x30 + (((value / divisor) | 0) % 10);
        divisor = (divisor / 10) | 0;
    }
    out.length = length;
}
function writeCodePoint(out, value) {
    room(out, 4);
    const bytes = out.bytes;
    let length = out.length;
    if (value < 0x80) {
        bytes[length++] = value;
    }
    else if (value < 0x800) {
        bytes[length++] = 0xc0 | (value >> 6);
        bytes[length++] = 0x80 | (value & 0x3f);
    }
    else if (value < 0x10000) {
        bytes[length++] = 0xe0 | (value >> 12);
        bytes[length++] = 0x80 | ((value >> 6) & 0x3f);
        bytes[length++] = 0x80 | (value & 0x3f);
    }
    else {
        bytes[length++] = 0xf0 | (value >> 18);
        bytes[length++] = 0x80 | ((value >> 12) & 0x3f);
        bytes[length++] = 0x80 | ((value >> 6) & 0x3f);
        bytes[length++] = 0x80 | (value & 0x3f);
    }
    out.length = length;
}
function writeText(out, value) {
    for (let index = 0; index < value.length;) {
        const point = value.codePointAt(index) ?? 0x20;
        writeCodePoint(out, point);
        index += point > 0xffff ? 2 : 1;
    }
}
const cube = [0, 95, 135, 175, 215, 255];
function nearestLevel(value) {
    let best = 0;
    for (let index = 1; index < 6; index++) {
        if (Math.abs(cube[index] - value) < Math.abs(cube[best] - value)) {
            best = index;
        }
    }
    return best;
}
function rgbTo256(rgb) {
    const red = (rgb >> 16) & 0xff;
    const green = (rgb >> 8) & 0xff;
    const blue = rgb & 0xff;
    const r = nearestLevel(red);
    const g = nearestLevel(green);
    const b = nearestLevel(blue);
    const cubeIndex = 16 + 36 * r + 6 * g + b;
    const cubeDistance = (cube[r] - red) ** 2 + (cube[g] - green) ** 2 + (cube[b] - blue) ** 2;
    const gray = Math.max(0, Math.min(23, Math.round(((red + green + blue) / 3 - 8) / 10)));
    const level = 8 + gray * 10;
    const grayDistance = (level - red) ** 2 + (level - green) ** 2 + (level - blue) ** 2;
    return grayDistance < cubeDistance ? 232 + gray : cubeIndex;
}
const basic = [
    0x000000, 0x800000, 0x008000, 0x808000, 0x000080, 0x800080, 0x008080, 0xc0c0c0, 0x808080,
    0xff0000, 0x00ff00, 0xffff00, 0x0000ff, 0xff00ff, 0x00ffff, 0xffffff,
];
function rgbOfIndex(index) {
    if (index < 16) {
        return basic[index];
    }
    if (index >= 232) {
        const level = 8 + (index - 232) * 10;
        return (level << 16) | (level << 8) | level;
    }
    const value = index - 16;
    return (cube[(value / 36) | 0] << 16) | (cube[((value / 6) | 0) % 6] << 8) | cube[value % 6];
}
function rgbTo16(rgb) {
    let best = 0;
    let bestDistance = Infinity;
    for (let index = 0; index < 16; index++) {
        const color = basic[index] | 0;
        const distance = (((color >> 16) & 0xff) - ((rgb >> 16) & 0xff)) ** 2 +
            (((color >> 8) & 0xff) - ((rgb >> 8) & 0xff)) ** 2 +
            ((color & 0xff) - (rgb & 0xff)) ** 2;
        if (distance < bestDistance) {
            best = index;
            bestDistance = distance;
        }
    }
    return best;
}
/** How many cells of row `y` have something on them, from the left. */
function lengthOf(cells, y) {
    const start = y * cells.columns;
    for (let x = cells.columns - 1; x >= 0; x--) {
        const at = start + x;
        if (cells.chars[at] !== 0x20 || cells.styles[at] !== 0) {
            return x + Math.max(1, cells.widths[at] | 0);
        }
    }
    return 0;
}
/**
 * Turns frames of cells into what the terminal needs to show them: after the first, only the
 * cells that changed, inside synchronized output so a frame never shows half drawn. The bytes it
 * returns are valid until the next call.
 * @experimental
 */
function createRenderer(styles, options = {}) {
    const colors = options.colors ?? "truecolor";
    const inline = options.inline ?? false;
    const plain = options.plain ?? false;
    const out = createOutput();
    let previous = null;
    let style = -1;
    // The link the text written now is in, or "".
    let link = "";
    // Inline, the cursor starts at the frame's first row; where in it isn't known.
    let cursorX = -1;
    let cursorY = inline ? 0 : -1;
    function color(value, background) {
        if (value === DEFAULT_COLOR || colors === "none") {
            return;
        }
        const isRgb = (value & RGB) !== 0;
        const rgb = value & 0xffffff;
        if (colors === "truecolor" && isRgb) {
            rgbOut(background ? ";48;2;" : ";38;2;", rgb);
            return;
        }
        if (colors === "16") {
            const index = isRgb ? rgbTo16(rgb) : value < 16 ? value : rgbTo16(rgbOfIndex(value));
            writeAscii(out, ";");
            writeNumber(out, (background ? 40 : 30) + (index < 8 ? index : 60 + index - 8));
            return;
        }
        writeAscii(out, background ? ";48;5;" : ";38;5;");
        writeNumber(out, isRgb ? rgbTo256(rgb) : value);
    }
    /** Writes the truecolor parameters of a color, `0xrrggbb`, after `prefix`. */
    function rgbOut(prefix, rgb) {
        writeAscii(out, prefix);
        writeNumber(out, (rgb >> 16) & 0xff);
        writeAscii(out, ";");
        writeNumber(out, (rgb >> 8) & 0xff);
        writeAscii(out, ";");
        writeNumber(out, rgb & 0xff);
    }
    /** A style with its colors in its id: after another, only the color that changed is written. */
    function setPacked(id) {
        const fg = packedColor(id, false);
        const bg = packedColor(id, true);
        if (style >= PACKED && colors === "truecolor") {
            const fgChanged = fg !== packedColor(style, false);
            const bgChanged = bg !== packedColor(style, true);
            style = id;
            if (fgChanged) {
                rgbOut("\x1b[38;2;", fg);
                if (bgChanged) {
                    rgbOut(";48;2;", bg);
                }
            }
            else {
                rgbOut("\x1b[48;2;", bg);
            }
            writeAscii(out, "m");
            return;
        }
        style = id;
        writeAscii(out, "\x1b[0");
        color(RGB | fg, false);
        color(RGB | bg, true);
        writeAscii(out, "m");
        if (link) {
            writeAscii(out, "\x1b]8;;\x1b\\");
            link = "";
        }
    }
    function setStyle(id) {
        if (id === style) {
            return;
        }
        if (id >= PACKED) {
            setPacked(id);
            return;
        }
        style = id;
        const attrs = styles.attributes[id] ?? 0;
        writeAscii(out, "\x1b[0");
        if (attrs & BOLD) {
            writeAscii(out, ";1");
        }
        if (attrs & DIM) {
            writeAscii(out, ";2");
        }
        if (attrs & ITALIC) {
            writeAscii(out, ";3");
        }
        if (attrs & UNDERLINE) {
            writeAscii(out, ";4");
        }
        if (attrs & INVERSE) {
            writeAscii(out, ";7");
        }
        if (attrs & STRIKETHROUGH) {
            writeAscii(out, ";9");
        }
        color(styles.foregrounds[id] ?? DEFAULT_COLOR, false);
        color(styles.backgrounds[id] ?? DEFAULT_COLOR, true);
        writeAscii(out, "m");
        const next = styles.links[id] ?? "";
        if (next !== link) {
            writeAscii(out, "\x1b]8;;");
            writeText(out, next);
            writeAscii(out, "\x1b\\");
            link = next;
        }
    }
    /** Ends the link the text is in, so nothing written after it is in it. */
    function endLink() {
        if (link) {
            writeAscii(out, "\x1b]8;;\x1b\\");
            link = "";
            // The style written next writes its link again.
            style = -1;
        }
    }
    function moveTo(x, y) {
        if (x === cursorX && y === cursorY) {
            return;
        }
        if (inline) {
            // Rows up or down from where the cursor is, then the column.
            if (y < cursorY) {
                writeAscii(out, "\x1b[");
                writeNumber(out, cursorY - y);
                writeAscii(out, "A");
            }
            else if (y > cursorY) {
                writeAscii(out, "\x1b[");
                writeNumber(out, y - cursorY);
                writeAscii(out, "B");
            }
            writeAscii(out, "\x1b[");
            writeNumber(out, x + 1);
            writeAscii(out, "G");
            cursorX = x;
            cursorY = y;
            return;
        }
        writeAscii(out, "\x1b[");
        writeNumber(out, y + 1);
        writeAscii(out, ";");
        writeNumber(out, x + 1);
        writeAscii(out, "H");
        cursorX = x;
        cursorY = y;
    }
    function same(next, at) {
        if (previous === null) {
            return false;
        }
        const char = next.chars[at];
        const before = previous.chars[at];
        if (next.styles[at] !== previous.styles[at] || next.widths[at] !== previous.widths[at]) {
            return false;
        }
        if (char >= CLUSTER && before >= CLUSTER) {
            return next.clusters[char - CLUSTER] === previous.clusters[before - CLUSTER];
        }
        return char === before;
    }
    /** Whether a row is as it was, compared whole: most rows of most frames are. */
    function unchanged(next, start, end) {
        if (previous === null) {
            return false;
        }
        const chars = next.chars;
        const before = previous.chars;
        // One array at a time: each loop is a straight compare the compiler can widen.
        for (let at = start; at < end; at++) {
            if (chars[at] !== before[at]) {
                return false;
            }
        }
        const cellStyles = next.styles;
        const stylesBefore = previous.styles;
        for (let at = start; at < end; at++) {
            if (cellStyles[at] !== stylesBefore[at]) {
                return false;
            }
        }
        const widths = next.widths;
        const widthsBefore = previous.widths;
        for (let at = start; at < end; at++) {
            if (widths[at] !== widthsBefore[at]) {
                return false;
            }
        }
        for (let at = start; at < end; at++) {
            if (chars[at] >= CLUSTER &&
                next.clusters[chars[at] - CLUSTER] !== previous.clusters[before[at] - CLUSTER]) {
                return false;
            }
        }
        return true;
    }
    function row(next, y) {
        const columns = next.columns;
        const start = y * columns;
        if (unchanged(next, start, start + columns)) {
            return;
        }
        // The loops below draw and compare cells in place: a call for each cell costs more than the
        // work it does.
        const chars = next.chars;
        const cellStyles = next.styles;
        const widths = next.widths;
        const before = previous;
        let x = 0;
        while (x < columns) {
            if (before !== null && same(next, start + x)) {
                x++;
                continue;
            }
            // A changed second half of a wide character is drawn by its first.
            if (widths[start + x] === 0 && x > 0) {
                x--;
            }
            while (x < columns) {
                const at = start + x;
                const width = widths[at] | 0;
                // On a cleared screen, a blank cell is already there: leaving it out also keeps each
                // line as long as what's on it, for a terminal that wraps lines again on a resize.
                const blank = before === null && chars[at] === 0x20 && cellStyles[at] === 0;
                if (width !== 0 && !blank) {
                    if (x !== cursorX || y !== cursorY) {
                        moveTo(x, y);
                    }
                    const id = cellStyles[at] >>> 0;
                    if (id !== style) {
                        setStyle(id);
                    }
                    const char = chars[at];
                    if (char >= CLUSTER) {
                        writeText(out, next.clusters[char - CLUSTER] ?? " ");
                    }
                    else if (char < 0x800) {
                        // One or two bytes, the most of any screen, written here.
                        if (out.length + 2 > out.bytes.length) {
                            room(out, 2);
                        }
                        if (char < 0x80) {
                            out.bytes[out.length++] = char;
                        }
                        else {
                            out.bytes[out.length++] = 0xc0 | (char >> 6);
                            out.bytes[out.length++] = 0x80 | (char & 0x3f);
                        }
                    }
                    else {
                        writeCodePoint(out, char);
                    }
                    cursorX += width;
                }
                x += width > 0 ? width : 1;
                if (before === null) {
                    continue;
                }
                // How many cells ahead are as they were, up to GAP.
                const beforeChars = before.chars;
                const beforeStyles = before.styles;
                const beforeWidths = before.widths;
                let ahead = 0;
                while (ahead < GAP && x + ahead < columns) {
                    const later = start + x + ahead;
                    const now = chars[later];
                    const old = beforeChars[later];
                    if (cellStyles[later] !== beforeStyles[later] || widths[later] !== beforeWidths[later]) {
                        break;
                    }
                    if (now >= CLUSTER && old >= CLUSTER
                        ? next.clusters[now - CLUSTER] !== before.clusters[old - CLUSTER]
                        : now !== old) {
                        break;
                    }
                    ahead++;
                }
                if (ahead === GAP || x + ahead >= columns) {
                    x += ahead;
                    break;
                }
            }
        }
    }
    /**
     * A frame as text: its rows, each without the spaces after it, down to the last that has
     * something on it, and a newline after each.
     */
    function plainFrame(next) {
        out.length = 0;
        let last = -1;
        for (let y = 0; y < next.rows; y++) {
            if (rowText(next, y).trimEnd().length > 0) {
                last = y;
            }
        }
        for (let y = 0; y <= last; y++) {
            writeText(out, rowText(next, y).trimEnd());
            writeAscii(out, "\n");
        }
        return out.bytes.subarray(0, out.length);
    }
    /**
     * The bytes that turn the terminal's screen into `next`, with the cursor at `cursor` (shown)
     * or hidden.
     */
    function render(next, cursor = null) {
        if (plain) {
            return plainFrame(next);
        }
        out.length = 0;
        writeAscii(out, "\x1b[?2026h\x1b[?25l");
        if (previous === null || previous.columns !== next.columns || previous.rows !== next.rows) {
            previous = null;
            style = -1;
            if (inline) {
                begin(next.rows);
            }
            else {
                cursorX = -1;
                writeAscii(out, "\x1b[0m\x1b[2J");
            }
        }
        for (let y = 0; y < next.rows; y++) {
            row(next, y);
        }
        endLink();
        if (cursor) {
            moveTo(cursor.x | 0, cursor.y | 0);
            writeAscii(out, "\x1b[?25h");
        }
        writeAscii(out, "\x1b[?2026l");
        if (previous === null) {
            previous = createCells(next.columns, next.rows);
        }
        previous.chars.set(next.chars);
        previous.styles.set(next.styles);
        previous.widths.set(next.widths);
        previous.clusters = next.clusters.slice();
        return out.bytes.subarray(0, out.length);
    }
    /**
     * Inline, clears the frame's rows from its first down, and makes room for `rows` of them: the
     * terminal scrolls what's above when the frame starts too near the bottom.
     */
    function begin(rows) {
        moveTo(0, 0);
        writeAscii(out, "\x1b[0m\x1b[J");
        if (rows > 1) {
            for (let line = 1; line < rows; line++) {
                writeAscii(out, "\n");
            }
            writeAscii(out, "\x1b[");
            writeNumber(out, rows - 1);
            writeAscii(out, "A");
        }
        cursorX = 0;
        cursorY = 0;
    }
    /**
     * Inline, the bytes that leave the last frame on screen and put the cursor on the line under
     * it, as a command's output would: the blank rows at its bottom are cleared, so a frame drawn
     * shorter at its end, like a prompt's answer, takes only its own lines.
     */
    function leave() {
        if (plain) {
            return new Uint8Array(0);
        }
        out.length = 0;
        endLink();
        let rows = 0;
        if (previous !== null) {
            for (let y = previous.rows - 1; y >= 0 && rows === 0; y--) {
                const at = y * previous.columns;
                for (let x = 0; x < previous.columns; x++) {
                    if (previous.chars[at + x] !== 0x20 || previous.styles[at + x] !== 0) {
                        rows = y + 1;
                        break;
                    }
                }
            }
        }
        if (rows > 0) {
            moveTo(0, rows - 1);
            writeAscii(out, "\x1b[0m\r\n");
        }
        else {
            moveTo(0, 0);
        }
        writeAscii(out, "\x1b[0m\x1b[J\x1b[?25h");
        previous = null;
        style = -1;
        cursorX = -1;
        cursorY = 0;
        return out.bytes.subarray(0, out.length);
    }
    /** Draws everything next time: after the terminal was cleared, or the colors changed. */
    function invalidate() {
        previous = null;
    }
    /**
     * After the terminal changed size: draws everything next time. Inline, it also works out
     * where the frame starts now, as a terminal that wraps its lines again at the new width has
     * moved them: each row longer than the new width takes more rows.
     */
    function resize(columns) {
        if (inline && previous !== null && columns > 0 && columns !== previous.columns) {
            let above = 0;
            for (let y = 0; y < cursorY && y < previous.rows; y++) {
                above += Math.max(1, Math.ceil(lengthOf(previous, y) / columns));
            }
            if (cursorY < previous.rows) {
                above += Math.floor(Math.min(Math.max(0, cursorX), lengthOf(previous, cursorY)) / columns);
            }
            cursorY = above;
            cursorX = -1;
        }
        previous = null;
    }
    return { invalidate, leave, render, resize };
}
/**
 * The color depth the environment asks for: `NO_COLOR`, `COLORTERM` and `TERM`.
 * @experimental
 */
function colorDepthOf(env) {
    if (env.NO_COLOR) {
        return "none";
    }
    const colorterm = env.COLORTERM ?? "";
    if (colorterm === "truecolor" || colorterm === "24bit") {
        return "truecolor";
    }
    if ((env.TERM ?? "").includes("256color")) {
        return "256";
    }
    return "16";
}
export { colorDepthOf, createRenderer };
