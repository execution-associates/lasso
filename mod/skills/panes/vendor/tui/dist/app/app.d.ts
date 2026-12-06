import { type ColorDepth } from "../cells/renderer.js";
import { type Color } from "../cells/style.js";
import { type Key } from "../terminal/keys.js";
import { type TerminalInput, type TerminalOutput } from "../terminal/terminal.js";
import type { AgentApp } from "../agent/agent.js";
import { type Frame } from "./frame.js";
import { type Theme } from "./theme.js";
/**
 * What lets AI agents use an app: `agentServer` from `tui/agent` makes one.
 * @experimental
 */
interface AppAgent {
    /** Serves `yourapp mcp` and returns true when that's the command; the app then stays off the terminal. */
    serve: () => boolean;
    /** Lets agents use the app once it runs. */
    listen: (app: AgentApp) => void;
}
/** @experimental */
interface AppOptions {
    /** Draws the whole screen. Called again for every frame that changed. */
    view: (frame: Frame) => void;
    /** Keys no focused part took. True when it handled one. */
    keys?: (key: Key, frame: Frame) => boolean;
    /** Where frames and control sequences go: stdout by default. */
    output?: TerminalOutput;
    /** Where keys come from: stdin by default. */
    input?: TerminalInput;
    /** Colors to draw in; read from the environment by default. */
    colors?: ColorDepth;
    /** The styles components draw with; `defaultTheme` when it isn't given. */
    theme?: Theme;
    /**
     * Draws inline in this many rows below the cursor, under what the terminal already shows,
     * instead of on the alternate screen: a command's prompt or progress. Its last frame stays when
     * the app stops, without its blank rows at the bottom.
     */
    rows?: number;
    /**
     * Draws this many frames a second while the app runs, for animations and games: each frame's
     * `time` and `delta` say when it's drawn. Without it, the app draws only when something changes.
     */
    fps?: number;
    /**
     * Knows which keys are held, for games: `frame.held("w")`. In a terminal with the kitty keyboard
     * protocol, a key is held from its press to its release. In others, which never say a key is let
     * go, a key counts as held until a moment after its last press or repeat, so a tap lasts that
     * moment too. Releases, the modifiers alone and the focus never reach components or `keys`.
     */
    heldKeys?: boolean;
    /**
     * Takes the mouse, on the alternate screen: a click focuses the part under it and presses an
     * item, the wheel moves the part under it as the arrow keys do, and `frame.pointer` follows it.
     * What no part takes goes to `keys`, as a `mouse` key. The terminal's own selection then needs
     * Shift held, in most terminals.
     */
    mouse?: boolean;
    /**
     * Lets AI agents use the app, from `agentServer` in `tui/agent`: only apps that import it carry
     * the code.
     */
    agent?: AppAgent;
}
/**
 * Whether the terminal draws images with the kitty graphics protocol's placeholders, from its
 * environment: kitty and Ghostty do, and nothing inside tmux or screen, which don't pass it on.
 * @internal
 */
declare function graphicsOf(env: Record<string, string | undefined>): boolean;
/**
 * Runs an app in the terminal until it calls `stop` or `exit`, or Ctrl+C when nothing takes it.
 * Redraws are coalesced: any number of changes in one turn of the event loop draw one frame.
 * @experimental
 */
declare function runApp(options: AppOptions): {
    frame: Frame;
    stop: () => void;
    exit: (code?: number) => void;
    /**
     * A promise that settles when the app stops, with the code it stopped with: 0 for `stop`,
     * `exit`'s code, or 130 for an unhandled Ctrl+C. Calling it takes over Ctrl+C: the terminal
     * is given back and the promise settles, instead of the process exiting at once.
     */
    done: () => Promise<number>;
    redraw: () => void;
    /** Draws now what changed, instead of on the next turn of the event loop. */
    settle: (final?: boolean) => void;
    press: (shortcut: string) => void;
    type: (text: string) => void;
    screen: () => string[];
};
/**
 * One cell of a test app's screen: its text and how it's drawn. Colors are as a style takes
 * them: `"default"`, a palette index, or `#rrggbb`.
 * @experimental
 */
interface TestCell {
    /** The cell's character, or "" for the right half of a wide one. */
    text: string;
    fg: Color;
    bg: Color;
    bold: boolean;
    dim: boolean;
    italic: boolean;
    underline: boolean;
    inverse: boolean;
    strikethrough: boolean;
    /** The URL it links to, or "". */
    link: string;
}
/**
 * An app on a screen of its own, for tests and agents: press keys, type, and read the screen
 * back as text. Nothing is written to the terminal.
 * @experimental
 */
declare function createTestApp(options: AppOptions & {
    columns?: number;
    rows?: number;
    /** Draws images as a terminal with the kitty graphics protocol would get them. */
    graphics?: boolean;
}): {
    frame: Frame;
    /** Sends what the terminal would: `"\r"`, `"\x1b[B"`, a bracketed paste. */
    input: (data: string) => void;
    /** Presses one key by its shortcut: `"down"`, `"enter"`, `"space"`, `"ctrl+k"`, `"x"`. */
    press(shortcut: string): void;
    /** Types text one keystroke at a time. */
    type(text: string): void;
    /** The screen as lines of text, without trailing spaces. */
    screen(): string[];
    /** Draws now what changed. */
    settle: () => void;
    /**
     * Clicks the left button on a cell, counted from 0 at the top left: a press and a release,
     * as the terminal sends them. Parts take the mouse in an app run with `mouse: true`.
     */
    click(x: number, y: number): void;
    /** Turns the mouse wheel once over a cell, `"up"` or `"down"`. */
    wheel(x: number, y: number, direction: "up" | "down"): void;
    /**
     * Where `text` first is on the screen, from the top, as the cell it starts at: what `click`
     * takes. Null when it isn't on the screen.
     */
    find(text: string): {
        x: number;
        y: number;
    } | null;
    /** A cell of the screen, counted from 0 at the top left: its text and style. */
    cell(x: number, y: number): TestCell;
    /**
     * Moves the app's clock on by `ms` and draws: with `fps`, or after a frame that called
     * `animate`, a frame as the timer would; otherwise only what changed.
     */
    advance(ms: number): void;
    /** What images sent the terminal, and empties it: their data and placements. */
    graphics: () => string;
    /** What the app put on the clipboard, oldest first. */
    copied: () => string[];
    /** The id of the part with the focus. */
    focused: () => string;
    resize: (columns: number, rows: number) => void;
};
export { type AppAgent, type AppOptions, createTestApp, graphicsOf, runApp, type TestCell };
