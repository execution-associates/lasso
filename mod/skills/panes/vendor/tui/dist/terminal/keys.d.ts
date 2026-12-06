/** @experimental */
type KeyName = "char" | "enter" | "newline" | "tab" | "backspace" | "delete" | "insert" | "escape" | "up" | "down" | "left" | "right" | "home" | "end" | "pageup" | "pagedown" | "f1" | "f2" | "f3" | "f4" | "f5" | "f6" | "f7" | "f8" | "f9" | "f10" | "f11" | "f12" | "paste" | "reply" | "shift" | "ctrl" | "alt" | "focus" | "blur" | "mouse";
/**
 * What happened to a key. Only a terminal asked for every key's events (`keyEvents`) sends
 * `repeat` and `release`; elsewhere each key is a `press`, and a held key presses again.
 * @experimental
 */
type KeyEvent = "press" | "repeat" | "release";
/**
 * What the mouse did: a button pressed or let go, moved with one held (`drag`) or none, or the
 * wheel turned.
 * @experimental
 */
type MouseAction = "press" | "release" | "drag" | "move" | "scroll-up" | "scroll-down" | "scroll-left" | "scroll-right";
/** @experimental */
type MouseButton = "left" | "middle" | "right" | "none";
/**
 * The mouse, from a terminal asked for it: what it did, with which button, at which cell.
 * @experimental
 */
interface Mouse {
    action: MouseAction;
    button: MouseButton;
    /** The cell's column, from 0 at the left. */
    x: number;
    /** The cell's row, from 0 at the top. */
    y: number;
}
/**
 * A key from the terminal. `paste` is a whole bracketed paste, as text, which never acts as keys.
 * `reply` is the terminal's answer to a question asked of it. With `keyEvents`, `shift`, `ctrl`
 * and `alt` come as keys of their own, and `focus` and `blur` say the window got or lost the focus.
 * @experimental
 */
interface Key {
    /** Which key. Letters, digits and symbols are `char`, with the character in `text`. */
    name: KeyName;
    /** The character typed, the pasted text, or the reply. */
    text: string;
    /**
     * The key itself, whatever its modifiers make it type: `a` for both a and A, `space` for the
     * space bar, and the name for every other key. What a held key is known by.
     */
    base: string;
    event: KeyEvent;
    ctrl: boolean;
    alt: boolean;
    shift: boolean;
    /** What the mouse did, for a `mouse` key. */
    mouse?: Mouse;
    /**
     * The only key in its read from the terminal: a keystroke of its own, never part of a paste
     * or a burst of input. Keys that act (confirm, delete, quit) need it.
     */
    alone: boolean;
}
/**
 * Turns what the terminal sends into keys, across reads: a paste or a reply can arrive in
 * pieces. Unknown escape sequences are skipped whole, so their bytes never become text.
 * @experimental
 */
declare function createKeyReader(): {
    read: (input: string) => Key[];
};
/** @experimental */
type KeyReader = ReturnType<typeof createKeyReader>;
/**
 * A shortcut like `"ctrl+k"`, `"alt+enter"` or `"shift+tab"`, matched against a key.
 * @experimental
 */
declare function matchesShortcut(item: Key, shortcut: string): boolean;
export { createKeyReader, type Key, type KeyEvent, type KeyName, type KeyReader, matchesShortcut, type Mouse, type MouseAction, type MouseButton, };
