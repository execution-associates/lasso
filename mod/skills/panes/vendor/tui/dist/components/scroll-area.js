import { text } from "../app/frame.js";
import { scrollByKey } from "../behaviors/scroll.js";
import { controllable, definePrimitive, } from "../primitive/primitive.js";
/**
 * Content taller than its view. The arrows scroll by a row, the page keys and Space by a page,
 * Home and End to either end. A bar on the right shows where the view is.
 * @experimental
 */
const ScrollArea = definePrimitive({
    name: "scroll-area",
    state: (context) => ({
        offset: controllable(context, "offset", (props) => props.offset, context.props().defaultOffset ?? 0, (props, offset, details) => props.onOffsetChange?.(offset, details)),
        /** How many rows were in view when it was last drawn. */
        rows: 0,
        /** At the end, with `stickToEnd`: the offset is the end's, however many rows there are. */
        sticking: true,
    }),
    api: (context, state) => {
        function total() {
            const props = context.props();
            return props.total ?? props.lines?.length ?? 0;
        }
        function most() {
            return Math.max(0, total() - state.rows);
        }
        /** The first row in view. */
        function current() {
            return context.props().stickToEnd && state.sticking
                ? most()
                : Math.min(state.offset.get(), most());
        }
        function scrollTo(offset, key) {
            const before = current();
            const next = Math.max(0, Math.min(most(), offset));
            if (next !== state.offset.get() &&
                !state.offset.set(next, key ? "keyboard" : "imperative", key)) {
                return false;
            }
            state.sticking = next >= most();
            return next !== before;
        }
        return {
            total,
            offset: current,
            /** Scrolls so `offset` is the first row in view. */
            scrollTo: (offset) => scrollTo(offset, null),
            /** Scrolls to the end: the newest line of a log. */
            scrollToEnd: () => scrollTo(total(), null),
            /** Scrolls to the start: the first row. */
            scrollToStart: () => scrollTo(0, null),
            /** Whether the first row is in view. */
            isAtStart: () => current() === 0,
            /** Whether the last row is in view. */
            isAtEnd: () => current() >= most(),
            /** What a key does to the view, as `Viewport` does with it. True when it scrolled. */
            scroll: (key) => {
                const next = scrollByKey(current(), key, state.rows, total());
                return next !== null && scrollTo(next, key);
            },
        };
    },
    agent: (root) => ({
        state: { offset: root.api.offset(), rows: root.state.rows, total: root.api.total() },
        items: [],
        actions: {
            scrollTo: (args) => {
                const offset = Number(args[0]);
                if (!Number.isFinite(offset)) {
                    return `"${args[0] ?? ""}" isn't a row`;
                }
                root.api.scrollTo(offset);
                return "";
            },
            scrollToEnd: () => {
                root.api.scrollToEnd();
                return "";
            },
        },
    }),
    slots: (slot, Root) => {
        const Viewport = slot("viewport", {
            focusable: true,
            keys: (key, viewport) => viewport.api.scroll(key),
            decorate: (viewport) => {
                const { rect } = viewport;
                const total = viewport.api.total();
                viewport.state.rows = rect.rows;
                if (total <= rect.rows || rect.columns < 2) {
                    return rect;
                }
                const most = total - rect.rows;
                const offset = viewport.api.offset();
                // The bar: a track, and a thumb as tall as the share in view.
                const thumb = Math.max(1, Math.round((rect.rows * rect.rows) / total));
                const top = Math.round(((rect.rows - thumb) * offset) / most);
                const x = rect.x + rect.columns - 1;
                const track = viewport.frame.styles.style(viewport.frame.theme.muted);
                for (let row = 0; row < rect.rows; row++) {
                    const inThumb = row >= top && row < top + thumb;
                    text(viewport.frame, x, rect.y + row, inThumb ? "┃" : "│", inThumb ? 0 : track, rect);
                }
                return { x: rect.x, y: rect.y, columns: rect.columns - 1, rows: rect.rows };
            },
            draw: (viewport) => {
                const lines = viewport.props.lines ?? [];
                const offset = viewport.api.offset();
                const { x, y, rows } = viewport.rect;
                for (let row = 0; row < rows && offset + row < lines.length; row++) {
                    text(viewport.frame, x, y + row, lines[offset + row], viewport.style, viewport.rect);
                }
            },
        });
        return { Root, Viewport };
    },
});
export { ScrollArea };
