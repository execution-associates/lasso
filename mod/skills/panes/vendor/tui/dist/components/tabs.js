import { text } from "../app/frame.js";
import { mergeStyles } from "../app/theme.js";
import { controllable, definePrimitive, } from "../primitive/primitive.js";
import { widthOf } from "../text/text.js";
const NO_ITEMS = [];
/**
 * A row of tabs, one open at a time. Left and Right open the one beside it, Home and End the
 * first and last; the view draws what `api.value()` says is open.
 * @experimental
 */
const Tabs = definePrimitive({
    name: "tabs",
    state: (context) => ({
        value: controllable(context, "value", (props) => props.value, context.props().defaultValue ?? "", (props, value, details) => props.onValueChange?.(value, details)),
    }),
    api: (context, state) => {
        function items() {
            return context.props().items ?? NO_ITEMS;
        }
        /** The open tab: the first when none is. */
        function value() {
            const chosen = state.value.get();
            return items().some((item) => item.value === chosen) ? chosen : (items()[0]?.value ?? "");
        }
        function open(next, key) {
            const reason = key?.mouse ? "item-press" : key ? "list-navigation" : "imperative";
            return next !== value() && state.value.set(next, reason, key);
        }
        function move(key) {
            const all = items();
            if (!all.length || key.ctrl || key.alt) {
                return false;
            }
            const at = Math.max(0, all.findIndex((item) => item.value === value()));
            const loop = context.props().loop ?? true;
            let index = -1;
            if (key.name === "left") {
                index = at === 0 && loop ? all.length - 1 : Math.max(0, at - 1);
            }
            else if (key.name === "right") {
                index = at === all.length - 1 && loop ? 0 : Math.min(all.length - 1, at + 1);
            }
            else if (key.name === "home") {
                index = 0;
            }
            else if (key.name === "end") {
                index = all.length - 1;
            }
            else {
                return false;
            }
            open(all[index]?.value ?? "", key);
            return true;
        }
        return {
            items,
            value,
            /** Opens a tab. */
            open: (next, key = null) => open(next, key),
            /** What a key does to the tabs, as `List` does with it. True when it took the key. */
            move,
        };
    },
    agent: (root) => ({
        state: { value: root.api.value() },
        items: root.api.items(),
        actions: {
            open: (args) => {
                const next = args[0] ?? "";
                if (!root.api.items().some((item) => item.value === next)) {
                    return `no tab "${next}"`;
                }
                root.api.open(next);
                return "";
            },
        },
    }),
    slots: (slot, Root) => {
        const List = slot("list", {
            focusable: true,
            keys: (key, list) => list.api.move(key),
            mouse: (key, list) => {
                const mouse = key.mouse;
                if (mouse?.action !== "press" || mouse.button !== "left" || mouse.y !== list.rect.y) {
                    return false;
                }
                let column = list.rect.x;
                for (const item of list.api.items()) {
                    const width = widthOf(` ${item.label || item.value} `);
                    if (mouse.x >= column && mouse.x < column + width) {
                        list.api.open(item.value, key);
                        return true;
                    }
                    column += width;
                }
                return false;
            },
            draw: (list) => {
                const theme = list.frame.theme;
                const open = list.api.value();
                const { x, y, columns } = list.rect;
                const right = x + columns;
                let column = x;
                for (const item of list.api.items()) {
                    const label = ` ${item.label || item.value} `;
                    if (column + widthOf(label) > right) {
                        break;
                    }
                    const chosen = item.value === open ? theme.selected : theme.muted;
                    const style = item.value === open && list.focused ? mergeStyles(chosen, theme.highlight) : chosen;
                    column = text(list.frame, column, y, label, style, list.rect);
                }
            },
        });
        return { Root, List };
    },
});
export { Tabs };
