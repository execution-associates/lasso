import { text } from "../app/frame.js";
import { mergeStyles } from "../app/theme.js";
import { createListNavigation } from "../behaviors/list-navigation.js";
import { scrollIntoView } from "../behaviors/scroll.js";
import { createTypeahead } from "../behaviors/typeahead.js";
import { controllable, definePrimitive, } from "../primitive/primitive.js";
import { truncate, widthOf } from "../text/text.js";
const NONE = {};
const NO_ITEMS = [];
/**
 * A list to pick one item from, always visible. Up and Down, Home and End, the page keys and
 * typeahead move the highlight; Enter or Space picks it. `Content` draws `items` and scrolls to
 * the highlight; give it a body to draw `Item`s of your own.
 * @experimental
 */
const Listbox = definePrimitive({
    name: "listbox",
    state: (context) => ({
        value: controllable(context, "value", (props) => props.value, context.props().defaultValue ?? "", (props, value, details) => props.onValueChange?.(value, details)),
        highlighted: controllable(context, "highlighted", (props) => props.highlighted, context.props().defaultHighlighted ?? context.props().defaultValue ?? "", (props, value, details) => props.onHighlight?.(value, details)),
        /** The first row in view. */
        offset: 0,
    }),
    api: (context, state) => {
        const navigation = createListNavigation({ loop: context.props().loop ?? true });
        const automatic = () => context.props().activation === "automatic";
        const typeahead = createTypeahead();
        function items() {
            return context.props().items ?? NO_ITEMS;
        }
        function values() {
            const given = context.props().items;
            return given ? given.map((item) => item.value) : context.items();
        }
        function labelOf(value) {
            const item = items().find((candidate) => candidate.value === value);
            return item ? item.label || item.value : context.labelOf(value);
        }
        /** The highlighted item, or the first when none is. */
        function current() {
            return state.highlighted.get() || values()[0] || "";
        }
        function select(value, key) {
            state.highlighted.set(value, "item-press", key);
            return state.value.set(value, key ? "item-press" : "imperative", key);
        }
        /** Moves the highlight, and picks the item too when selection follows it. */
        function moveTo(value, key) {
            if (!state.highlighted.set(value, "list-navigation", key)) {
                return;
            }
            if (automatic()) {
                state.value.set(value, "list-navigation", key);
            }
        }
        function navigate(key) {
            const all = values();
            const at = current();
            const moved = navigation.move(all, at, key);
            if (moved !== null) {
                moveTo(moved, key);
                return true;
            }
            const found = typeahead.find(all, labelOf, at, key);
            if (found !== null) {
                moveTo(found, key);
                return true;
            }
            const picks = key.name === "enter" || (key.name === "char" && key.text === " " && !key.ctrl);
            if (picks && key.alone && at) {
                if (!context.press(at, key)) {
                    select(at, key);
                }
                return true;
            }
            return false;
        }
        return {
            items,
            /** The values of its items: the `items` prop's, or the ones drawn last. */
            values,
            current,
            /** Moves the highlight to an item. */
            highlight: (value) => state.highlighted.set(value, "imperative", null),
            /** Picks an item. */
            select,
            /** What a key does in the list, as `Content` does with it. True when it did something. */
            navigate,
        };
    },
    agent: (root) => ({
        state: { value: root.state.value.get(), highlighted: root.api.current() },
        items: root.props.items ??
            root.core.last.map((value) => ({ value, label: root.core.labels.get(value) ?? value })),
        actions: {
            select: (args) => {
                const value = args[0] ?? "";
                if (!root.api.values().includes(value)) {
                    return `no item "${value}"`;
                }
                root.api.select(value, null);
                return "";
            },
            highlight: (args) => {
                const value = args[0] ?? "";
                if (!root.api.values().includes(value)) {
                    return `no item "${value}"`;
                }
                root.api.highlight(value);
                return "";
            },
        },
    }),
    slots: (slot, Root) => {
        const Item = slot("item", {
            style: (item) => {
                const theme = item.frame.theme;
                const selected = item.state.value.get() === item.value ? theme.selected : NONE;
                return item.api.current() === item.value && item.focusWithin
                    ? mergeStyles(selected, theme.highlight)
                    : selected;
            },
            press: (item, key) => {
                item.api.select(item.value, key);
            },
            draw: (item) => {
                const { x, y, columns } = item.rect;
                const line = truncate(item.label, Math.max(0, columns - 2));
                const padding = " ".repeat(Math.max(0, columns - 1 - widthOf(line)));
                text(item.frame, x, y, ` ${line}${padding}`, item.style, item.rect);
            },
        });
        const Content = slot("content", {
            focusable: true,
            keys: (key, content) => content.api.navigate(key),
            draw: (content) => {
                const items = content.api.items();
                const at = content.api.current();
                const index = Math.max(0, items.findIndex((item) => item.value === at));
                const { x, y, columns, rows } = content.rect;
                const offset = scrollIntoView(content.state.offset, index, rows, items.length);
                content.state.offset = offset;
                for (let row = 0; row < rows && offset + row < items.length; row++) {
                    Item(content, { x, y: y + row, columns, rows: 1 }, null, items[offset + row]);
                }
            },
        });
        return { Root, Content, Item };
    },
});
export { Listbox };
