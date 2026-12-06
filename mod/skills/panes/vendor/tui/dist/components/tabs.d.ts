import { type ChangeDetails, type RootProps } from "../primitive/primitive.js";
import type { Key } from "../terminal/keys.js";
import type { ListboxItem } from "./listbox.js";
/** @experimental */
interface TabsProps extends RootProps {
    /** The tabs, drawn by `List` in a row. */
    items?: readonly ListboxItem[];
    /** The open tab's value, controlled. The first tab's when it's empty. */
    value?: string;
    defaultValue?: string;
    /** Reasons: `list-navigation`, `item-press` (a click) or `imperative`. */
    onValueChange?: (value: string, details: ChangeDetails) => void;
    /** Whether Left and Right wrap from the last tab to the first. True unless set. */
    loop?: boolean;
}
/**
 * A row of tabs, one open at a time. Left and Right open the one beside it, Home and End the
 * first and last; the view draws what `api.value()` says is open.
 * @experimental
 */
declare const Tabs: {
    Root: import("../primitive/primitive.js").RootFunction<{
        value: import("../primitive/primitive.js").Controllable<string>;
    }, {
        items: () => readonly ListboxItem[];
        value: () => string;
        /** Opens a tab. */
        open: (next: string, key?: Key | null) => boolean;
        /** What a key does to the tabs, as `List` does with it. True when it took the key. */
        move: (key: Key) => boolean;
    }, TabsProps>;
    List: import("../primitive/primitive.js").PartFunction<{
        value: import("../primitive/primitive.js").Controllable<string>;
    }, {
        items: () => readonly ListboxItem[];
        value: () => string;
        /** Opens a tab. */
        open: (next: string, key?: Key | null) => boolean;
        /** What a key does to the tabs, as `List` does with it. True when it took the key. */
        move: (key: Key) => boolean;
    }, TabsProps>;
};
export { Tabs, type TabsProps };
