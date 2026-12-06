import { cellText, clear, createCells, rowText } from "../cells/cells.js";
import { colorDepthOf, createRenderer } from "../cells/renderer.js";
import { BOLD, createStyles, DIM, INVERSE, ITALIC, PACKED, packedColor, RGB, STRIKETHROUGH, UNDERLINE, } from "../cells/style.js";
import { createKeyReader, matchesShortcut, } from "../terminal/keys.js";
import { bindTerminal, plainOutput, } from "../terminal/terminal.js";
import { createFrame } from "./frame.js";
import { defaultTheme } from "./theme.js";
// How long a key counts as held after its last press, in a terminal that never says it's let go:
// longer than the wait before a held key starts to repeat.
const HOLD_WITHOUT_RELEASE = 500;
/**
 * Whether the terminal draws images with the kitty graphics protocol's placeholders, from its
 * environment: kitty and Ghostty do, and nothing inside tmux or screen, which don't pass it on.
 * @internal
 */
function graphicsOf(env) {
    if (env.TMUX || (env.TERM ?? "").startsWith("screen")) {
        return false;
    }
    // TERM, which each terminal sets for what it runs: TERM_PROGRAM passes on to a terminal started
    // from another.
    return env.TERM === "xterm-kitty" || env.TERM === "xterm-ghostty";
}
// The arrow key the wheel moves a part with.
const ARROWS = {
    "scroll-up": "up",
    "scroll-down": "down",
    "scroll-left": "left",
    "scroll-right": "right",
};
function arrowKey(name) {
    return {
        name,
        text: "",
        base: name,
        event: "press",
        ctrl: false,
        alt: false,
        shift: false,
        alone: true,
    };
}
function inside(rect, x, y) {
    return x >= rect.x && y >= rect.y && x < rect.x + rect.columns && y < rect.y + rect.rows;
}
function sameBytes(first, second) {
    if (first.length !== second.length) {
        return false;
    }
    for (let index = 0; index < first.length; index++) {
        if (first[index] !== second[index]) {
            return false;
        }
    }
    return true;
}
// How long after a frame that asked for another, with `animate`, the next is drawn.
const ANIMATION_INTERVAL = 1000 / 60;
// Frames kept to measure `fps`: enough for 240 a second.
const FPS_WINDOW = 240;
/**
 * The loop every app runs: draw, route keys to the focused part, draw again. Tab and Shift+Tab
 * move the focus between parts that take keys; inside an open dialog, only between its own.
 * @internal
 */
function createLoop(options, columns, rows, clock) {
    const styles = createStyles();
    let cells = createCells(columns, rows);
    let dirty = true;
    // Drawn since the terminal last got a frame.
    let unpainted = false;
    let scheduled = null;
    const frame = createFrame(cells, styles, () => {
        dirty = true;
        scheduled?.();
    }, options.theme ?? defaultTheme);
    frame.animate = () => {
        frame.animating = true;
    };
    function draw() {
        const now = clock();
        frame.delta = frame.generation ? Math.max(0, now - frame.time) : 0;
        frame.time = now;
        compose();
    }
    function compose() {
        dirty = false;
        unpainted = true;
        clear(cells);
        frame.focusables.length = 0;
        frame.seen.clear();
        frame.generation++;
        frame.cursor = null;
        frame.trapDepth = 0;
        frame.traps.length = 0;
        frame.agents.length = 0;
        frame.regions.length = 0;
        frame.owner = "";
        frame.animating = false;
        options.view(frame);
        const eligible = candidates();
        if (eligible.length && !eligible.some((item) => item.id === frame.focused)) {
            frame.focused = eligible[0].id;
            // What was drawn didn't know its focus yet.
            compose();
        }
    }
    /** While a dialog is open, only its parts take the focus, even when it has none. */
    function candidates() {
        return frame.traps.length ? frame.focusables.filter((item) => item.trapped) : frame.focusables;
    }
    /**
     * Routes a key, and draws what it changed before the next one: a component reads its props
     * from the last frame, so a controlled input given two keys in a row needs the first one's
     * value back before the second.
     */
    function key(item) {
        const handled = route(item);
        if (dirty) {
            draw();
        }
        return handled;
    }
    // When each held key was last pressed or repeated, by its base.
    const held = new Map();
    // The terminal says when a key is let go: once it has, only that ends a hold.
    let releases = false;
    frame.held = (name) => {
        const at = held.get(name);
        if (at === undefined) {
            return false;
        }
        return releases || clock() - at < HOLD_WITHOUT_RELEASE;
    };
    /** Keeps track of what's held; true when the key is only that, and goes no further. */
    function track(item) {
        if (item.name === "blur") {
            held.clear();
            return true;
        }
        if (item.name === "focus") {
            return true;
        }
        if (item.event === "release") {
            releases = true;
            held.delete(item.base);
            return true;
        }
        if (item.name !== "paste" && item.name !== "reply") {
            held.set(item.base, clock());
        }
        return item.name === "shift" || item.name === "ctrl" || item.name === "alt";
    }
    frame.mouse = options.mouse === true;
    /** A mouse key: to the part under it, from the top, then the app's keys. */
    function point(item, mouse) {
        frame.pointer.x = mouse.x;
        frame.pointer.y = mouse.y;
        const trapping = frame.traps.length > 0;
        const regions = frame.regions;
        for (let index = regions.length - 1; index >= 0; index--) {
            const region = regions[index];
            if (!region || (trapping && !region.trapped) || !inside(region.rect, mouse.x, mouse.y)) {
                continue;
            }
            const click = mouse.action === "press" && mouse.button === "left";
            if (click && region.owner) {
                frame.focused = region.owner;
            }
            if (region.mouse?.(item)) {
                frame.redraw();
                return true;
            }
            if (click && (region.owner || region.press)) {
                region.press?.(item);
                frame.redraw();
                return true;
            }
            const arrow = ARROWS[mouse.action];
            if (arrow && region.owner) {
                const target = frame.focusables.find((candidate) => candidate.id === region.owner);
                if (target?.keys(arrowKey(arrow))) {
                    frame.redraw();
                    return true;
                }
            }
        }
        if (trapping) {
            return false;
        }
        if (options.keys?.(item, frame)) {
            frame.redraw();
            return true;
        }
        return false;
    }
    function route(item) {
        if (track(item)) {
            return false;
        }
        if (item.mouse) {
            return point(item, item.mouse);
        }
        if ((item.name === "tab" && !item.ctrl && !item.alt) || matchesShortcut(item, "shift+tab")) {
            const eligible = candidates();
            if (eligible.length && item.name !== "paste") {
                const at = eligible.findIndex((candidate) => candidate.id === frame.focused);
                const step = item.shift ? eligible.length - 1 : 1;
                frame.focused = eligible[(Math.max(0, at) + step) % eligible.length].id;
                frame.redraw();
                return true;
            }
        }
        const focused = candidates().find((candidate) => candidate.id === frame.focused);
        if (focused?.keys(item)) {
            frame.redraw();
            return true;
        }
        const trap = frame.traps[frame.traps.length - 1];
        if (trap) {
            if (trap(item)) {
                frame.redraw();
                return true;
            }
            // Nothing behind an open dialog takes keys, the app's included.
            return false;
        }
        if (options.keys?.(item, frame)) {
            frame.redraw();
            return true;
        }
        return false;
    }
    function resize(nextColumns, nextRows) {
        cells = createCells(nextColumns, nextRows);
        frame.cells = cells;
        frame.rect = { x: 0, y: 0, columns: nextColumns, rows: nextRows };
        frame.redraw();
    }
    /** Presses one key by its shortcut: `"down"`, `"enter"`, `"space"`, `"ctrl+k"`, `"x"`. */
    function press(shortcut) {
        const parts = shortcut.split("+");
        const name = parts[parts.length - 1];
        const space = name === "space";
        const single = space || name.length === 1;
        return key({
            name: single ? "char" : name,
            text: single ? (space ? " " : name) : "",
            base: single ? (space || name === " " ? "space" : name.toLowerCase()) : name,
            event: "press",
            ctrl: parts.includes("ctrl"),
            alt: parts.includes("alt"),
            shift: parts.includes("shift"),
            alone: true,
        });
    }
    /** Types text one keystroke at a time. */
    function type(text) {
        for (const char of text) {
            key({
                name: "char",
                text: char,
                base: char === " " ? "space" : char.toLowerCase(),
                event: "press",
                ctrl: false,
                alt: false,
                shift: false,
                alone: true,
            });
        }
    }
    /** The screen as lines of text, without trailing spaces. */
    function screen() {
        const lines = [];
        for (let row = 0; row < frame.cells.rows; row++) {
            lines.push(rowText(frame.cells, row).trimEnd());
        }
        return lines;
    }
    return {
        frame,
        styles,
        draw,
        key,
        press,
        type,
        screen,
        resize,
        get dirty() {
            return dirty;
        },
        /** Takes the frame drawn since the last call, if there is one. */
        takeFrame: () => {
            const fresh = unpainted;
            unpainted = false;
            return fresh;
        },
        onDirty: (callback) => {
            scheduled = callback;
        },
    };
}
/**
 * Runs an app in the terminal until it calls `stop` or `exit`, or Ctrl+C when nothing takes it.
 * Redraws are coalesced: any number of changes in one turn of the event loop draw one frame.
 * @experimental
 */
function runApp(options) {
    const agent = options.agent;
    const mcp = agent?.serve() ?? false;
    let terminal = null;
    const inline = options.rows !== undefined;
    const height = (screen) => inline ? Math.max(1, Math.min(options.rows ?? 1, screen)) : screen;
    const columns = options.output ? options.output.columns || 80 : process.stdout.columns || 80;
    const rows = height(options.output ? options.output.rows || 24 : process.stdout.rows || 24);
    const started = performance.now();
    const clock = () => performance.now() - started;
    const loop = createLoop(options, columns, rows, clock);
    const plain = plainOutput(process.env, options.output ? options.output.isTTY === true : process.stdout.isTTY === true);
    const renderer = createRenderer(loop.styles, {
        colors: options.colors ?? colorDepthOf(process.env),
        inline,
        plain,
    });
    let pending = false;
    // In plain mode, the frame last written, to leave out one that changes nothing.
    let shown = null;
    // When the last frames reached the terminal, to measure `fps`.
    const painted = new Float64Array(FPS_WINDOW);
    let paints = 0;
    const interval = options.fps && options.fps > 0 ? 1000 / options.fps : 0;
    let ticker = null;
    let animator = null;
    let due = 0;
    let stoppedWith = null;
    let awaiting = false;
    let settleDone = null;
    const completion = new Promise((resolve) => {
        settleDone = resolve;
    });
    /** Settles `done` once, with the code the app stopped with. */
    function finish(code) {
        if (stoppedWith !== null) {
            return;
        }
        stoppedWith = code;
        settleDone?.(code);
    }
    function measure(now) {
        let count = 0;
        const kept = Math.min(paints, FPS_WINDOW);
        for (let index = 0; index < kept; index++) {
            if (now - (painted[index] ?? 0) < 1000) {
                count++;
            }
        }
        return count;
    }
    function paint(final = false) {
        pending = false;
        if (!terminal) {
            return;
        }
        if (loop.dirty) {
            loop.frame.fps = measure(clock());
            loop.draw();
        }
        if (!loop.takeFrame()) {
            return;
        }
        // Something in motion asked for the next frame: at 60 a second, when no timer draws them.
        // A plain fullscreen app draws only its last frame, so there is nothing to animate.
        if ((!plain || inline) && loop.frame.animating && !interval && !animator) {
            animator = setTimeout(animateFrame, ANIMATION_INTERVAL);
        }
        if (!plain) {
            const graphics = loop.frame.graphicsOut;
            if (graphics.length) {
                terminal.write(graphics.join(""));
                graphics.length = 0;
            }
        }
        const bytes = renderer.render(loop.frame.cells, loop.frame.cursor);
        if (plain) {
            // Fullscreen, only its last frame is written, as it stops; inline, each update is a line.
            if (!inline && !final) {
                return;
            }
            if (shown && sameBytes(shown, bytes)) {
                return;
            }
            shown = bytes.slice();
        }
        terminal.write(bytes);
        painted[paints % FPS_WINDOW] = clock();
        paints++;
    }
    function animateFrame() {
        animator = null;
        if (terminal) {
            loop.frame.redraw();
        }
    }
    /** Draws a frame each `interval`, on time: a late one doesn't make the next come sooner. */
    function tick() {
        ticker = null;
        if (!terminal) {
            return;
        }
        loop.frame.redraw();
        const now = clock();
        due = Math.max(due + interval, now);
        ticker = setTimeout(tick, due - now);
    }
    loop.onDirty(() => {
        if (!pending) {
            pending = true;
            setImmediate(paint);
        }
    });
    /**
     * Gives the terminal back, and leaves an inline app's last frame on screen: drawn again first,
     * so a change made just before, like a prompt's answer, is in it.
     */
    function release() {
        if (ticker) {
            clearTimeout(ticker);
            ticker = null;
        }
        if (animator) {
            clearTimeout(animator);
            animator = null;
        }
        loop.frame.redraw();
        paint(true);
        terminal?.restore();
        terminal = null;
    }
    function stop() {
        release();
        finish(0);
    }
    function exit(code = 0) {
        release();
        finish(code);
        process.exit(code);
    }
    /**
     * An unhandled Ctrl+C: the process exits at once, unless the app's end is awaited, in which
     * case the caller gets to clean up and the process keeps the interrupt's code.
     */
    function interrupt(code) {
        release();
        finish(code);
        if (awaiting) {
            process.exitCode = code;
        }
        else {
            process.exit(code);
        }
    }
    const app = {
        frame: loop.frame,
        stop,
        exit,
        /**
         * A promise that settles when the app stops, with the code it stopped with: 0 for `stop`,
         * `exit`'s code, or 130 for an unhandled Ctrl+C. Calling it takes over Ctrl+C: the terminal
         * is given back and the promise settles, instead of the process exiting at once.
         */
        done: () => {
            awaiting = true;
            return completion;
        },
        redraw: () => loop.frame.redraw(),
        /** Draws now what changed, instead of on the next turn of the event loop. */
        settle: paint,
        press: (shortcut) => {
            loop.press(shortcut);
            paint();
        },
        type: (text) => {
            loop.type(text);
            paint();
        },
        screen: () => {
            paint();
            return loop.screen();
        },
    };
    // `yourapp mcp` only answers for the app in the terminal; it never takes one.
    if (mcp) {
        return app;
    }
    loop.frame.copy = (value) => {
        terminal?.copy(value);
    };
    // Unicode placeholders need true color, which carries an image's id.
    loop.frame.graphics =
        !plain &&
            graphicsOf(process.env) &&
            (options.colors ?? colorDepthOf(process.env)) === "truecolor";
    terminal = bindTerminal({
        input: options.input,
        output: options.output,
        inline,
        plain,
        keyEvents: options.heldKeys ?? false,
        mouse: options.mouse === true && !inline,
        onKey: (item) => {
            if (loop.key(item)) {
                return;
            }
            if (matchesShortcut(item, "ctrl+c")) {
                interrupt(130);
            }
            else if (matchesShortcut(item, "ctrl+z")) {
                terminal?.suspend();
            }
        },
        onResize: (size) => {
            renderer.resize(size.columns);
            loop.resize(size.columns, height(size.rows));
        },
        onRestore: () => (inline ? renderer.leave() : new Uint8Array(0)),
        onResume: () => {
            renderer.invalidate();
            loop.frame.redraw();
            paint();
        },
    });
    paint();
    if (interval) {
        due = clock();
        tick();
    }
    agent?.listen(app);
    return app;
}
/** A mouse report as the terminal sends it (SGR), for a cell counted from 0. */
function mouseReport(code, x, y, end) {
    return `\x1b[<${code};${Math.max(0, x | 0) + 1};${Math.max(0, y | 0) + 1}${end}`;
}
function hex(value) {
    return `#${(value & 0xffffff).toString(16).padStart(6, "0")}`;
}
/** A style's color, stored as -1, a palette index, or `RGB` with the color in it, as a `Color`. */
function colorName(value) {
    if (value < 0) {
        return "default";
    }
    return value >= RGB ? hex(value) : value;
}
/**
 * An app on a screen of its own, for tests and agents: press keys, type, and read the screen
 * back as text. Nothing is written to the terminal.
 * @experimental
 */
function createTestApp(options) {
    let now = 0;
    const loop = createLoop(options, options.columns ?? 80, options.rows ?? 24, () => now);
    const reader = createKeyReader();
    const copied = [];
    loop.frame.copy = (value) => {
        copied.push(value);
    };
    loop.frame.graphics = options.graphics ?? false;
    loop.draw();
    function settle() {
        if (loop.dirty) {
            loop.draw();
        }
    }
    function input(data) {
        for (const item of reader.read(data)) {
            loop.key(item);
        }
        settle();
    }
    return {
        frame: loop.frame,
        /** Sends what the terminal would: `"\r"`, `"\x1b[B"`, a bracketed paste. */
        input,
        /** Presses one key by its shortcut: `"down"`, `"enter"`, `"space"`, `"ctrl+k"`, `"x"`. */
        press(shortcut) {
            loop.press(shortcut);
            settle();
        },
        /** Types text one keystroke at a time. */
        type(text) {
            loop.type(text);
            settle();
        },
        /** The screen as lines of text, without trailing spaces. */
        screen() {
            settle();
            return loop.screen();
        },
        /** Draws now what changed. */
        settle,
        /**
         * Clicks the left button on a cell, counted from 0 at the top left: a press and a release,
         * as the terminal sends them. Parts take the mouse in an app run with `mouse: true`.
         */
        click(x, y) {
            input(mouseReport(0, x, y, "M") + mouseReport(0, x, y, "m"));
        },
        /** Turns the mouse wheel once over a cell, `"up"` or `"down"`. */
        wheel(x, y, direction) {
            input(mouseReport(direction === "up" ? 64 : 65, x, y, "M"));
        },
        /**
         * Where `text` first is on the screen, from the top, as the cell it starts at: what `click`
         * takes. Null when it isn't on the screen.
         */
        find(text) {
            settle();
            const cells = loop.frame.cells;
            for (let y = 0; y < cells.rows; y++) {
                const line = rowText(cells, y);
                const at = text ? line.indexOf(text) : -1;
                if (at < 0) {
                    continue;
                }
                // The column the match starts at: wide characters before it take two.
                let x = 0;
                let index = 0;
                const rowStart = y * cells.columns;
                while (x < cells.columns && index < at) {
                    index += cellText(cells, rowStart + x).length;
                    x++;
                }
                while (x < cells.columns && cells.widths[rowStart + x] === 0) {
                    x++;
                }
                return { x, y };
            }
            return null;
        },
        /** A cell of the screen, counted from 0 at the top left: its text and style. */
        cell(x, y) {
            settle();
            const cells = loop.frame.cells;
            const styles = loop.styles;
            const onScreen = x >= 0 && y >= 0 && x < cells.columns && y < cells.rows;
            const at = onScreen ? (y | 0) * cells.columns + (x | 0) : -1;
            const id = at >= 0 ? (cells.styles[at] ?? 0) >>> 0 : 0;
            const packed = id >= PACKED;
            const attrs = packed ? 0 : (styles.attributes[id] ?? 0);
            const cell = {
                text: at >= 0 ? cellText(cells, at) : "",
                fg: packed ? hex(packedColor(id, false)) : colorName(styles.foregrounds[id] ?? -1),
                bg: packed ? hex(packedColor(id, true)) : colorName(styles.backgrounds[id] ?? -1),
                bold: (attrs & BOLD) !== 0,
                dim: (attrs & DIM) !== 0,
                italic: (attrs & ITALIC) !== 0,
                underline: (attrs & UNDERLINE) !== 0,
                inverse: (attrs & INVERSE) !== 0,
                strikethrough: (attrs & STRIKETHROUGH) !== 0,
                link: packed ? "" : (styles.links[id] ?? ""),
            };
            return cell;
        },
        /**
         * Moves the app's clock on by `ms` and draws: with `fps`, or after a frame that called
         * `animate`, a frame as the timer would; otherwise only what changed.
         */
        advance(ms) {
            now += Math.max(0, ms);
            if ((options.fps && options.fps > 0) || loop.frame.animating) {
                loop.frame.redraw();
            }
            settle();
        },
        /** What images sent the terminal, and empties it: their data and placements. */
        graphics: () => loop.frame.graphicsOut.splice(0).join(""),
        /** What the app put on the clipboard, oldest first. */
        copied: () => copied.slice(),
        /** The id of the part with the focus. */
        focused: () => loop.frame.focused,
        resize: (columns, rows) => {
            loop.resize(columns, rows);
            settle();
        },
    };
}
export { createTestApp, graphicsOf, runApp };
