import { type Cells, type Rect } from "../cells/cells.js";
import type { StyleInput, Styles } from "../cells/style.js";
import type { AgentEntry } from "../primitive/primitive.js";
import type { Key } from "../terminal/keys.js";
import { type Theme } from "./theme.js";
/** A part that takes keys while it has the focus, registered as a frame is drawn. */
interface Focusable {
    id: string;
    /** Handles a key; true when it did. */
    keys: (key: Key) => boolean;
    /** Inside a dialog: while one is open, only its parts take keys. */
    trapped: boolean;
}
/** @internal Where a part was drawn, for the mouse: the last one drawn at a cell is on top. */
interface Region {
    rect: Rect;
    /** The part that takes the focus when it's clicked: this one, or the part it's drawn in. */
    owner: string;
    trapped: boolean;
    /** An item's action, as Enter on it. */
    press: ((key: Key) => void) | null;
    /** The part's own mouse handling; true when it took the event. */
    mouse: ((key: Key) => boolean) | null;
}
/**
 * What a view draws into: the screen, its styles, and where the terminal's cursor goes.
 * @experimental
 */
interface Frame {
    cells: Cells;
    styles: Styles;
    /** What components draw with: the app's `theme`. */
    theme: Theme;
    /** The whole screen. */
    rect: Rect;
    /** Where the cursor shows, or null to hide it. A text input sets it while focused. */
    cursor: {
        x: number;
        y: number;
    } | null;
    /** Milliseconds from the app's start to this frame: what an animation is drawn at. */
    time: number;
    /** Milliseconds since the frame before, 0 for the first: how far a game moves things. */
    delta: number;
    /**
     * The frames the terminal got in the last second, measured: what an app at `fps` really shows.
     * Always 0 in a test app.
     */
    fps: number;
    /**
     * Whether a key is down now, by its `base`: `"w"`, `"space"`, `"up"`, `"shift"`. Only an app
     * with `heldKeys` knows; see it for how sure this is.
     */
    held: (key: string) => boolean;
    /**
     * Puts text on the system clipboard, through the terminal: it works over SSH too. Some terminals
     * ask first, or need it turned on.
     */
    copy: (text: string) => void;
    /**
     * Asks for another frame, a sixtieth of a second from now, for something in motion. An app
     * without `fps` draws only when something changes: while a view calls this each frame, it keeps
     * drawing, and it stops once none does. `createSpring` and `createTransition` call it for you.
     */
    animate: () => void;
    /** @internal Whether this frame asked for another. */
    animating: boolean;
    /** The cell the mouse was last at, in an app with `mouse`; -1 for both until it moves. */
    pointer: {
        x: number;
        y: number;
    };
    /** @internal Whether images are drawn with the kitty graphics protocol. */
    graphics: boolean;
    /** @internal What images send the terminal before the frame: their data and placements. */
    graphicsOut: string[];
    /** @internal Whether parts keep their regions, for the mouse. */
    mouse: boolean;
    /** @internal The parts drawn this frame, for the mouse. */
    regions: Region[];
    /** @internal The focusable part being drawn, which an item inside it gives the focus to. */
    owner: string;
    /** @internal */
    focusables: Focusable[];
    /** @internal */
    focused: string;
    /** @internal Tells frames apart, for the components drawn in each. */
    serial: number;
    /** @internal Counts the frames drawn. */
    generation: number;
    /** @internal The components drawn this frame, by id. */
    seen: Set<string>;
    /** @internal */
    trapDepth: number;
    /** @internal The components drawn this frame that agents can see. */
    agents: AgentEntry[];
    /** @internal The keys of each open dialog, outermost first. */
    traps: ((key: Key) => boolean)[];
    /** @internal */
    redraw: () => void;
}
declare function createFrame(cells: Cells, styles: Styles, redraw: () => void, theme?: Theme): Frame;
/**
 * Writes one line of text at a point of the frame, clipped to `rect`'s right edge when given.
 * @experimental
 */
declare function text(frame: Frame, x: number, y: number, value: string, style?: number | StyleInput, clip?: Rect): number;
/**
 * Fills a rect of the frame with spaces in `style`: a background.
 * @experimental
 */
declare function paint(frame: Frame, rect: Rect, style?: number | StyleInput): void;
/**
 * Splits a rect into rows or columns. A positive size is that many cells, a negative one a share
 * of what's left: `[3, -1, -2]` is three cells, then a third and two thirds of the rest.
 * @experimental
 */
declare function split(rect: Rect, direction: "rows" | "columns", sizes: readonly number[], gap?: number): Rect[];
/**
 * The rect inside another, by `padding` cells on every side, or `[vertical, horizontal]`.
 * @experimental
 */
declare function inset(rect: Rect, padding: number | readonly [number, number]): {
    x: number;
    y: number;
    columns: number;
    rows: number;
};
/**
 * A rect of `columns` by `rows` centered in another: where a dialog goes.
 * @experimental
 */
declare function center(rect: Rect, columns: number, rows: number): {
    x: number;
    y: number;
    columns: number;
    rows: number;
};
export { center, createFrame, type Focusable, type Frame, inset, paint, type Region, split, text };
