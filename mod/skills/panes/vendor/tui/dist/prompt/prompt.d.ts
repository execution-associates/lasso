import { type AppOptions } from "../app/app.js";
import type { Theme } from "../app/theme.js";
import { type ListboxItem } from "../components/listbox.js";
import { type TerminalInput, type TerminalOutput } from "../terminal/terminal.js";
/** What every prompt takes. @experimental */
interface PromptOptions {
    /** The styles it draws with; `defaultTheme` when it isn't given. */
    theme?: Theme;
    /** Where it draws: stdout by default, or a stream such as stderr to keep stdout for data. */
    output?: TerminalOutput;
    /**
     * Where its keys come from: stdin by default, or a stream with the same shape. A stream that
     * isn't a terminal is read a line at a time, as standard input is.
     */
    input?: TerminalInput;
}
/** @experimental */
interface TextOptions extends PromptOptions {
    message: string;
    placeholder?: string;
    /** The answer when Enter is pressed on nothing. */
    defaultValue?: string;
    /** A problem with the answer, shown under it until it changes, or null when it's fine. */
    validate?: (value: string) => string | null;
}
/** @internal The app a text prompt runs, for tests. */
declare function textPrompt(options: TextOptions, done: (value: string | null) => void): AppOptions;
/**
 * Asks for a line of text below the cursor. Resolves with the answer, or null when it's canceled
 * with Ctrl+C or Escape.
 * @experimental
 */
declare function textInput(options: TextOptions): Promise<string | null>;
/** @experimental */
interface SelectOptions extends PromptOptions {
    message: string;
    items: readonly ListboxItem[];
    /** The item highlighted first. */
    defaultValue?: string;
    /** How many items show at once; the list scrolls past them. 7 by default. */
    visible?: number;
}
/** @internal The app a select prompt runs, for tests. */
declare function selectPrompt(options: SelectOptions, done: (value: string | null) => void): AppOptions;
/**
 * Asks for one of a list of items below the cursor: the arrow keys and typeahead move, Enter
 * picks. Resolves with the item's value, or null when it's canceled.
 * @experimental
 */
declare function select(options: SelectOptions): Promise<string | null>;
/** @experimental */
interface MultiselectOptions extends PromptOptions {
    message: string;
    items: readonly ListboxItem[];
    /** The items checked first. */
    defaultValues?: readonly string[];
    /** How many items show at once; the list scrolls past them. 7 by default. */
    visible?: number;
    /** Whether Enter waits for at least one item. */
    required?: boolean;
}
/** @internal The app a multiselect prompt runs, for tests. */
declare function multiselectPrompt(options: MultiselectOptions, done: (values: readonly string[] | null) => void): AppOptions;
/**
 * Asks for any number of a list of items below the cursor: Space checks one, Enter submits.
 * Resolves with the checked items' values, or null when it's canceled.
 * @experimental
 */
declare function multiselect(options: MultiselectOptions): Promise<readonly string[] | null>;
/** @experimental */
interface ConfirmOptions extends PromptOptions {
    message: string;
    /** The answer when Enter is pressed. True by default. */
    defaultValue?: boolean;
}
/** @internal The app a confirm prompt runs, for tests. */
declare function confirmPrompt(options: ConfirmOptions, done: (value: boolean | null) => void): AppOptions;
/**
 * Asks a yes or no question below the cursor: y, n, or Enter for the default. Resolves with the
 * answer, or null when it's canceled.
 * @experimental
 */
declare function confirm(options: ConfirmOptions): Promise<boolean | null>;
/** @experimental */
interface SpinnerOptions extends PromptOptions {
    message: string;
}
/**
 * A spinner and a message below the cursor while work goes on.
 * @experimental
 */
declare function spinner(options: SpinnerOptions): {
    /** Changes the message. */
    update: (next: string) => void;
    stop: (ending?: string) => void;
    fail: (ending: string) => void;
};
/** @experimental */
interface ProgressOptions extends PromptOptions {
    message: string;
    /** What `update` counts up to. */
    max: number;
}
/**
 * A progress bar and a message below the cursor while work goes on.
 * @experimental
 */
declare function progress(options: ProgressOptions): {
    /** How much is done, out of `max`, and optionally a new message. */
    update: (value: number, message?: string) => void;
    stop: (ending?: string) => void;
    fail: (ending: string) => void;
};
export { confirm, type ConfirmOptions, confirmPrompt, multiselect, type MultiselectOptions, multiselectPrompt, progress, type ProgressOptions, type PromptOptions, select, type SelectOptions, selectPrompt, spinner, type SpinnerOptions, textInput as text, type TextOptions, textPrompt, };
