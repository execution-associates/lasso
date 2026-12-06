import { text } from "../app/frame.js";
import { mergeStyles } from "../app/theme.js";
import { createListNavigation } from "../behaviors/list-navigation.js";
import { scrollIntoView } from "../behaviors/scroll.js";
import { createTypeahead } from "../behaviors/typeahead.js";
import { controllable, definePrimitive, } from "../primitive/primitive.js";
import { truncate } from "../text/text.js";
const NONE = {};
const NO_ITEMS = [];
const NO_VALUES = [];
/**
 * A list to check any number of items in. The keys move as a `Listbox`'s do; Space checks or
 * unchecks the highlighted item, and Enter submits what's checked.
 * @experimental
 */
const CheckboxGroup = definePrimitive({
    name: "checkbox-group",
    state: (context) => ({
        value: controllable(context, "value", (props) => props.value, context.props().defaultValue ?? NO_VALUES, (props, value, details) => props.onValueChange?.(value, details)),
        highlighted: controllable(context, "highlighted", (props) => props.highlighted, context.props().defaultHighlighted ?? "", (props, value, details) => props.onHighlight?.(value, details)),
        /** The first row in view. */
        offset: 0,
    }),
    api: (context, state) => {
        const navigation = createListNavigation({ loop: context.props().loop ?? true });
        const typeahead = createTypeahead();
        function items() {
            return context.props().items ?? NO_ITEMS;
        }
        function labelOf(value) {
            const item = items().find((candidate) => candidate.value === value);
            return item ? item.label || item.value : value;
        }
        function current() {
            return state.highlighted.get() || items()[0]?.value || "";
        }
        function checked(value) {
            return state.value.get().includes(value);
        }
        /** Checks an unchecked item and unchecks a checked one, keeping the items' order. */
        function toggle(value, key) {
            const was = state.value.get();
            const on = !was.includes(value);
            const next = items()
                .map((item) => item.value)
                .filter((candidate) => (candidate === value ? on : was.includes(candidate)));
            return state.value.set(next, key ? "item-press" : "imperative", key);
        }
        function submit(key) {
            const done = context.props().onSubmit;
            if (!done) {
                return false;
            }
            done(state.value.get(), key);
            return true;
        }
        function navigate(key) {
            const all = items().map((item) => item.value);
            const at = current();
            const moved = navigation.move(all, at, key);
            if (moved !== null) {
                state.highlighted.set(moved, "list-navigation", key);
                return true;
            }
            const space = key.name === "char" && key.text === " " && !key.ctrl && !key.alt;
            if (space && key.alone && at) {
                toggle(at, key);
                return true;
            }
            if (key.name === "enter" && key.alone && !key.ctrl && !key.alt && !key.shift) {
                if (!submit(key) && at) {
                    toggle(at, key);
                }
                return true;
            }
            const found = typeahead.find(all, labelOf, at, key);
            if (found !== null) {
                state.highlighted.set(found, "list-navigation", key);
                return true;
            }
            return false;
        }
        return {
            items,
            current,
            /** Whether an item is checked. */
            checked,
            /** Checks or unchecks an item. */
            toggle,
            /** Moves the highlight to an item. */
            highlight: (value) => state.highlighted.set(value, "imperative", null),
            /** Calls `onSubmit` with what's checked, as Enter does. False when there's no `onSubmit`. */
            submit: () => submit(null),
            /** What a key does in the list, as `Content` does with it. True when it did something. */
            navigate,
        };
    },
    agent: (root) => ({
        state: { value: root.state.value.get(), highlighted: root.api.current() },
        items: root.api.items(),
        actions: {
            toggle: (args) => {
                const value = args[0] ?? "";
                if (!root.api.items().some((item) => item.value === value)) {
                    return `no item "${value}"`;
                }
                root.api.toggle(value, null);
                return "";
            },
            submit: () => (root.api.submit() ? "" : "it has no onSubmit"),
        },
    }),
    slots: (slot, Root) => {
        const Content = slot("content", {
            focusable: true,
            keys: (key, content) => content.api.navigate(key),
            mouse: (key, content) => {
                const mouse = key.mouse;
                if (mouse?.action !== "press" || mouse.button !== "left") {
                    return false;
                }
                const item = content.api.items()[content.state.offset + mouse.y - content.rect.y];
                if (!item) {
                    return false;
                }
                content.state.highlighted.set(item.value, "item-press", key);
                content.api.toggle(item.value, key);
                return true;
            },
            draw: (content) => {
                const items = content.api.items();
                const at = content.api.current();
                const theme = content.frame.theme;
                const index = Math.max(0, items.findIndex((item) => item.value === at));
                const { x, y, columns, rows } = content.rect;
                const offset = scrollIntoView(content.state.offset, index, rows, items.length);
                content.state.offset = offset;
                for (let row = 0; row < rows && offset + row < items.length; row++) {
                    const item = items[offset + row];
                    if (!item) {
                        continue;
                    }
                    const on = content.api.checked(item.value);
                    const chosen = on ? theme.selected : NONE;
                    const style = item.value === at && content.focused ? mergeStyles(chosen, theme.highlight) : chosen;
                    const mark = text(content.frame, x, y + row, on ? "◼ " : "◻ ", on ? theme.primary : theme.muted, content.rect);
                    const label = truncate(item.label || item.value, Math.max(0, x + columns - mark));
                    text(content.frame, mark, y + row, label, style, content.rect);
                }
            },
        });
        return { Root, Content };
    },
});
export { CheckboxGroup };
