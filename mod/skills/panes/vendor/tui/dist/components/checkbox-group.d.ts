import { type ChangeDetails, type RootProps } from "../primitive/primitive.js";
import type { Key } from "../terminal/keys.js";
import type { ListboxItem } from "./listbox.js";
/** @experimental */
interface CheckboxGroupProps extends RootProps {
    items?: readonly ListboxItem[];
    /** The checked items' values, in the items' order, controlled. */
    value?: readonly string[];
    defaultValue?: readonly string[];
    /** Reasons: `item-press` or `imperative`. */
    onValueChange?: (value: readonly string[], details: ChangeDetails) => void;
    /** The item the keys are on, controlled. */
    highlighted?: string;
    defaultHighlighted?: string;
    /** Reasons: `list-navigation` or `imperative`. */
    onHighlight?: (value: string, details: ChangeDetails) => void;
    /** Whether moving past either end goes around. True unless set. */
    loop?: boolean;
    /** Enter, typed on its own; `key` is null when an agent or the program submits. Without it, Enter checks too. */
    onSubmit?: (values: readonly string[], key: Key | null) => void;
}
/**
 * A list to check any number of items in. The keys move as a `Listbox`'s do; Space checks or
 * unchecks the highlighted item, and Enter submits what's checked.
 * @experimental
 */
declare const CheckboxGroup: {
    Root: import("../primitive/primitive.js").RootFunction<{
        value: import("../primitive/primitive.js").Controllable<readonly string[]>;
        highlighted: import("../primitive/primitive.js").Controllable<string>;
        /** The first row in view. */
        offset: number;
    }, {
        items: () => readonly ListboxItem[];
        current: () => string;
        /** Whether an item is checked. */
        checked: (value: string) => boolean;
        /** Checks or unchecks an item. */
        toggle: (value: string, key: Key | null) => boolean;
        /** Moves the highlight to an item. */
        highlight: (value: string) => boolean;
        /** Calls `onSubmit` with what's checked, as Enter does. False when there's no `onSubmit`. */
        submit: () => boolean;
        /** What a key does in the list, as `Content` does with it. True when it did something. */
        navigate: (key: Key) => boolean;
    }, CheckboxGroupProps>;
    Content: import("../primitive/primitive.js").PartFunction<{
        value: import("../primitive/primitive.js").Controllable<readonly string[]>;
        highlighted: import("../primitive/primitive.js").Controllable<string>;
        /** The first row in view. */
        offset: number;
    }, {
        items: () => readonly ListboxItem[];
        current: () => string;
        /** Whether an item is checked. */
        checked: (value: string) => boolean;
        /** Checks or unchecks an item. */
        toggle: (value: string, key: Key | null) => boolean;
        /** Moves the highlight to an item. */
        highlight: (value: string) => boolean;
        /** Calls `onSubmit` with what's checked, as Enter does. False when there's no `onSubmit`. */
        submit: () => boolean;
        /** What a key does in the list, as `Content` does with it. True when it did something. */
        navigate: (key: Key) => boolean;
    }, CheckboxGroupProps>;
};
export { CheckboxGroup, type CheckboxGroupProps };
