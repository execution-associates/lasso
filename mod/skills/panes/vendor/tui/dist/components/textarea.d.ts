import { type ChangeDetails, type RootProps } from "../primitive/primitive.js";
import { type Key } from "../terminal/keys.js";
/** @experimental */
interface TextareaProps extends RootProps {
    /** The text, controlled. Lines are separated by `\n`. */
    value?: string;
    defaultValue?: string;
    /** Reasons: `typing`, `paste`, `deletion` or `imperative`. */
    onValueChange?: (value: string, details: ChangeDetails) => void;
    /** Drawn dimmed while the textarea is empty. */
    placeholder?: string;
    /**
     * Enter, typed on its own; `key` is null when an agent or the program submits. Without it,
     * Enter starts a new line.
     */
    onSubmit?: (value: string, key: Key | null) => void;
    /**
     * Which keys submit: `"enter"`, with Shift+Enter for a new line, or `"mod+enter"`, with Enter
     * for a new line. `"enter"` unless set.
     */
    submitShortcut?: "enter" | "mod+enter";
}
/**
 * Text of several lines to type into. Each line edits the way a shell does, Shift+Enter,
 * Alt+Enter or Ctrl+J start a new line, a paste keeps its lines, and Up and Down move between the
 * rows as they're wrapped. Up on the first row and Down on the last are left to the app, for
 * history. It scrolls to keep the cursor in view; `api.rows(columns)` says how many rows the text
 * takes, for a textarea that grows with it.
 * @experimental
 */
declare const Textarea: {
    Root: import("../primitive/primitive.js").RootFunction<{
        value: import("../primitive/primitive.js").Controllable<string>;
        /** Where the cursor is: a UTF-16 index into the value. */
        cursor: number;
        /** The first row in view. */
        offset: number;
        /** How wide the text was last drawn, for Up and Down. */
        columns: number;
        /** The column Up and Down keep to, or -1 until one of them is pressed. */
        goal: number;
    }, {
        /** Replaces the text and puts the cursor at its end. */
        setValue: (value: string) => void;
        /** Empties the text. False when it was already empty or the change was canceled. */
        clear: () => boolean;
        /** Calls `onSubmit` with the text, as Enter does. False when there's no `onSubmit`. */
        submit: () => boolean;
        /** What a key does to the text, as `Field` does with it. True when it did something. */
        edit: (key: Key) => boolean;
        /** How many rows the text takes `columns` wide. */
        rows: (columns: number) => number;
    }, TextareaProps>;
    Field: import("../primitive/primitive.js").PartFunction<{
        value: import("../primitive/primitive.js").Controllable<string>;
        /** Where the cursor is: a UTF-16 index into the value. */
        cursor: number;
        /** The first row in view. */
        offset: number;
        /** How wide the text was last drawn, for Up and Down. */
        columns: number;
        /** The column Up and Down keep to, or -1 until one of them is pressed. */
        goal: number;
    }, {
        /** Replaces the text and puts the cursor at its end. */
        setValue: (value: string) => void;
        /** Empties the text. False when it was already empty or the change was canceled. */
        clear: () => boolean;
        /** Calls `onSubmit` with the text, as Enter does. False when there's no `onSubmit`. */
        submit: () => boolean;
        /** What a key does to the text, as `Field` does with it. True when it did something. */
        edit: (key: Key) => boolean;
        /** How many rows the text takes `columns` wide. */
        rows: (columns: number) => number;
    }, TextareaProps>;
};
export { Textarea, type TextareaProps };
