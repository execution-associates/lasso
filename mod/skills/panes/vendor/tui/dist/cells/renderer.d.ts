import { type Cells } from "./cells.js";
import { type Styles } from "./style.js";
/**
 * How many colors the terminal shows: `"truecolor"`, `"256"`, `"16"` or `"none"`.
 * @experimental
 */
type ColorDepth = "truecolor" | "256" | "16" | "none";
/** @experimental */
interface RendererOptions {
    colors?: ColorDepth;
    /**
     * Draws in the rows below the cursor, among what the terminal already shows, instead of on the
     * whole screen: every move is relative to where the frame starts.
     */
    inline?: boolean;
    /**
     * Writes the frame's text and nothing else: no styles, links, cursor moves or synchronized
     * output. What a pipe, a file or `TERM=dumb` gets.
     */
    plain?: boolean;
}
/**
 * Turns frames of cells into what the terminal needs to show them: after the first, only the
 * cells that changed, inside synchronized output so a frame never shows half drawn. The bytes it
 * returns are valid until the next call.
 * @experimental
 */
declare function createRenderer(styles: Styles, options?: RendererOptions): {
    invalidate: () => void;
    leave: () => Uint8Array<ArrayBufferLike>;
    render: (next: Cells, cursor?: {
        x: number;
        y: number;
    } | null) => Uint8Array<ArrayBufferLike>;
    resize: (columns: number) => void;
};
/**
 * The color depth the environment asks for: `NO_COLOR`, `COLORTERM` and `TERM`.
 * @experimental
 */
declare function colorDepthOf(env: Record<string, string | undefined>): ColorDepth;
export { type ColorDepth, colorDepthOf, createRenderer, type RendererOptions };
