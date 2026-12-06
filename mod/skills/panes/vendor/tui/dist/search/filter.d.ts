import type { Frame } from "../app/frame.js";
import { type Rect } from "../cells/cells.js";
import type { StyleInput } from "../cells/style.js";
/**
 * Where `query` is first found in `value` at or after `from`, or -1. A query without a capital
 * letter ignores the case of ASCII letters; one with a capital matches it exactly.
 * @experimental
 */
declare function findMatch(value: string, query: string, from?: number): number;
/**
 * The lines of a list that match a query, found a few milliseconds a frame so typing never
 * waits on a long list: call `update` every frame with the list and the query, and draw the
 * matches found so far. The list is read as one that only grows, like a log's: lines added since
 * the last update are all that's tested, and a query that adds to the last one tests only the
 * lines that matched it. An empty query matches every line.
 * @experimental
 */
declare function createFilter(): {
    /** How many lines match, so far. */
    count: number;
    /** How many of the list's lines have been tested. */
    scanned: number;
    /** Whether every line has been tested. */
    done: boolean;
    /** The index in the list of the `index`th match. */
    at(index: number): number;
    /**
     * Tests lines for up to `budget` milliseconds, `query` against `lines`. Returns whether the
     * matches changed.
     */
    update(lines: readonly string[], next: string, budget?: number): boolean;
};
/** @experimental */
type Filter = ReturnType<typeof createFilter>;
/**
 * Draws one line of text as `text` does, with each match of `query` in `match`: the theme's
 * `match` by default. Matches follow `findMatch`.
 * @experimental
 */
declare function drawMatches(frame: Frame, x: number, y: number, value: string, query: string, style?: number | StyleInput, clip?: Rect, match?: number | StyleInput): number;
export { createFilter, drawMatches, type Filter, findMatch };
