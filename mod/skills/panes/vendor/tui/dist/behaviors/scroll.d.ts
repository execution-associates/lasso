import type { Key } from "../terminal/keys.js";
/**
 * The offset that shows row `index` in a view `rows` tall, moving `offset` as little as it can.
 * @experimental
 */
declare function scrollIntoView(offset: number, index: number, rows: number, total: number): number;
/**
 * Where a key scrolls a view: arrows by a row, the page keys by a page, Home and End to the ends.
 * Null when the key doesn't scroll it.
 * @experimental
 */
declare function scrollByKey(offset: number, key: Key, rows: number, total: number): number | null;
export { scrollByKey, scrollIntoView };
