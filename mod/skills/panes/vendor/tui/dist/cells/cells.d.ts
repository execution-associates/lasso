declare const CLUSTER = 2147483648;
/**
 * A screen of cells, row by row: a character, its style and its width in each. A wide
 * character's second cell is a continuation (width 0). Characters of more than one code point,
 * like a family emoji, are kept in `clusters`, and the cell holds their index.
 * @experimental
 */
declare function createCells(columns: number, rows: number): {
    columns: number;
    rows: number;
    chars: Uint32Array<ArrayBuffer>;
    styles: Uint32Array<ArrayBuffer>;
    widths: Uint8Array<ArrayBuffer>;
    clusters: string[];
    ambiguousWidth: number;
};
/** @experimental */
type Cells = ReturnType<typeof createCells>;
/** @experimental */
interface Rect {
    x: number;
    y: number;
    columns: number;
    rows: number;
}
/**
 * Writes one line of `text` at column `x` of row `y`, in `style`, clipped to `right` (exclusive)
 * and the screen. Returns the column after the last cell written. A wide character that would
 * cross the edge is left out and its cell filled with a space.
 * @experimental
 */
declare function write(cells: Cells, x: number, y: number, text: string, style?: number, right?: number): number;
/**
 * Sets one cell to a single-width character, without the work of `write`: what a canvas,
 * meter or sparkline draws with, cell by cell. Outside the screen it does nothing.
 * @experimental
 */
declare function setCell(cells: Cells, x: number, y: number, codePoint: number, style?: number): void;
/**
 * Sets one cell to a character of several code points kept as they are, one cell wide: what an
 * image's placeholders are drawn with. Outside the screen it does nothing.
 * @experimental
 */
declare function setCluster(cells: Cells, x: number, y: number, cluster: string, style?: number): void;
/**
 * Fills a rectangle with spaces in `style`.
 * @experimental
 */
declare function fill(cells: Cells, rect: Rect, style?: number): void;
/**
 * Empties the screen for the next frame.
 * @experimental
 */
declare function clear(cells: Cells): void;
/**
 * The text of row `y`, as a person would read it: for tests and agents.
 * @experimental
 */
/** The text of the cell at `at`, or "" for the right half of a wide character. */
declare function cellText(cells: Cells, at: number): string;
declare function rowText(cells: Cells, y: number): string;
export { type Cells, cellText, clear, CLUSTER, createCells, fill, type Rect, rowText, setCell, setCluster, write, };
