import { write } from "../cells/cells.js";
import { clusterEnd, clusterWidth, scan } from "../text/text.js";
// Lines tested between looks at the clock.
const BATCH = 1024;
/** Whether a query has a capital letter: then it matches case, and otherwise it ignores it. */
function matchesCase(query) {
    for (let index = 0; index < query.length; index++) {
        const code = query.charCodeAt(index);
        if (code >= 0x41 && code <= 0x5a) {
            return true;
        }
    }
    return false;
}
/**
 * Where `query` is first found in `value` at or after `from`, or -1. A query without a capital
 * letter ignores the case of ASCII letters; one with a capital matches it exactly.
 * @experimental
 */
function findMatch(value, query, from = 0) {
    if (!query) {
        return -1;
    }
    if (matchesCase(query)) {
        return value.indexOf(query, from);
    }
    const length = query.length;
    const first = query.charCodeAt(0);
    const last = value.length - length;
    for (let at = Math.max(0, from); at <= last; at++) {
        let code = value.charCodeAt(at);
        if (code >= 0x41 && code <= 0x5a) {
            code += 0x20;
        }
        if (code !== first) {
            continue;
        }
        let index = 1;
        while (index < length) {
            let next = value.charCodeAt(at + index);
            if (next >= 0x41 && next <= 0x5a) {
                next += 0x20;
            }
            if (next !== query.charCodeAt(index)) {
                break;
            }
            index++;
        }
        if (index === length) {
            return at;
        }
    }
    return -1;
}
/**
 * The lines of a list that match a query, found a few milliseconds a frame so typing never
 * waits on a long list: call `update` every frame with the list and the query, and draw the
 * matches found so far. The list is read as one that only grows, like a log's: lines added since
 * the last update are all that's tested, and a query that adds to the last one tests only the
 * lines that matched it. An empty query matches every line.
 * @experimental
 */
function createFilter() {
    let found = new Int32Array(1024);
    // The last query's matches, tested again for a query that adds to it.
    let candidates = new Int32Array(1024);
    let candidateCount = 0;
    let candidateAt = 0;
    let query = "";
    let all = true;
    const filter = {
        /** How many lines match, so far. */
        count: 0,
        /** How many of the list's lines have been tested. */
        scanned: 0,
        /** Whether every line has been tested. */
        done: true,
        /** The index in the list of the `index`th match. */
        at(index) {
            return all ? index : (found[index] ?? -1);
        },
        /**
         * Tests lines for up to `budget` milliseconds, `query` against `lines`. Returns whether the
         * matches changed.
         */
        update(lines, next, budget = 4) {
            const before = filter.count;
            const retargeted = next !== query;
            if (retargeted) {
                retarget(next);
            }
            if (lines.length < filter.scanned) {
                restart();
            }
            if (all) {
                const changed = retargeted || filter.count !== lines.length;
                filter.count = lines.length;
                filter.scanned = lines.length;
                filter.done = true;
                return changed;
            }
            const deadline = performance.now() + budget;
            let work = 0;
            while (candidateAt < candidateCount) {
                const index = candidates[candidateAt++] ?? 0;
                if (findMatch(lines[index] ?? "", query) >= 0) {
                    push(index);
                }
                if (++work % BATCH === 0 && performance.now() > deadline) {
                    filter.done = false;
                    return true;
                }
            }
            while (filter.scanned < lines.length) {
                const index = filter.scanned++;
                if (findMatch(lines[index] ?? "", query) >= 0) {
                    push(index);
                }
                if (++work % BATCH === 0 && performance.now() > deadline) {
                    filter.done = false;
                    return true;
                }
            }
            filter.done = true;
            return retargeted || filter.count !== before;
        },
    };
    function push(index) {
        if (filter.count === found.length) {
            const grown = new Int32Array(found.length * 2);
            grown.set(found);
            found = grown;
        }
        found[filter.count++] = index;
    }
    function restart() {
        filter.count = 0;
        filter.scanned = 0;
        candidateCount = 0;
        candidateAt = 0;
    }
    function retarget(next) {
        const narrows = !all && query !== "" && next.includes(query) && matchesCase(next) === matchesCase(query);
        query = next;
        all = next === "";
        if (!narrows) {
            restart();
            return;
        }
        // What matched, and what's left of the candidates being tested, are what can match now.
        const left = candidateCount - candidateAt;
        const size = filter.count + left;
        if (candidates.length < size) {
            const room = new Int32Array(Math.max(1024, size * 2));
            room.set(found.subarray(0, filter.count));
            room.set(candidates.subarray(candidateAt, candidateCount), filter.count);
            candidates = room;
        }
        else {
            candidates.copyWithin(filter.count, candidateAt, candidateCount);
            candidates.set(found.subarray(0, filter.count));
        }
        candidateCount = size;
        candidateAt = 0;
        filter.count = 0;
    }
    return filter;
}
/**
 * Draws one line of text as `text` does, with each match of `query` in `match`: the theme's
 * `match` by default. Matches follow `findMatch`.
 * @experimental
 */
function drawMatches(frame, x, y, value, query, style = 0, clip = frame.rect, match = frame.theme.match) {
    if (y < clip.y || y >= clip.y + clip.rows) {
        return x;
    }
    const cells = frame.cells;
    const base = typeof style === "number" ? style : frame.styles.style(style);
    const end = Math.min(cells.columns, clip.x + clip.columns);
    const left = Math.max(x, clip.x);
    const after = write(cells, left, y, value, base, end);
    let start = findMatch(value, query);
    if (start < 0 || y < 0 || y >= cells.rows) {
        return after;
    }
    const id = typeof match === "number" ? match : frame.styles.style(match);
    const rowStart = y * cells.columns;
    // Walks the line as `write` lays it out, column by column, and restyles the matches' cells.
    let column = left;
    let index = 0;
    while (index < value.length && column < end && start >= 0) {
        const unit = value.charCodeAt(index);
        let next = index + 1;
        let width = 1;
        if (unit < 0x20 || unit >= 0x7f || (next < value.length && value.charCodeAt(next) >= 0x80)) {
            const packed = scan(value, index, cells.ambiguousWidth);
            next = clusterEnd(packed);
            width = clusterWidth(packed);
        }
        if (index >= start) {
            for (let cell = column; cell < column + width && cell < end; cell++) {
                if (cell >= 0) {
                    cells.styles[rowStart + cell] = id;
                }
            }
        }
        column += width;
        index = next;
        if (index >= start + query.length) {
            start = findMatch(value, query, index);
        }
    }
    return after;
}
export { createFilter, drawMatches, findMatch };
