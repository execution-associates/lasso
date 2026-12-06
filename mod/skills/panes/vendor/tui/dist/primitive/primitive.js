// The changes the agent's current step makes, while it runs one.
let agentChanges = null;
/** @internal Runs `step` as the agent: its changes report the source `"agent"` and are listed. */
function runAsAgent(step) {
    const changes = [];
    agentChanges = changes;
    try {
        return { error: step(), changes };
    }
    finally {
        agentChanges = null;
    }
}
function createChangeDetails(reason, key) {
    const source = agentChanges !== null
        ? "agent"
        : key === null
            ? "programmatic"
            : key.name === "paste"
                ? "paste"
                : key.name === "mouse"
                    ? "mouse"
                    : "keyboard";
    const details = {
        reason,
        source,
        key,
        canceled: false,
        cancel: () => {
            details.canceled = true;
        },
    };
    return details;
}
/**
 * The `value`, `defaultValue` and `onValueChange` contract, for one value of a component.
 * @experimental
 */
function controllable(context, name, read, initial, notify) {
    let stored = initial;
    function get() {
        const given = read(context.props());
        return given === undefined ? stored : given;
    }
    function set(value, reason, key) {
        const details = createChangeDetails(reason, key);
        notify(context.props(), value, details);
        if (details.canceled) {
            return false;
        }
        if (read(context.props()) === undefined) {
            stored = value;
        }
        agentChanges?.push({ ref: context.id, key: name, value });
        context.redraw();
        return true;
    }
    return { get, set };
}
const NO_ITEM = { value: "", label: "" };
/**
 * Puts one component's state, behaviors and slots together, with no styles of its own. It
 * returns the component: `Root` and the parts the `slots` name, each a function to draw it with.
 * @experimental
 */
function definePrimitive(definition) {
    const instances = new Map();
    function create(id, frame, props) {
        const core = {
            id,
            props,
            frame,
            generation: frame.generation,
            drawn: [],
            last: [],
            labels: new Map(),
            presses: new Map(),
        };
        const context = {
            id,
            props: () => core.props,
            items: () => core.last,
            labelOf: (value) => core.labels.get(value) ?? value,
            press: (value, key) => {
                const press = core.presses.get(value);
                if (!press) {
                    return false;
                }
                press(key);
                return true;
            },
            redraw: () => core.frame.redraw(),
        };
        const state = definition.state(context);
        const api = definition.api(context, state);
        const instance = { core, state, api };
        return instance;
    }
    function Root(frame, props, body) {
        const base = props.id ?? definition.name;
        let id = base;
        for (let count = 2; frame.seen.has(id); count++) {
            id = `${base}#${count}`;
        }
        frame.seen.add(id);
        const key = `${frame.serial}/${id}`;
        let instance = instances.get(key);
        // Not drawn in the last frame: it starts over.
        if (!instance || instance.core.generation < frame.generation - 1) {
            instance = create(id, frame, props);
            instances.set(key, instance);
        }
        const { core } = instance;
        core.props = props;
        core.frame = frame;
        core.generation = frame.generation;
        core.last = core.drawn;
        core.drawn = [];
        core.presses.clear();
        const root = {
            frame,
            rect: frame.rect,
            state: instance.state,
            api: instance.api,
            props,
            style: 0,
            focused: false,
            focusWithin: frame.focused.startsWith(`${id}/`),
            value: "",
            label: "",
            core,
            trapped: frame.trapDepth > 0,
        };
        const agent = definition.agent;
        if (agent && props.agent !== "hidden") {
            frame.agents.push({
                ref: id,
                component: definition.name,
                label: props.label ?? "",
                secret: props.agent === "secret",
                describe: () => agent(root),
            });
        }
        body(root);
    }
    function part(name, options) {
        const draw = (parent, rect, body = null, item = NO_ITEM) => {
            const { frame, core } = parent;
            const focusId = `${core.id}/${name}`;
            const trapped = parent.trapped || options.trap === true;
            const current = {
                frame,
                rect,
                state: parent.state,
                api: parent.api,
                props: parent.props,
                style: 0,
                focused: options.focusable === true && frame.focused === focusId,
                focusWithin: parent.focusWithin,
                value: item.value,
                label: item.label || item.value,
                core,
                trapped,
            };
            if (options.present && !options.present(current)) {
                return;
            }
            if (options.style) {
                current.style = frame.styles.style(options.style(current));
            }
            if (item.value) {
                core.drawn.push(item.value);
                core.labels.set(item.value, current.label);
                const press = options.press;
                if (press) {
                    core.presses.set(item.value, (key) => press(current, key));
                }
            }
            const own = options.keys;
            const root = definition.keys;
            const keys = (key) => (own ? own(key, current) : false) || (root ? root(key, current) : false);
            if (options.focusable) {
                frame.focusables.push({ id: focusId, trapped, keys });
            }
            if (options.trap) {
                frame.trapDepth++;
                frame.traps.push(keys);
            }
            const owner = frame.owner;
            if (frame.mouse) {
                const press = item.value ? options.press : undefined;
                const mouse = options.mouse;
                const region = options.focusable ? focusId : owner;
                if (region || press || mouse) {
                    frame.regions.push({
                        rect,
                        owner: region,
                        trapped,
                        press: press ? (key) => press(current, key) : null,
                        mouse: mouse ? (key) => mouse(key, current) : null,
                    });
                }
            }
            if (options.focusable) {
                frame.owner = focusId;
            }
            if (options.decorate) {
                current.rect = options.decorate(current);
            }
            if (body) {
                body(current);
            }
            else if (options.draw) {
                options.draw(current);
            }
            frame.owner = owner;
            if (options.trap) {
                frame.trapDepth--;
            }
        };
        return draw;
    }
    return definition.slots(part, Root);
}
export { runAsAgent, controllable, definePrimitive, };
