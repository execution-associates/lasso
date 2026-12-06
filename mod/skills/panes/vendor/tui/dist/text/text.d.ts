type NoThrow<T> = T;
declare function isControl(codePoint: number): boolean;
/**
 * The grapheme cluster that starts at `index`: where it ends, and how many columns it takes,
 * packed as `end * 4 + width`. Read them with `clusterEnd` and `clusterWidth`. Every cluster
 * consumes at least one code unit, so a loop over them always finishes.
 * @experimental
 */
declare function clusterAt(text: string, index: number, ambiguousWidth?: number): NoThrow<number>;
declare function scan(text: string, index: number, ambiguousWidth: number): NoThrow<number>;
/** @experimental */
declare function clusterEnd(packed: number): NoThrow<number>;
/** @experimental */
declare function clusterWidth(packed: number): NoThrow<number>;
/**
 * Columns `text` takes in a terminal, one line of it. Control characters count as one column,
 * as they're drawn.
 * @experimental
 */
declare function widthOf(text: string, ambiguousWidth?: number): NoThrow<number>;
/**
 * `text` in lines of at most `columns`, broken at spaces where it can and inside a word only when
 * the word is longer than a line. Its own line breaks start new lines, and a tab is a space. A
 * character wider than `columns` goes on a line by itself. Empty text has no lines; text made only
 * of line breaks keeps its empty lines.
 * @experimental
 */
declare function wrap(text: string, columns: number, ambiguousWidth?: number): string[];
/**
 * `text` cut to at most `columns`, ending in `ellipsis` when anything was cut.
 * @experimental
 */
declare function truncate(text: string, columns: number, ellipsis?: string, ambiguousWidth?: number): string;
export { clusterAt, clusterEnd, clusterWidth, isControl, scan, truncate, widthOf, wrap };
