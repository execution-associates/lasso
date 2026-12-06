import { paint } from "../app/frame.js";
import { drawBox } from "../draw/box.js";
import { controllable, definePrimitive, } from "../primitive/primitive.js";
/**
 * A box over everything else. While it's open, Tab moves only between its own parts, keys reach
 * nothing behind it, and Escape closes it.
 * @experimental
 */
const Dialog = definePrimitive({
    name: "dialog",
    state: (context) => ({
        open: controllable(context, "open", (props) => props.open, context.props().defaultOpen ?? false, (props, open, details) => props.onOpenChange?.(open, details)),
    }),
    api: (_context, state) => ({
        open: () => state.open.set(true, "imperative", null),
        close: () => state.open.set(false, "imperative", null),
    }),
    agent: (root) => ({
        state: { open: root.state.open.get(), title: root.props.title ?? "" },
        items: [],
        actions: {
            open: () => {
                root.api.open();
                return "";
            },
            close: () => {
                root.api.close();
                return "";
            },
        },
    }),
    slots: (slot, Root) => {
        const Content = slot("content", {
            trap: true,
            present: (content) => content.state.open.get(),
            keys: (key, content) => {
                if (key.name === "escape" && content.props.dismissible !== false) {
                    content.state.open.set(false, "escape-key", key);
                    return true;
                }
                return false;
            },
            decorate: (content) => {
                paint(content.frame, content.rect, content.style);
                return drawBox(content.frame.cells, content.rect, {
                    title: content.props.title ?? "",
                    style: content.frame.styles.style(content.frame.theme.border),
                    titleStyle: content.frame.styles.style(content.frame.theme.heading),
                });
            },
        });
        return { Root, Content };
    },
});
export { Dialog };
