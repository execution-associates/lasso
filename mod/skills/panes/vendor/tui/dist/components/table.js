import { text } from "../app/frame.js";
import { mergeStyles } from "../app/theme.js";
import { createListNavigation } from "../behaviors/list-navigation.js";
import { scrollIntoView } from "../behaviors/scroll.js";
import { createTypeahead } from "../behaviors/typeahead.js";
import { controllable, definePrimitive, } from "../primitive/primitive.js";
import { truncate, widthOf } from "../text/text.js";
const NONE = {};
const NO_COLUMNS = [];
const NO_ROWS = [];
/** The columns' widths in `columns` cells, a cell apart. */
function widthsOf(given, columns) {
    const gaps = Math.max(0, given.length - 1);
    let fixed = 0;
    let shared = 0;
    for (const column of given) {
        if (column.width !== undefined) {
            fixed += Math.max(0, column.width);
        }
        else {
            shared++;
        }
    }
    const left = Math.max(0, columns - gaps - fixed);
    let handed = 0;
    let seen = 0;
    return given.map((column) => {
        if (column.width !== undefined) {
            return Math.max(0, column.width);
        }
        seen++;
        // The last shared column takes what rounding left.
        const share = seen === shared ? left - handed : Math.floor(left / Math.max(1, shared));
        handed += share;
        return share;
    });
}
/** A cell's text fit to `width`, on the side its column says. */
function fit(value, width, align) {
    const cut = truncate(value, width);
    const pad = " ".repeat(Math.max(0, width - widthOf(cut)));
    return align === "right" ? pad + cut : cut + pad;
}
/**
 * Rows of data under a header, one row to pick. The keys move as a `Listbox`'s do, typeahead
 * matches the first column, and Enter or Space picks the highlighted row.
 * @experimental
 */
const Table = definePrimitive({
    name: "table",
    state: (context) => ({
        value: controllable(context, "value", (props) => props.value, context.props().defaultValue ?? "", (props, value, details) => props.onValueChange?.(value, details)),
        highlighted: controllable(context, "highlighted", (props) => props.highlighted, context.props().defaultHighlighted ?? context.props().defaultValue ?? "", (props, value, details) => props.onHighlight?.(value, details)),
        /** The first row in view. */
        offset: 0,
    }),
    api: (context, state) => {
        const navigation = createListNavigation({ loop: context.props().loop ?? true });
        const typeahead = createTypeahead();
        function rows() {
            return context.props().rows ?? NO_ROWS;
        }
        // Where the last row looked for was: the highlight is found again without a search.
        let known = -1;
        function indexOf(value) {
            const list = rows();
            if (list[known]?.value !== value) {
                known = list.findIndex((row) => row.value === value);
            }
            return known;
        }
        function current() {
            return state.highlighted.get() || rows()[0]?.value || "";
        }
        function select(value, key) {
            state.highlighted.set(value, "item-press", key);
            return state.value.set(value, key ? "item-press" : "imperative", key);
        }
        function navigate(key) {
            const list = rows();
            const at = current();
            const moved = navigation.moveIndex(list.length, indexOf(at), key);
            const value = moved === null ? undefined : list[moved]?.value;
            if (value !== undefined) {
                state.highlighted.set(value, "list-navigation", key);
                return true;
            }
            if (key.name === "char" && key.text !== " " && !key.ctrl && !key.alt) {
                const labels = new Map(list.map((row) => [row.value, row.cells[0] ?? row.value]));
                const found = typeahead.find(list.map((row) => row.value), (item) => labels.get(item) ?? item, at, key);
                if (found !== null) {
                    state.highlighted.set(found, "list-navigation", key);
                    return true;
                }
            }
            const picks = key.name === "enter" || (key.name === "char" && key.text === " " && !key.ctrl);
            if (picks && key.alone && at) {
                select(at, key);
                return true;
            }
            return false;
        }
        return {
            rows,
            columns: () => context.props().columns ?? NO_COLUMNS,
            current,
            /** The highlighted row's index in `rows`, or -1. */
            index: () => indexOf(current()),
            /** Moves the highlight to a row. */
            highlight: (value) => state.highlighted.set(value, "imperative", null),
            /** Picks a row. */
            select,
            /** What a key does in the table, as `Content` does with it. True when it did something. */
            navigate,
        };
    },
    agent: (root) => ({
        state: { value: root.state.value.get(), highlighted: root.api.current() },
        items: root.api.rows().map((row) => ({ value: row.value, label: row.cells.join(" · ") })),
        actions: {
            select: (args) => {
                const value = args[0] ?? "";
                if (!root.api.rows().some((row) => row.value === value)) {
                    return `no row "${value}"`;
                }
                root.api.select(value, null);
                return "";
            },
            highlight: (args) => {
                const value = args[0] ?? "";
                if (!root.api.rows().some((row) => row.value === value)) {
                    return `no row "${value}"`;
                }
                root.api.highlight(value);
                return "";
            },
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
                // The header is the first row.
                const row = content.api.rows()[content.state.offset + mouse.y - content.rect.y - 1];
                if (!row || mouse.y === content.rect.y) {
                    return false;
                }
                content.api.select(row.value, key);
                return true;
            },
            draw: (content) => {
                const theme = content.frame.theme;
                const columns = content.api.columns();
                const rows = content.api.rows();
                const { x, y, columns: room, rows: height } = content.rect;
                const widths = widthsOf(columns, room);
                const line = (cells) => columns
                    .map((column, index) => fit(cells[index] ?? "", widths[index] ?? 0, column.align ?? "left"))
                    .join(" ");
                text(content.frame, x, y, line(columns.map((column) => column.label)), mergeStyles(theme.heading, theme.muted), content.rect);
                const at = content.api.current();
                const chosen = content.state.value.get();
                const index = Math.max(0, content.api.index());
                const visible = Math.max(0, height - 1);
                const offset = scrollIntoView(content.state.offset, index, visible, rows.length);
                content.state.offset = offset;
                for (let row = 0; row < visible && offset + row < rows.length; row++) {
                    const item = rows[offset + row];
                    if (!item) {
                        continue;
                    }
                    const base = item.value === chosen ? theme.selected : NONE;
                    const style = item.value === at && content.focused ? mergeStyles(base, theme.highlight) : base;
                    const drawn = line(item.cells);
                    const padding = " ".repeat(Math.max(0, room - widthOf(drawn)));
                    text(content.frame, x, y + 1 + row, drawn + padding, style, content.rect);
                }
            },
        });
        return { Root, Content };
    },
});
export { Table };
