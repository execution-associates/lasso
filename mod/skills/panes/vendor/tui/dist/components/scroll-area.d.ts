import { type ChangeDetails, type RootProps } from "../primitive/primitive.js";
import type { Key } from "../terminal/keys.js";
/** @experimental */
interface ScrollAreaProps extends RootProps {
    /** The lines, drawn by `Viewport` when it's given no body. */
    lines?: readonly string[];
    /** How many rows the content has, when a body draws it; the lines' count by default. */
    total?: number;
    /** The first row in view, controlled. */
    offset?: number;
    defaultOffset?: number;
    /** Reasons: `keyboard` or `imperative`. */
    onOffsetChange?: (offset: number, details: ChangeDetails) => void;
    /**
     * Keeps the end in view as more arrives, while it's scrolled to the end: a log's or a
     * chat's. Scrolling up stops it until the view is back at the end.
     */
    stickToEnd?: boolean;
}
/**
 * Content taller than its view. The arrows scroll by a row, the page keys and Space by a page,
 * Home and End to either end. A bar on the right shows where the view is.
 * @experimental
 */
declare const ScrollArea: {
    Root: import("../primitive/primitive.js").RootFunction<{
        offset: import("../primitive/primitive.js").Controllable<number>;
        /** How many rows were in view when it was last drawn. */
        rows: number;
        /** At the end, with `stickToEnd`: the offset is the end's, however many rows there are. */
        sticking: boolean;
    }, {
        total: () => number;
        offset: () => number;
        /** Scrolls so `offset` is the first row in view. */
        scrollTo: (offset: number) => boolean;
        /** Scrolls to the end: the newest line of a log. */
        scrollToEnd: () => boolean;
        /** Scrolls to the start: the first row. */
        scrollToStart: () => boolean;
        /** Whether the first row is in view. */
        isAtStart: () => boolean;
        /** Whether the last row is in view. */
        isAtEnd: () => boolean;
        /** What a key does to the view, as `Viewport` does with it. True when it scrolled. */
        scroll: (key: Key) => boolean;
    }, ScrollAreaProps>;
    Viewport: import("../primitive/primitive.js").PartFunction<{
        offset: import("../primitive/primitive.js").Controllable<number>;
        /** How many rows were in view when it was last drawn. */
        rows: number;
        /** At the end, with `stickToEnd`: the offset is the end's, however many rows there are. */
        sticking: boolean;
    }, {
        total: () => number;
        offset: () => number;
        /** Scrolls so `offset` is the first row in view. */
        scrollTo: (offset: number) => boolean;
        /** Scrolls to the end: the newest line of a log. */
        scrollToEnd: () => boolean;
        /** Scrolls to the start: the first row. */
        scrollToStart: () => boolean;
        /** Whether the first row is in view. */
        isAtStart: () => boolean;
        /** Whether the last row is in view. */
        isAtEnd: () => boolean;
        /** What a key does to the view, as `Viewport` does with it. True when it scrolled. */
        scroll: (key: Key) => boolean;
    }, ScrollAreaProps>;
};
export { ScrollArea, type ScrollAreaProps };
