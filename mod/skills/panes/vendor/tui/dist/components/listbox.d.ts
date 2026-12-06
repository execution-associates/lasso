import { type ChangeDetails, type RootProps } from "../primitive/primitive.js";
import type { Key } from "../terminal/keys.js";
/** @experimental */
interface ListboxItem {
    value: string;
    /** What's drawn, and what typeahead matches; the value when empty. */
    label: string;
}
/** @experimental */
interface ListboxProps extends RootProps {
    /** The items, drawn by `Content` when it's given no body. */
    items?: readonly ListboxItem[];
    /** The chosen item's value, controlled. */
    value?: string;
    defaultValue?: string;
    /** Reasons: `item-press` or `imperative`. */
    onValueChange?: (value: string, details: ChangeDetails) => void;
    /** The item the keys are on, controlled. */
    highlighted?: string;
    defaultHighlighted?: string;
    /** Reasons: `list-navigation`, `item-press` or `imperative`. */
    onHighlight?: (value: string, details: ChangeDetails) => void;
    /** Whether moving past either end goes around. True unless set. */
    loop?: boolean;
    /**
     * Whether the selection follows the highlight. `"automatic"` picks as the keys move;
     * `"manual"` waits for Enter or Space. `"manual"` unless set.
     */
    activation?: "automatic" | "manual";
}
/**
 * A list to pick one item from, always visible. Up and Down, Home and End, the page keys and
 * typeahead move the highlight; Enter or Space picks it. `Content` draws `items` and scrolls to
 * the highlight; give it a body to draw `Item`s of your own.
 * @experimental
 */
declare const Listbox: {
    Root: import("../primitive/primitive.js").RootFunction<{
        value: import("../primitive/primitive.js").Controllable<string>;
        highlighted: import("../primitive/primitive.js").Controllable<string>;
        /** The first row in view. */
        offset: number;
    }, {
        items: () => readonly ListboxItem[];
        /** The values of its items: the `items` prop's, or the ones drawn last. */
        values: () => readonly string[];
        current: () => string;
        /** Moves the highlight to an item. */
        highlight: (value: string) => boolean;
        /** Picks an item. */
        select: (value: string, key: Key | null) => boolean;
        /** What a key does in the list, as `Content` does with it. True when it did something. */
        navigate: (key: Key) => boolean;
    }, ListboxProps>;
    Content: import("../primitive/primitive.js").PartFunction<{
        value: import("../primitive/primitive.js").Controllable<string>;
        highlighted: import("../primitive/primitive.js").Controllable<string>;
        /** The first row in view. */
        offset: number;
    }, {
        items: () => readonly ListboxItem[];
        /** The values of its items: the `items` prop's, or the ones drawn last. */
        values: () => readonly string[];
        current: () => string;
        /** Moves the highlight to an item. */
        highlight: (value: string) => boolean;
        /** Picks an item. */
        select: (value: string, key: Key | null) => boolean;
        /** What a key does in the list, as `Content` does with it. True when it did something. */
        navigate: (key: Key) => boolean;
    }, ListboxProps>;
    Item: import("../primitive/primitive.js").PartFunction<{
        value: import("../primitive/primitive.js").Controllable<string>;
        highlighted: import("../primitive/primitive.js").Controllable<string>;
        /** The first row in view. */
        offset: number;
    }, {
        items: () => readonly ListboxItem[];
        /** The values of its items: the `items` prop's, or the ones drawn last. */
        values: () => readonly string[];
        current: () => string;
        /** Moves the highlight to an item. */
        highlight: (value: string) => boolean;
        /** Picks an item. */
        select: (value: string, key: Key | null) => boolean;
        /** What a key does in the list, as `Content` does with it. True when it did something. */
        navigate: (key: Key) => boolean;
    }, ListboxProps>;
};
export { Listbox, type ListboxItem, type ListboxProps };
