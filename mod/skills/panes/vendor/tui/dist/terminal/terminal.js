import { writeSync } from "node:fs";
import { createKeyReader } from "./keys.js";
/**
 * Whether output has to be plain, as written to a pipe or a file and not to a terminal: no
 * terminal to draw on, or one that can't take escape sequences.
 * @internal
 */
function plainOutput(env, isTTY) {
    return !isTTY || (env.TERM ?? "").toLowerCase() === "dumb";
}
// Bracketed paste on its own, for a plain output that can't carry the sequence.
const PASTE_ON = "\x1b[?2004h";
const PASTE_OFF = "\x1b[?2004l";
// Whether the input terminal frames pastes. Plain output turns bracketed paste on there directly;
// if that fails, a confirm can't trust a lone key.
let inputFramed = true;
/** Whether the input terminal says where a paste starts and ends. @internal */
function pasteFramed() {
    return inputFramed;
}
// The alternate screen, bracketed paste, the wheel scrolling as the arrow keys do, and the kitty
// keyboard protocol's first level: Shift+Enter and Escape arrive as keys of their own. A terminal
// without the protocol ignores it.
const ENTER = "\x1b[?1049h\x1b[?2004h\x1b[?1007h\x1b[>1u\x1b[H\x1b[2J";
const LEAVE = "\x1b[0m\x1b[?25h\x1b[<u\x1b[?1007l\x1b[?2004l\x1b[?1049l";
// Inline, only bracketed paste and the keyboard protocol.
const ENTER_INLINE = "\x1b[?2004h\x1b[>1u";
const LEAVE_INLINE = "\x1b[0m\x1b[?25h\x1b[<u\x1b[?2004l";
// With `keyEvents`, the protocol's levels 1, 2, 8 and 16 instead: every key as an escape
// sequence, with its event and the text it types, and focus reports.
const EVENTS_ON = "\x1b[<u\x1b[>27u\x1b[?1004h";
const EVENTS_OFF = "\x1b[?1004l";
// Every button, move and wheel turn, in the SGR form, which reaches any column.
const MOUSE_ON = "\x1b[?1007l\x1b[?1003h\x1b[?1006h";
const MOUSE_OFF = "\x1b[?1006l\x1b[?1003l";
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** Text's UTF-8 bytes in base64, as the clipboard's escape sequence carries them. */
function base64(text) {
    return base64Bytes(new TextEncoder().encode(text));
}
/** Bytes in base64: an image's, or text's. */
function base64Bytes(bytes) {
    let out = "";
    for (let at = 0; at < bytes.length; at += 3) {
        const first = bytes[at] ?? 0;
        const second = bytes[at + 1] ?? 0;
        const third = bytes[at + 2] ?? 0;
        const group = (first << 16) | (second << 8) | third;
        out += BASE64[(group >> 18) & 63] ?? "";
        out += BASE64[(group >> 12) & 63] ?? "";
        out += at + 1 < bytes.length ? (BASE64[(group >> 6) & 63] ?? "") : "=";
        out += at + 2 < bytes.length ? (BASE64[group & 63] ?? "") : "=";
    }
    return out;
}
// `process.on` types name SIGINT and SIGTERM; the runtime watches any named POSIX signal, so the
// name is cast where the type only knows the two.
function watch(name, handler) {
    try {
        process.on(name, handler);
    }
    catch {
        // Not every platform knows every signal.
    }
}
function unwatch(name, handler) {
    try {
        process.off(name, handler);
    }
    catch {
        // Not every platform knows every signal.
    }
}
// The signals whose default action exits without putting the terminal back, with the code the
// shell expects.
const SIGNALS = [
    { name: "SIGHUP", code: 129 },
    { name: "SIGINT", code: 130 },
    { name: "SIGQUIT", code: 131 },
    { name: "SIGTERM", code: 143 },
];
/**
 * Takes over the terminal: the alternate screen, or the rows below the cursor when `inline`, raw
 * keys, bracketed paste. The terminal is put back by `restore`, on exit, on a crash, and on a
 * signal; `suspend` puts it back and stops the process until `SIGCONT` takes it again. With
 * `plain`, it takes nothing over: no escape sequence is written, and keys are still read.
 * @experimental
 */
function bindTerminal(options) {
    const customInput = options.input;
    const customOutput = options.output;
    const reader = createKeyReader();
    const inline = options.inline ?? false;
    const mouse = options.mouse === true && !inline;
    const plain = options.plain ??
        plainOutput(process.env, customOutput ? customOutput.isTTY === true : process.stdout.isTTY === true);
    let bound = false;
    let suspended = false;
    // Whether this app turned bracketed paste on in the input terminal itself.
    let pasteOn = false;
    // Keeps the event loop alive while stopped: resumed, the process must still be there to take
    // the terminal again.
    let keeper = null;
    // stdin and stdout keep their one listener across suspends: leaving removes neither, so entering
    // must not add a second one.
    let inputWatched = false;
    let resizeWatched = false;
    // The size the app was last told about: a resize while suspended is replayed from the stream's
    // own size when the app takes it again.
    let lastSize = size();
    const signals = SIGNALS.map(({ name, code }) => ({ name, handler: () => terminate(code) }));
    function size() {
        if (customOutput) {
            return { columns: customOutput.columns || 80, rows: customOutput.rows || 24 };
        }
        return { columns: process.stdout.columns || 80, rows: process.stdout.rows || 24 };
    }
    function write(bytes) {
        if (customOutput) {
            customOutput.write(bytes);
        }
        else {
            process.stdout.write(bytes);
        }
    }
    function rawMode(on) {
        if (customInput) {
            if (customInput.isTTY && customInput.setRawMode) {
                customInput.setRawMode(on);
            }
        }
        else if (process.stdin.isTTY) {
            process.stdin.setRawMode(on);
        }
    }
    /** Turns bracketed paste on or off in the terminal stdin is attached to; false when it can't. */
    function frameInput(on) {
        if (customInput) {
            if (!customInput.write) {
                return false;
            }
            try {
                customInput.write(on ? PASTE_ON : PASTE_OFF);
                return true;
            }
            catch {
                return false;
            }
        }
        try {
            writeSync(process.stdin.fd, on ? PASTE_ON : PASTE_OFF);
            return true;
        }
        catch {
            return false;
        }
    }
    // A character can arrive split across two reads: the decoder keeps its first bytes.
    const decoder = new TextDecoder();
    const onData = (chunk) => {
        if (!bound) {
            return;
        }
        for (const key of reader.read(decoder.decode(chunk, { stream: true }))) {
            options.onKey(key);
        }
    };
    const onResize = () => {
        if (bound) {
            lastSize = size();
            options.onResize?.(lastSize);
        }
    };
    /** Puts the terminal back: every mode the app turned on, the cursor shown, and the screen it took. */
    function leave() {
        if (!bound) {
            return;
        }
        bound = false;
        if (pasteOn) {
            frameInput(false);
            pasteOn = false;
        }
        inputFramed = true;
        if (!plain) {
            if (options.onRestore) {
                write(options.onRestore());
            }
            write(
            // Ends a synchronized update a signal caught in the middle of.
            "\x1b[?2026l" +
                (options.keyEvents ? EVENTS_OFF : "") +
                (mouse ? MOUSE_OFF : "") +
                (inline ? LEAVE_INLINE : LEAVE));
        }
        rawMode(false);
        if (customInput) {
            customInput.pause();
            if (inputWatched) {
                if (customInput.off) {
                    customInput.off("data", onData);
                    inputWatched = false;
                }
                else if (customInput.removeListener) {
                    customInput.removeListener("data", onData);
                    inputWatched = false;
                }
            }
        }
        else {
            process.stdin.pause();
        }
        if (customOutput && resizeWatched) {
            if (customOutput.off) {
                customOutput.off("resize", onResize);
                resizeWatched = false;
            }
            else if (customOutput.removeListener) {
                customOutput.removeListener("resize", onResize);
                resizeWatched = false;
            }
        }
        process.off("exit", onExit);
        unwatch("SIGCONT", onContinue);
        unwatch("SIGTSTP", suspend);
        process.off("uncaughtException", onCrash);
        for (const { name, handler } of signals) {
            unwatch(name, handler);
        }
    }
    /** Takes the terminal again, after a suspend. */
    function enter() {
        bound = true;
        inputFramed = !plain;
        if (!plain) {
            write((inline ? ENTER_INLINE : ENTER) +
                (options.keyEvents ? EVENTS_ON : "") +
                (mouse ? MOUSE_ON : ""));
        }
        else {
            // Plain output writes no modes anywhere, so bracketed paste goes to the input terminal
            // itself. Without it a lone pasted key would look like a typed one.
            const inputTTY = customInput ? customInput.isTTY === true : process.stdin.isTTY === true;
            // A lone key in a plain-output app may be an unframed paste even with bracketed paste on:
            // confirm asks for a letter and a separate Enter.
            inputFramed = false;
            if (inputTTY) {
                pasteOn = frameInput(true);
            }
        }
        rawMode(true);
        if (customInput) {
            // A stream with no off or removeListener keeps the one listener across suspends; `bound`
            // gates what it delivers.
            if (!inputWatched) {
                customInput.on("data", onData);
                inputWatched = true;
            }
            customInput.resume();
        }
        else {
            if (!inputWatched) {
                process.stdin.on("data", onData);
                inputWatched = true;
            }
            process.stdin.resume();
        }
        if (!plain) {
            if (customOutput) {
                if (customOutput.on && !resizeWatched) {
                    customOutput.on("resize", onResize);
                    resizeWatched = true;
                }
            }
            else if (!resizeWatched) {
                process.stdout.on("resize", onResize);
                resizeWatched = true;
            }
        }
        process.on("exit", onExit);
        watch("SIGCONT", onContinue);
        watch("SIGTSTP", suspend);
        process.on("uncaughtException", onCrash);
        for (const { name, handler } of signals) {
            watch(name, handler);
        }
    }
    function restore() {
        leave();
    }
    function terminate(code) {
        leave();
        process.exit(code);
    }
    const onExit = () => leave();
    function onCrash(error) {
        leave();
        process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
        process.exit(1);
    }
    function suspend() {
        if (!bound || suspended) {
            return;
        }
        suspended = true;
        leave();
        keeper = setInterval(() => { }, 1000);
        watch("SIGCONT", onContinue);
        // Our SIGTSTP listener is gone, so the signal stops the process as the shell's Ctrl+Z does.
        try {
            process.kill(process.pid, "SIGTSTP");
        }
        catch {
            // A platform without job control: take the terminal back and draw it again.
            suspended = false;
            clearInterval(keeper);
            keeper = null;
            restart();
        }
    }
    /** Takes the terminal again and draws it, after a suspend or a failed one. */
    function restart() {
        enter();
        const next = size();
        if (next.columns !== lastSize.columns || next.rows !== lastSize.rows) {
            lastSize = next;
            options.onResize?.(next);
        }
        options.onResume?.();
    }
    function onContinue() {
        unwatch("SIGCONT", onContinue);
        if (!suspended) {
            return;
        }
        suspended = false;
        if (keeper) {
            clearInterval(keeper);
            keeper = null;
        }
        restart();
    }
    enter();
    return {
        get columns() {
            return size().columns;
        },
        get rows() {
            return size().rows;
        },
        /** Writes bytes as they are: a renderer's frame. */
        write: (bytes) => write(bytes),
        /**
         * Puts text on the system clipboard, through the terminal (OSC 52): it works over SSH too.
         * Some terminals ask first, or need it turned on.
         */
        copy: (text) => {
            if (!plain) {
                write(`\x1b]52;c;${base64(text)}\x07`);
            }
        },
        /** Asks for the terminal's background color; the answer comes as a `reply` key. */
        askBackground: () => {
            if (!plain) {
                write("\x1b]11;?\x1b\\");
            }
        },
        /** Puts the terminal back and stops the process until it's continued. */
        suspend,
        restore,
    };
}
export { base64, base64Bytes, bindTerminal, pasteFramed, plainOutput, };
