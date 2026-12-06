import type { Rect } from "../cells/cells.js";
import type { StyleInput } from "../cells/style.js";
import type { Frame } from "../app/frame.js";
import type { Key } from "../terminal/keys.js";
/**
 * How a change was caused: a key, a paste, the program, or an agent through `tui/agent`.
 * @experimental
 */
type ChangeSource = "keyboard" | "mouse" | "paste" | "programmatic" | "agent";
/** A value an agent reads. @experimental */
type AgentValue = string | number | boolean | readonly string[];
/**
 * A change an agent's step made, as the component's change callback heard it.
 * @experimental
 */
interface AgentChange {
    /** The component's ref: its id. */
    ref: string;
    /** Which of its values: `value`, `open`, `highlighted`... */
    key: string;
    value: AgentValue;
}
/**
 * What a component tells an agent: its state, its items, and the actions it takes. An action
 * returns "" when it ran, or why it didn't.
 * @experimental
 */
interface AgentDescription {
    state: Record<string, AgentValue>;
    items: readonly {
        value: string;
        label: string;
    }[];
    actions: Record<string, (args: readonly string[]) => string>;
}
/** @internal A component drawn this frame, for `tui/agent`. */
interface AgentEntry {
    ref: string;
    component: string;
    label: string;
    secret: boolean;
    describe: () => AgentDescription;
}
/** @internal Runs `step` as the agent: its changes report the source `"agent"` and are listed. */
declare function runAsAgent(step: () => string): {
    error: string;
    changes: AgentChange[];
};
/**
 * What every change callback hears after the new value: why, how, and a way to stop it.
 * @experimental
 */
interface ChangeDetails {
    /** Why it changed: `list-navigation`, `item-press`, `escape-key`, `typing`, `paste`... */
    reason: string;
    /** How the user caused it. */
    source: ChangeSource;
    /** The key behind it, or null. */
    key: Key | null;
    /** Stops the change. A controlled value never changes without its owner anyway. */
    cancel: () => void;
    /** Whether `cancel()` was called. */
    readonly canceled: boolean;
}
/**
 * What a component's state and behaviors are given: its id, its props for this frame, and the
 * items drawn in its last frame.
 * @experimental
 */
interface PrimitiveContext<Props> {
    /** Its `id` prop, or its name. */
    id: string;
    /** The props it was drawn with last. */
    props: () => Props;
    /** The values of the items drawn in its last frame, in order. */
    items: () => readonly string[];
    /** An item's label, for typeahead; its value when it has none. */
    labelOf: (value: string) => string;
    /** Runs the `press` of the item drawn with `value`. False when there's none. */
    press: (value: string, key: Key | null) => boolean;
    /** Draws again. */
    redraw: () => void;
}
/**
 * One piece of public state: the prop's value when the prop is given, and what's stored when it
 * isn't. `set` calls the change callback first, and stores the value unless the prop controls it
 * or the callback cancels.
 * @experimental
 */
interface Controllable<T> {
    get: () => T;
    /** True when it changed. */
    set: (value: T, reason: string, key: Key | null) => boolean;
}
/**
 * The `value`, `defaultValue` and `onValueChange` contract, for one value of a component.
 * @experimental
 */
declare function controllable<Props, T extends AgentValue>(context: PrimitiveContext<Props>, name: string, read: (props: Props) => T | undefined, initial: T, notify: (props: Props, value: T, details: ChangeDetails) => void): Controllable<T>;
/**
 * A component as it's drawn, or one of its parts: where, in what style, and what it knows.
 * @experimental
 */
interface Part<State, Api, Props> {
    frame: Frame;
    rect: Rect;
    state: State;
    api: Api;
    props: Props;
    /** The style its part gives it now, as an id for `text`. */
    style: number;
    /** Whether it has the focus. */
    focused: boolean;
    /** Whether a part of the same component has it: an item of the list that has the focus. */
    focusWithin: boolean;
    /** An item's value, or "". */
    value: string;
    /** An item's label, or its value. */
    label: string;
    /** @internal */
    core: Core<Props>;
    /** @internal */
    trapped: boolean;
}
/** @experimental */
interface PartOptions<State, Api, Props> {
    /** Takes keys while focused; Tab moves the focus between such parts. */
    focusable?: boolean;
    /** Its keys: while it's focused, or while it's an open dialog. True when it handled one. */
    keys?: (key: Key, part: Part<State, Api, Props>) => boolean;
    /** Its style. */
    style?: (part: Part<State, Api, Props>) => StyleInput;
    /** Whether it's drawn. */
    present?: (part: Part<State, Api, Props>) => boolean;
    /** An item's action: Enter on it, or a click in an app with `mouse`. */
    press?: (part: Part<State, Api, Props>, key: Key | null) => void;
    /**
     * Its own mouse handling, in an app with `mouse`: a `mouse` key over it, after a click has given
     * it the focus. True when it took it.
     */
    mouse?: (key: Key, part: Part<State, Api, Props>) => boolean;
    /** While it's drawn, only parts inside it take keys: a dialog. */
    trap?: boolean;
    /** What it draws around its body, first: a border. Returns the rect left inside it. */
    decorate?: (part: Part<State, Api, Props>) => Rect;
    /** What it draws when it's given no body. */
    draw?: (part: Part<State, Api, Props>) => void;
}
/** @internal What a component keeps between frames, besides its state. */
interface Core<Props> {
    id: string;
    props: Props;
    frame: Frame;
    generation: number;
    drawn: string[];
    last: string[];
    labels: Map<string, string>;
    presses: Map<string, (key: Key | null) => void>;
}
/** @experimental */
interface RootProps {
    /** Tells two of the same component apart, and keeps each one's state. Agents call it by it. */
    id?: string;
    /** What it's called, for agents: `"Search"`, `"Files"`. */
    label?: string;
    /** What agents see of it: `"secret"` reads its values as `"[redacted]"`, `"hidden"` leaves it out. */
    agent?: "secret" | "hidden";
}
/** @experimental */
interface PartProps {
    /** An item's value. */
    value: string;
    /** An item's label, for typeahead; its value when empty. */
    label: string;
}
/**
 * A part, as a function to draw it with: inside its component, in a rect, with a body that draws
 * inside it instead of its own drawing, and as an item when given `item`.
 * @experimental
 */
type PartFunction<State, Api, Props> = (parent: Part<State, Api, Props>, rect: Rect, body?: ((part: Part<State, Api, Props>) => void) | null, item?: PartProps) => void;
/**
 * Draws a component and keeps its state while it's drawn every frame. A component left out of
 * one frame starts over the next time it's drawn.
 * @experimental
 */
type RootFunction<State, Api, Props> = (frame: Frame, props: Props, body: (root: Part<State, Api, Props>) => void) => void;
/**
 * Puts one component's state, behaviors and slots together, with no styles of its own. It
 * returns the component: `Root` and the parts the `slots` name, each a function to draw it with.
 * @experimental
 */
declare function definePrimitive<State, Api, Props extends RootProps, Parts>(definition: {
    name: string;
    state: (context: PrimitiveContext<Props>) => State;
    api: (context: PrimitiveContext<Props>, state: State) => Api;
    /** Keys for the whole component, after its focused part's. */
    keys?: (key: Key, part: Part<State, Api, Props>) => boolean;
    /** What it tells an agent, read from it as it was last drawn. */
    agent?: (root: Part<State, Api, Props>) => AgentDescription;
    slots: (slot: (name: string, options: PartOptions<State, Api, Props>) => PartFunction<State, Api, Props>, Root: RootFunction<State, Api, Props>) => Parts;
}): Parts;
export { type AgentChange, type AgentDescription, type AgentEntry, type AgentValue, runAsAgent, type ChangeDetails, type ChangeSource, type Controllable, controllable, definePrimitive, type Part, type PartFunction, type PartOptions, type PartProps, type PrimitiveContext, type RootFunction, type RootProps, };
