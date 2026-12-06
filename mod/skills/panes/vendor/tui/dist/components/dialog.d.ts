import { type ChangeDetails, type RootProps } from "../primitive/primitive.js";
/** @experimental */
interface DialogProps extends RootProps {
    /** Whether it's open, controlled. */
    open?: boolean;
    defaultOpen?: boolean;
    /** Reasons: `escape-key` or `imperative`. */
    onOpenChange?: (open: boolean, details: ChangeDetails) => void;
    /** Drawn in its border. */
    title?: string;
    /** Whether Escape closes it. True unless set. */
    dismissible?: boolean;
}
/**
 * A box over everything else. While it's open, Tab moves only between its own parts, keys reach
 * nothing behind it, and Escape closes it.
 * @experimental
 */
declare const Dialog: {
    Root: import("../primitive/primitive.js").RootFunction<{
        open: import("../primitive/primitive.js").Controllable<boolean>;
    }, {
        open: () => boolean;
        close: () => boolean;
    }, DialogProps>;
    Content: import("../primitive/primitive.js").PartFunction<{
        open: import("../primitive/primitive.js").Controllable<boolean>;
    }, {
        open: () => boolean;
        close: () => boolean;
    }, DialogProps>;
};
export { Dialog, type DialogProps };
