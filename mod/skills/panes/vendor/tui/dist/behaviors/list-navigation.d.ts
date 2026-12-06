import type { Key } from "../terminal/keys.js";
/** @experimental */
interface ListNavigationOptions {
    /** Whether moving past the last item goes to the first, and back. */
    loop?: boolean;
    /** How many items a page key moves by. */
    page?: number;
}
/**
 * Where a key moves the highlight in a list: up, down, Home, End and the page keys, plus
 * Ctrl+P and Ctrl+N. Null when the key doesn't move it.
 * @experimental
 */
declare function createListNavigation(options?: ListNavigationOptions): {
    move: (values: readonly string[], current: string, key: Key) => string | null;
    moveIndex: (count: number, at: number, key: Key) => number | null;
};
export { createListNavigation, type ListNavigationOptions };
