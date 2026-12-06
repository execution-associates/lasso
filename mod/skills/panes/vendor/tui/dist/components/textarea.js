import { text } from "../app/frame.js";
import { scrollIntoView } from "../behaviors/scroll.js";
import { createTextEditing } from "../behaviors/text-editing.js";
import { controllable, definePrimitive, } from "../primitive/primitive.js";
import { matchesShortcut } from "../terminal/keys.js";
import { clusterAt, clusterEnd, clusterWidth, widthOf } from "../text/text.js";
/**
 * The rows `value` takes `columns` wide: a row for each line, and lines longer than that wrapped
 * after their last space that fits, or anywhere in a word longer than a row. A space where a row
 * ends stays on it, past the edge, so every index of the text is on a row.
 */
function layout(value, columns) {
    const room = Math.max(1, columns);
    const rows = [];
    let start = 0;
    while (true) {
        const newline = value.indexOf("\n", start);
        const stop = newline < 0 ? value.length : newline;
        let rowStart = start;
        let used = 0;
        let breakAt = -1;
        let at = start;
        while (at < stop) {
            const packed = clusterAt(value, at);
            const end = clusterEnd(packed);
            const width = clusterWidth(packed);
            const space = value.charCodeAt(at) === 0x20;
            if (used + width > room && !space && at > rowStart) {
                const cut = breakAt > rowStart ? breakAt : at;
                rows.push({ start: rowStart, end: cut });
                used = widthOf(value.slice(cut, at));
                rowStart = cut;
                breakAt = -1;
            }
            used += width;
            at = end;
            if (space) {
                breakAt = at;
            }
        }
        rows.push({ start: rowStart, end: stop });
        if (newline < 0) {
            return rows;
        }
        start = newline + 1;
    }
}
/** The row the cursor is on: at a wrap, the start of the next. */
function rowOf(rows, cursor) {
    let found = 0;
    for (let index = 0; index < rows.length; index++) {
        if (rows[index].start <= cursor) {
            found = index;
        }
    }
    return found;
}
/** The index in `row` nearest to `column`, without passing it. */
function indexAt(value, row, column) {
    let used = 0;
    let at = row.start;
    while (at < row.end) {
        const packed = clusterAt(value, at);
        const width = clusterWidth(packed);
        if (used + width > column) {
            break;
        }
        used += width;
        at = clusterEnd(packed);
    }
    return at;
}
/**
 * Text of several lines to type into. Each line edits the way a shell does, Shift+Enter,
 * Alt+Enter or Ctrl+J start a new line, a paste keeps its lines, and Up and Down move between the
 * rows as they're wrapped. Up on the first row and Down on the last are left to the app, for
 * history. It scrolls to keep the cursor in view; `api.rows(columns)` says how many rows the text
 * takes, for a textarea that grows with it.
 * @experimental
 */
const Textarea = definePrimitive({
    name: "textarea",
    state: (context) => {
        const initial = context.props().value ?? context.props().defaultValue ?? "";
        return {
            value: controllable(context, "value", (props) => props.value, context.props().defaultValue ?? "", (props, value, details) => props.onValueChange?.(value, details)),
            /** Where the cursor is: a UTF-16 index into the value. */
            cursor: initial.length,
            /** The first row in view. */
            offset: 0,
            /** How wide the text was last drawn, for Up and Down. */
            columns: 80,
            /** The column Up and Down keep to, or -1 until one of them is pressed. */
            goal: -1,
        };
    },
    api: (context, state) => {
        const editing = createTextEditing();
        function change(value, cursor, reason, key) {
            const before = state.value.get();
            if (value === before || reason === "cursor" || state.value.set(value, reason, key)) {
                state.cursor = cursor;
                context.redraw();
            }
            return true;
        }
        function vertical(key, value, cursor) {
            const rows = layout(value, state.columns);
            const at = rowOf(rows, cursor);
            const target = key.name === "up" ? at - 1 : at + 1;
            if (target < 0 || target >= rows.length) {
                return false;
            }
            if (state.goal < 0) {
                state.goal = widthOf(value.slice(rows[at].start, cursor));
            }
            state.cursor = indexAt(value, rows[target], state.goal);
            context.redraw();
            return true;
        }
        function edit(key) {
            const value = state.value.get();
            const cursor = Math.max(0, Math.min(value.length, state.cursor));
            const plain = !key.ctrl && !key.alt && !key.shift;
            if ((key.name === "up" || key.name === "down") && plain) {
                return vertical(key, value, cursor);
            }
            state.goal = -1;
            const submit = context.props().onSubmit;
            const shortcut = context.props().submitShortcut ?? "enter";
            const submits = shortcut === "mod+enter"
                ? key.name === "enter" && key.ctrl && !key.alt && !key.shift && key.alone
                : key.name === "enter" && plain && key.alone;
            // Enter inside a burst of input, like a paste without bracketed paste, starts a line instead.
            if (submits && submit) {
                submit(value, key);
                return true;
            }
            const insert = (inserted, reason) => change(value.slice(0, cursor) + inserted + value.slice(cursor), cursor + inserted.length, reason, key);
            // Ctrl+J is a newline character, or a key of its own with the kitty keyboard protocol.
            if (key.name === "enter" || key.name === "newline" || matchesShortcut(key, "ctrl+j")) {
                return insert("\n", "input-change");
            }
            if (key.name === "paste") {
                return insert(key.text.replace(/\r\n|\r/g, "\n").replace(/\t/g, "  "), "input-change");
            }
            const lineStart = cursor === 0 ? 0 : value.lastIndexOf("\n", cursor - 1) + 1;
            const found = value.indexOf("\n", cursor);
            const lineEnd = found < 0 ? value.length : found;
            const ctrlLetter = (letter) => key.ctrl && !key.alt && key.name === "char" && key.text === letter;
            // Across a line break: what the line's own edits stop at.
            if (cursor === lineStart && cursor > 0) {
                if (key.name === "left") {
                    return change(value, cursor - 1, "cursor", key);
                }
                if (key.name === "backspace" || ctrlLetter("w")) {
                    return change(value.slice(0, cursor - 1) + value.slice(cursor), cursor - 1, "input-change", key);
                }
            }
            if (cursor === lineEnd && cursor < value.length) {
                if (key.name === "right") {
                    return change(value, cursor + 1, "cursor", key);
                }
                if (key.name === "delete" || ctrlLetter("d")) {
                    return change(value.slice(0, cursor) + value.slice(cursor + 1), cursor, "input-change", key);
                }
            }
            const next = editing.edit({ value: value.slice(lineStart, lineEnd), cursor: cursor - lineStart }, key);
            if (next === null) {
                return false;
            }
            return change(value.slice(0, lineStart) + next.value + value.slice(lineEnd), lineStart + next.cursor, next.reason, key);
        }
        return {
            /** Replaces the text and puts the cursor at its end. */
            setValue: (value) => {
                if (state.value.set(value, "imperative", null)) {
                    state.cursor = value.length;
                }
            },
            /** Empties the text. False when it was already empty or the change was canceled. */
            clear: () => {
                if (state.value.get() === "") {
                    return false;
                }
                if (state.value.set("", "clear-press", null)) {
                    state.cursor = 0;
                    return true;
                }
                return false;
            },
            /** Calls `onSubmit` with the text, as Enter does. False when there's no `onSubmit`. */
            submit: () => {
                const submit = context.props().onSubmit;
                if (!submit) {
                    return false;
                }
                submit(state.value.get(), null);
                return true;
            },
            /** What a key does to the text, as `Field` does with it. True when it did something. */
            edit,
            /** How many rows the text takes `columns` wide. */
            rows: (columns) => layout(state.value.get(), columns).length,
        };
    },
    agent: (root) => ({
        state: { value: root.state.value.get(), placeholder: root.props.placeholder ?? "" },
        items: [],
        actions: {
            setValue: (args) => {
                root.api.setValue(args[0] ?? "");
                return "";
            },
            submit: () => (root.api.submit() ? "" : "it has no onSubmit"),
        },
    }),
    slots: (slot, Root) => {
        const Field = slot("field", {
            focusable: true,
            keys: (key, field) => field.api.edit(key),
            mouse: (key, field) => {
                const mouse = key.mouse;
                if (mouse?.action !== "press" || mouse.button !== "left") {
                    return false;
                }
                const value = field.state.value.get();
                const rows = layout(value, Math.max(1, field.rect.columns));
                const row = rows[Math.min(rows.length - 1, field.state.offset + mouse.y - field.rect.y)];
                if (!row) {
                    return false;
                }
                field.state.cursor = indexAt(value, row, mouse.x - field.rect.x);
                field.state.goal = -1;
                return true;
            },
            draw: (field) => {
                const { x, y, columns } = field.rect;
                const value = field.state.value.get();
                const cursor = Math.max(0, Math.min(value.length, field.state.cursor));
                field.state.cursor = cursor;
                field.state.columns = Math.max(1, columns);
                const placeholder = field.props.placeholder ?? "";
                if (!value && placeholder) {
                    text(field.frame, x, y, placeholder, field.frame.theme.muted, field.rect);
                }
                const rows = layout(value, columns);
                const at = rowOf(rows, cursor);
                const offset = scrollIntoView(field.state.offset, at, field.rect.rows, rows.length);
                field.state.offset = offset;
                for (let row = 0; row < field.rect.rows && offset + row < rows.length; row++) {
                    const { start, end } = rows[offset + row];
                    text(field.frame, x, y + row, value.slice(start, end), field.style, field.rect);
                }
                if (field.focused && at >= offset && at < offset + field.rect.rows) {
                    const column = Math.min(Math.max(0, columns - 1), widthOf(value.slice(rows[at].start, cursor)));
                    field.frame.cursor = { x: x + column, y: y + at - offset };
                }
            },
        });
        return { Root, Field };
    },
});
export { Textarea };
