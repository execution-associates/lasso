import { type Key } from "./keys.js";
/**
 * The stream an app reads keys from: stdin by default. A terminal stream sets raw mode; another
 * supplies keys as bytes.
 * @experimental
 */
interface TerminalInput {
    /** Whether the stream is a terminal: raw mode is set only when it is. */
    readonly isTTY?: boolean;
    /** Turns line editing off while the app runs, when `isTTY` is true. */
    setRawMode?: (mode: boolean) => unknown;
    on(event: "data", listener: (chunk: Uint8Array) => void): unknown;
    off?(event: "data", listener: (chunk: Uint8Array) => void): unknown;
    removeListener?(event: "data", listener: (chunk: Uint8Array) => void): unknown;
    /** Writes to the terminal the stream reads from, when it is one: paste framing. */
    write?(bytes: string | Uint8Array): unknown;
    resume(): unknown;
    pause(): unknown;
}
/**
 * The stream an app draws on: stdout by default. `write` gets every frame and control sequence;
 * `columns`, `rows` and `isTTY` describe the terminal the stream leads to.
 * @experimental
 */
interface TerminalOutput {
    /** Whether the stream leads to a terminal: an app writes control sequences only when it does. */
    readonly isTTY?: boolean;
    /** The terminal's columns; 80 when it doesn't say. */
    readonly columns?: number;
    /** The terminal's rows; 24 when it doesn't say. */
    readonly rows?: number;
    write(bytes: Uint8Array | string): unknown;
    on?(event: "resize", listener: () => void): unknown;
    off?(event: "resize", listener: () => void): unknown;
    removeListener?(event: "resize", listener: () => void): unknown;
}
/** @experimental */
interface TerminalOptions {
    /** Gets every key, paste and reply. */
    onKey: (key: Key) => void;
    /** Where keys come from: stdin by default. */
    input?: TerminalInput;
    /** Where frames and control sequences go: stdout by default. */
    output?: TerminalOutput;
    /** The terminal changed size. */
    onResize?: (size: {
        columns: number;
        rows: number;
    }) => void;
    /** The terminal was taken back after a suspend: draw everything again. */
    onResume?: () => void;
    /**
     * Keeps the main screen and what it shows, for an app drawn in the rows below the cursor,
     * instead of taking the alternate screen.
     */
    inline?: boolean;
    /** What to write as the terminal is given back, before it's put back: an inline frame's end. */
    onRestore?: () => Uint8Array;
    /**
     * Asks the terminal for every key's press, repeat and release, the modifiers as keys of their
     * own, and when the window gets and loses the focus: what a game needs to know a key is held.
     * Terminals with the kitty keyboard protocol send them; others send presses as before.
     */
    keyEvents?: boolean;
    /**
     * Asks for the mouse on the alternate screen: its buttons, moves and wheel, as `mouse` keys,
     * instead of the wheel scrolling as the arrow keys do. Inline, it's never asked for.
     */
    mouse?: boolean;
    /**
     * Writes nothing but the frames' text: no alternate screen and no escape sequences. Keys are
     * still read from the input stream. Plain already when the output isn't a terminal, or
     * `TERM=dumb`; true asks for it anyway.
     */
    plain?: boolean;
}
/**
 * Whether output has to be plain, as written to a pipe or a file and not to a terminal: no
 * terminal to draw on, or one that can't take escape sequences.
 * @internal
 */
declare function plainOutput(env: Record<string, string | undefined>, isTTY: boolean): boolean;
/** Whether the input terminal says where a paste starts and ends. @internal */
declare function pasteFramed(): boolean;
/** Text's UTF-8 bytes in base64, as the clipboard's escape sequence carries them. */
declare function base64(text: string): string;
/** Bytes in base64: an image's, or text's. */
declare function base64Bytes(bytes: Uint8Array): string;
/**
 * Takes over the terminal: the alternate screen, or the rows below the cursor when `inline`, raw
 * keys, bracketed paste. The terminal is put back by `restore`, on exit, on a crash, and on a
 * signal; `suspend` puts it back and stops the process until `SIGCONT` takes it again. With
 * `plain`, it takes nothing over: no escape sequence is written, and keys are still read.
 * @experimental
 */
declare function bindTerminal(options: TerminalOptions): {
    readonly columns: number;
    readonly rows: number;
    /** Writes bytes as they are: a renderer's frame. */
    write: (bytes: Uint8Array | string) => void;
    /**
     * Puts text on the system clipboard, through the terminal (OSC 52): it works over SSH too.
     * Some terminals ask first, or need it turned on.
     */
    copy: (text: string) => void;
    /** Asks for the terminal's background color; the answer comes as a `reply` key. */
    askBackground: () => void;
    /** Puts the terminal back and stops the process until it's continued. */
    suspend: () => void;
    restore: () => void;
};
/** @experimental */
type Terminal = ReturnType<typeof bindTerminal>;
export { base64, base64Bytes, bindTerminal, pasteFramed, plainOutput, type Terminal, type TerminalInput, type TerminalOptions, type TerminalOutput, };
