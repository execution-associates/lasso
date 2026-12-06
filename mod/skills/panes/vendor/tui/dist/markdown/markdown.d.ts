import { type Frame } from "../app/frame.js";
import type { Rect } from "../cells/cells.js";
import type { Styles } from "../cells/style.js";
import { type Theme } from "../app/theme.js";
/**
 * A run of text in one style, from `styles.style`.
 * @experimental
 */
interface Span {
    text: string;
    style: number;
}
/**
 * One row of drawn text, its spans left to right.
 * @experimental
 */
type Line = Span[];
/**
 * Turns Markdown into rows of styled text that fit a width, for a chat's messages or a document.
 * It reads what agents write: paragraphs, headings, lists and task lists, quotes, code blocks,
 * tables, rules, and the inline code, strong, emphasis, strikethrough and links in them. A link
 * shows its address after its text. Each source is laid out once for each width it's drawn at.
 * Its styles come from `theme`: pass the frame's, `frame.theme`, to match the app.
 * @experimental
 */
declare function createMarkdown(styles: Styles, theme?: Theme): {
    /** The rows `source` takes `columns` wide. Laid out once for each source and width. */
    lines: (source: string, columns: number) => Line[];
};
/**
 * Draws rows of styled text in a rect, from row `offset` of them: what `createMarkdown` lays out.
 * @experimental
 */
declare function drawLines(frame: Frame, rect: Rect, lines: readonly Line[], offset?: number): void;
export { createMarkdown, drawLines, type Line, type Span };
