import type { StyleInput } from "../cells/style.js";
/**
 * The styles components, prompts and Markdown draw with, by what they mean. Each is a style, so
 * a role can be a color, bold, or both.
 * @experimental
 */
interface Theme {
    /** What asks or acts now: a prompt's mark, a spinner, a progress bar, a top heading. */
    primary: StyleInput;
    /** What's done: an answered prompt, a finished spinner. */
    success: StyleInput;
    /** What failed or is wrong: a canceled prompt, an answer that doesn't check out. */
    destructive: StyleInput;
    /** What's secondary: placeholders, hints, scroll tracks, rules, list markers. */
    muted: StyleInput;
    /** The item the keys are on, in a focused list. */
    highlight: StyleInput;
    /** The item that's chosen. */
    selected: StyleInput;
    /** Inline code and code blocks. */
    code: StyleInput;
    /** Links. */
    link: StyleInput;
    /** Headings. */
    heading: StyleInput;
    /** A dialog's border. */
    border: StyleInput;
    /** Text that matches a search. */
    match: StyleInput;
}
/**
 * The theme an app draws with unless it's given one. Its colors are the terminal's own palette,
 * so they follow the terminal's light or dark theme. Spread it to change a role:
 * `{ ...defaultTheme, primary: { fg: "#ff5f00", bold: true } }`.
 * @experimental
 */
declare const defaultTheme: Theme;
/**
 * One style over another: each of `over`'s settings takes the place of `under`'s.
 * @experimental
 */
declare function mergeStyles(under: StyleInput, over: StyleInput): {
    fg: import("../cells/style.js").Color | undefined;
    bg: import("../cells/style.js").Color | undefined;
    bold: boolean | undefined;
    dim: boolean | undefined;
    italic: boolean | undefined;
    underline: boolean | undefined;
    inverse: boolean | undefined;
    strikethrough: boolean | undefined;
    link: string | undefined;
};
export { defaultTheme, mergeStyles, type Theme };
