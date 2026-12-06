import { type ChangeDetails, type RootProps } from "../primitive/primitive.js";
import type { Key } from "../terminal/keys.js";
/** @experimental */
interface TableColumn {
    label: string;
    /** Cells wide; the columns without one share what's left. */
    width?: number;
    /** Where its text goes in its cells. */
    align?: "left" | "right";
}
/** @experimental */
interface TableRow {
    value: string;
    /** The row's text, a cell for each column. */
    cells: readonly string[];
}
/** @experimental */
interface TableProps extends RootProps {
    columns?: readonly TableColumn[];
    rows?: readonly TableRow[];
    /** The chosen row's value, controlled. */
    value?: string;
    defaultValue?: string;
    /** Reasons: `item-press` or `imperative`. */
    onValueChange?: (value: string, details: ChangeDetails) => void;
    /** The row the keys are on, controlled. */
    highlighted?: string;
    defaultHighlighted?: string;
    /** Reasons: `list-navigation` or `imperative`. */
    onHighlight?: (value: string, details: ChangeDetails) => void;
    /** Whether moving past either end goes around. True unless set. */
    loop?: boolean;
}
/**
 * Rows of data under a header, one row to pick. The keys move as a `Listbox`'s do, typeahead
 * matches the first column, and Enter or Space picks the highlighted row.
 * @experimental
 */
declare const Table: {
    Root: import("../primitive/primitive.js").RootFunction<{
        value: import("../primitive/primitive.js").Controllable<string>;
        highlighted: import("../primitive/primitive.js").Controllable<string>;
        /** The first row in view. */
        offset: number;
    }, {
        rows: () => readonly TableRow[];
        columns: () => readonly TableColumn[];
        current: () => string;
        /** The highlighted row's index in `rows`, or -1. */
        index: () => number;
        /** Moves the highlight to a row. */
        highlight: (value: string) => boolean;
        /** Picks a row. */
        select: (value: string, key: Key | null) => boolean;
        /** What a key does in the table, as `Content` does with it. True when it did something. */
        navigate: (key: Key) => boolean;
    }, TableProps>;
    Content: import("../primitive/primitive.js").PartFunction<{
        value: import("../primitive/primitive.js").Controllable<string>;
        highlighted: import("../primitive/primitive.js").Controllable<string>;
        /** The first row in view. */
        offset: number;
    }, {
        rows: () => readonly TableRow[];
        columns: () => readonly TableColumn[];
        current: () => string;
        /** The highlighted row's index in `rows`, or -1. */
        index: () => number;
        /** Moves the highlight to a row. */
        highlight: (value: string) => boolean;
        /** Picks a row. */
        select: (value: string, key: Key | null) => boolean;
        /** What a key does in the table, as `Content` does with it. True when it did something. */
        navigate: (key: Key) => boolean;
    }, TableProps>;
};
export { Table, type TableColumn, type TableProps, type TableRow };
