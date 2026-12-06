/**
 * A color: `"default"`, a palette index from 0 to 255, or `#rrggbb`. Truecolor is reduced to
 * what the terminal shows.
 * @experimental
 */
type Color = "default" | number | `#${string}`;
/** @experimental */
interface StyleInput {
    /** The text's color. */
    fg?: Color;
    /** The cell's background. */
    bg?: Color;
    bold?: boolean;
    dim?: boolean;
    italic?: boolean;
    underline?: boolean;
    inverse?: boolean;
    strikethrough?: boolean;
    /**
     * A URL the text links to: a terminal that supports links (OSC 8) opens it on a click, often
     * with Cmd or Ctrl held. Others show the text as it is.
     */
    link?: string;
}
declare const BOLD = 1;
declare const DIM = 2;
declare const ITALIC = 4;
declare const UNDERLINE = 8;
declare const INVERSE = 16;
declare const STRIKETHROUGH = 32;
declare const DEFAULT_COLOR = -1;
declare const RGB = 16777216;
declare const PACKED = 2147483648;
/** A packed style id's color, `0xrrggbb`: its text's, or its background's. */
declare function packedColor(id: number, background: boolean): number;
/**
 * The style of two colors, each `0xrrggbb`, kept in the id itself at 32 levels a channel: for
 * colors that change every frame, like a shader's, since it never adds a style. Each color's
 * channels round up from its threshold, 0 to 1, of the way between two levels: 0.5, the
 * default, rounds to the nearest, and a dither varies it from cell to cell.
 */
declare function rgb(fg: number, bg: number, fgThreshold?: number, bgThreshold?: number): number;
/**
 * Every style a program draws with, each kept once: cells hold a style's id, and the renderer
 * writes a style only where it changes. Style 0 is the terminal's default. Asking for a style it
 * has allocates nothing, so a view can ask for its styles every frame.
 * @experimental
 */
declare function createStyles(): {
    attributes: number[];
    backgrounds: number[];
    colors: (fg: number, bg: number) => number;
    foregrounds: number[];
    links: string[];
    rgb: typeof rgb;
    style: (input: StyleInput) => number;
};
/** @experimental */
type Styles = ReturnType<typeof createStyles>;
export { BOLD, type Color, createStyles, DEFAULT_COLOR, DIM, INVERSE, ITALIC, PACKED, packedColor, RGB, STRIKETHROUGH, type StyleInput, type Styles, UNDERLINE, };
