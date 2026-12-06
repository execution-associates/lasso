import { isPictographic, isRegionalIndicator, pointWidth } from "./width.js";
const ZWJ = 0x200d;
const VS15 = 0xfe0e;
const VS16 = 0xfe0f;
const KEYCAP = 0x20e3;
function isControl(codePoint) {
    return codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f);
}
function isSkinTone(codePoint) {
    return codePoint >= 0x1f3fb && codePoint <= 0x1f3ff;
}
function isKeycapBase(codePoint) {
    return (codePoint >= 0x30 && codePoint <= 0x39) || codePoint === 0x23 || codePoint === 0x2a;
}
function sizeOf(codePoint) {
    return codePoint > 0xffff ? 2 : 1;
}
/**
 * The grapheme cluster that starts at `index`: where it ends, and how many columns it takes,
 * packed as `end * 4 + width`. Read them with `clusterEnd` and `clusterWidth`. Every cluster
 * consumes at least one code unit, so a loop over them always finishes.
 * @experimental
 */
function clusterAt(text, index, ambiguousWidth = 1) {
    return scan(text, index, ambiguousWidth);
}
function scan(text, index, ambiguousWidth) {
    const first = text.charCodeAt(index);
    // Printable ASCII is one column, and only a combining mark or a selector (all at U+0300 and
    // above) could join it: most text never reaches the full rules.
    if (first >= 0x20 && first < 0x7f) {
        const next = index + 1 < text.length ? text.charCodeAt(index + 1) : 0;
        if (next < 0x300) {
            return (index + 1) * 4 + 1;
        }
    }
    // Any other character outside the surrogates ends where it starts when the next one takes
    // columns of its own: CJK runs and box drawing never reach the full rules either.
    if (first >= 0xa0 && (first < 0xd800 || first > 0xdfff)) {
        const following = index + 1 < text.length ? text.charCodeAt(index + 1) : 0x20;
        if ((following < 0xd800 || following > 0xdfff) && pointWidth(following, 1) !== 0) {
            return (index + 1) * 4 + pointWidth(first, ambiguousWidth);
        }
    }
    return scanCluster(text, index, ambiguousWidth);
}
/** The full rules: emoji sequences, flags, keycaps, joiners and combining marks. */
function scanCluster(text, index, ambiguousWidth) {
    const base = text.codePointAt(index) ?? 0;
    let end = index + sizeOf(base);
    if (isControl(base)) {
        return end * 4 + 1;
    }
    let width = pointWidth(base, ambiguousWidth);
    const emoji = isPictographic(base);
    if (isRegionalIndicator(base)) {
        const next = text.codePointAt(end) ?? 0;
        if (isRegionalIndicator(next)) {
            return (end + 2) * 4 + 2;
        }
        return end * 4 + width;
    }
    while (end < text.length) {
        const next = text.codePointAt(end) ?? 0;
        if (next === VS16) {
            if (emoji) {
                width = 2;
            }
        }
        else if (next === VS15) {
            if (emoji) {
                width = 1;
            }
        }
        else if (next === KEYCAP) {
            if (isKeycapBase(base)) {
                width = 2;
            }
        }
        else if (next === ZWJ) {
            const joined = text.codePointAt(end + 1) ?? 0;
            if (emoji && isPictographic(joined)) {
                end += 1 + sizeOf(joined);
                continue;
            }
        }
        else if (isSkinTone(next)) {
            if (!emoji) {
                break;
            }
            width = 2;
        }
        else if (pointWidth(next, 1) !== 0 || isControl(next)) {
            break;
        }
        end += sizeOf(next);
    }
    return end * 4 + width;
}
/** @experimental */
function clusterEnd(packed) {
    return packed >> 2;
}
/** @experimental */
function clusterWidth(packed) {
    return packed & 3;
}
/**
 * Columns `text` takes in a terminal, one line of it. Control characters count as one column,
 * as they're drawn.
 * @experimental
 */
function widthOf(text, ambiguousWidth = 1) {
    let width = 0;
    let index = 0;
    while (index < text.length) {
        const packed = scan(text, index, ambiguousWidth);
        width += clusterWidth(packed);
        index = clusterEnd(packed);
    }
    return width;
}
/**
 * `text` in lines of at most `columns`, broken at spaces where it can and inside a word only when
 * the word is longer than a line. Its own line breaks start new lines, and a tab is a space. A
 * character wider than `columns` goes on a line by itself. Empty text has no lines; text made only
 * of line breaks keeps its empty lines.
 * @experimental
 */
function wrap(text, columns, ambiguousWidth = 1) {
    if (text === "") {
        return [];
    }
    const room = Math.max(1, columns);
    const lines = [];
    for (const paragraph of text.split("\n")) {
        let line = "";
        let used = 0;
        let breakAt = 0;
        let breakUsed = 0;
        let index = 0;
        while (index < paragraph.length) {
            const packed = scan(paragraph, index, ambiguousWidth);
            const end = clusterEnd(packed);
            const cluster = paragraph.slice(index, end);
            index = end;
            if (cluster === " " || cluster === "\t") {
                if (used + 1 > room) {
                    lines.push(line);
                    line = "";
                    used = 0;
                    breakAt = 0;
                    continue;
                }
                line += " ";
                used += 1;
                breakAt = line.length;
                breakUsed = used;
                continue;
            }
            const width = clusterWidth(packed);
            if (used + width > room && breakAt > 0) {
                lines.push(line.slice(0, breakAt).trimEnd());
                line = line.slice(breakAt);
                used -= breakUsed;
                breakAt = 0;
            }
            if (used + width > room && used > 0) {
                lines.push(line);
                line = "";
                used = 0;
            }
            line += cluster;
            used += width;
        }
        lines.push(line.trimEnd());
    }
    return lines;
}
/**
 * `text` cut to at most `columns`, ending in `ellipsis` when anything was cut.
 * @experimental
 */
function truncate(text, columns, ellipsis = "…", ambiguousWidth = 1) {
    if (widthOf(text, ambiguousWidth) <= columns) {
        return text;
    }
    const room = columns - widthOf(ellipsis, ambiguousWidth);
    if (room < 0) {
        return "";
    }
    let used = 0;
    let index = 0;
    while (index < text.length) {
        const packed = scan(text, index, ambiguousWidth);
        if (used + clusterWidth(packed) > room) {
            break;
        }
        used += clusterWidth(packed);
        index = clusterEnd(packed);
    }
    return text.slice(0, index) + ellipsis;
}
export { clusterAt, clusterEnd, clusterWidth, isControl, scan, truncate, widthOf, wrap };
