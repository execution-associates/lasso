import { text } from "../app/frame.js";
import { scrollIntoView } from "../behaviors/scroll.js";
import { createTextEditing } from "../behaviors/text-editing.js";
import { controllable, definePrimitive, } from "../primitive/primitive.js";
import { clusterAt, clusterEnd, clusterWidth, widthOf } from "../text/text.js";
/** The part of `value` from column `start`, as many columns as fit in `columns`. */
function visible(value, start, columns) {
    let column = 0;
    let index = 0;
    let from = -1;
    let to = value.length;
    while (index < value.length) {
        const packed = clusterAt(value, index);
        const width = clusterWidth(packed);
        if (from < 0 && column >= start) {
            from = index;
        }
        if (from >= 0 && column + width > start + columns) {
            to = index;
            break;
        }
        column += width;
        index = clusterEnd(packed);
    }
    return from < 0 ? "" : value.slice(from, to);
}
/**
 * One line of text to type into. It edits the way a shell does, takes a paste whole, and scrolls
 * sideways to keep the cursor in view.
 * @experimental
 */
const Input = definePrimitive({
    name: "input",
    state: (context) => {
        const initial = context.props().value ?? context.props().defaultValue ?? "";
        return {
            value: controllable(context, "value", (props) => props.value, context.props().defaultValue ?? "", (props, value, details) => props.onValueChange?.(value, details)),
            /** Where the cursor is: a UTF-16 index into the value. */
            cursor: initial.length,
            /** The first column in view. */
            offset: 0,
        };
    },
    api: (context, state) => {
        const editing = createTextEditing();
        function edit(key) {
            const value = state.value.get();
            if (key.name === "enter" && !key.ctrl && !key.alt && !key.shift) {
                const submit = context.props().onSubmit;
                if (!submit || !key.alone) {
                    return false;
                }
                submit(value, key);
                return true;
            }
            const next = editing.edit({ value, cursor: state.cursor }, key);
            if (next === null) {
                return false;
            }
            if (next.value === value || state.value.set(next.value, next.reason, key)) {
                state.cursor = next.cursor;
                context.redraw();
            }
            return true;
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
                // The cursor goes before the character clicked on, or after the text.
                const value = field.state.value.get();
                const target = field.state.offset + mouse.x - field.rect.x;
                let column = 0;
                let at = 0;
                while (at < value.length) {
                    const packed = clusterAt(value, at);
                    const width = clusterWidth(packed);
                    if (column + width > target) {
                        break;
                    }
                    column += width;
                    at = clusterEnd(packed);
                }
                field.state.cursor = at;
                return true;
            },
            draw: (field) => {
                const { x, y, columns } = field.rect;
                const value = field.state.value.get();
                const cursor = Math.max(0, Math.min(value.length, field.state.cursor));
                field.state.cursor = cursor;
                const placeholder = field.props.placeholder ?? "";
                if (!value && placeholder) {
                    text(field.frame, x, y, placeholder, field.frame.theme.muted, field.rect);
                }
                const column = widthOf(value.slice(0, cursor));
                // One column past the text is where the cursor sits at its end.
                const offset = scrollIntoView(field.state.offset, column, columns, widthOf(value) + 1);
                field.state.offset = offset;
                text(field.frame, x, y, visible(value, offset, columns), field.style, field.rect);
                if (field.focused) {
                    field.frame.cursor = { x: x + column - offset, y };
                }
            },
        });
        return { Root, Field };
    },
});
export { Input };
