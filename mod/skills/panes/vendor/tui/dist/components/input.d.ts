import { type ChangeDetails, type RootProps } from "../primitive/primitive.js";
import type { Key } from "../terminal/keys.js";
/** @experimental */
interface InputProps extends RootProps {
    /** The text, controlled. */
    value?: string;
    defaultValue?: string;
    /** Reasons: `typing`, `paste`, `deletion` or `imperative`. */
    onValueChange?: (value: string, details: ChangeDetails) => void;
    /** Drawn dimmed while the input is empty. */
    placeholder?: string;
    /** Enter, typed on its own. */
    /** Enter, typed on its own; `key` is null when an agent or the program submits. */
    onSubmit?: (value: string, key: Key | null) => void;
}
/**
 * One line of text to type into. It edits the way a shell does, takes a paste whole, and scrolls
 * sideways to keep the cursor in view.
 * @experimental
 */
declare const Input: {
    Root: import("../primitive/primitive.js").RootFunction<{
        value: import("../primitive/primitive.js").Controllable<string>;
        /** Where the cursor is: a UTF-16 index into the value. */
        cursor: number;
        /** The first column in view. */
        offset: number;
    }, {
        /** Replaces the text and puts the cursor at its end. */
        setValue: (value: string) => void;
        /** Empties the text. False when it was already empty or the change was canceled. */
        clear: () => boolean;
        /** Calls `onSubmit` with the text, as Enter does. False when there's no `onSubmit`. */
        submit: () => boolean;
        /** What a key does to the text, as `Field` does with it. True when it did something. */
        edit: (key: Key) => boolean;
    }, InputProps>;
    Field: import("../primitive/primitive.js").PartFunction<{
        value: import("../primitive/primitive.js").Controllable<string>;
        /** Where the cursor is: a UTF-16 index into the value. */
        cursor: number;
        /** The first column in view. */
        offset: number;
    }, {
        /** Replaces the text and puts the cursor at its end. */
        setValue: (value: string) => void;
        /** Empties the text. False when it was already empty or the change was canceled. */
        clear: () => boolean;
        /** Calls `onSubmit` with the text, as Enter does. False when there's no `onSubmit`. */
        submit: () => boolean;
        /** What a key does to the text, as `Field` does with it. True when it did something. */
        edit: (key: Key) => boolean;
    }, InputProps>;
};
export { Input, type InputProps };
