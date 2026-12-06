import { runAsAgent, } from "../primitive/primitive.js";
const REDACTED = "[redacted]";
const BUILT_IN = ["focus", "press", "type"];
function redact(state) {
    const out = {};
    for (const name of Object.keys(state)) {
        out[name] = REDACTED;
    }
    return out;
}
function describe(entry, focused) {
    const description = entry.describe();
    return {
        ref: entry.ref,
        component: entry.component,
        label: entry.label,
        state: entry.secret ? redact(description.state) : description.state,
        items: entry.secret ? [] : description.items,
        actions: Object.keys(description.actions),
        focused: entry.ref === focused,
    };
}
/**
 * The app's components for an AI agent, as two methods that are also its tools, with the same
 * names, input and output as `agentTools`: `snapshot` lists what's drawn with its state, and
 * `act` runs steps through each component's own actions or its keys. Every change reports the
 * source `"agent"` to the component's change callback, so the app can tell, and `allow` can
 * refuse a step before it runs. Components drawn with `agent: "hidden"` aren't listed, and the
 * values of ones with `agent: "secret"` read `"[redacted]"`.
 *
 * @example
 * const agent = createAgent(app)
 * agent.snapshot().components // [{ ref: "files", component: "listbox", state: { value: "" }, ... }]
 * agent.act({ steps: [{ ref: "files", action: "select", args: ["README.md"] }] })
 * @experimental
 */
function createAgent(app, options = {}) {
    function entries() {
        app.settle();
        return app.frame.agents;
    }
    function focusedRef() {
        const focused = app.frame.focused;
        const slash = focused.lastIndexOf("/");
        return slash < 0 ? "" : focused.slice(0, slash);
    }
    function snapshot() {
        const list = entries();
        const focused = focusedRef();
        return {
            components: list.map((entry) => describe(entry, focused)),
            screen: app.screen(),
        };
    }
    function find(ref) {
        const list = entries();
        return (list.find((entry) => entry.ref === ref) ?? list.find((entry) => entry.label === ref) ?? null);
    }
    function focus(entry) {
        const target = app.frame.focusables.find((item) => item.id.startsWith(`${entry.ref}/`));
        if (!target) {
            return `${entry.ref} takes no keys`;
        }
        app.frame.focused = target.id;
        app.frame.redraw();
        app.settle();
        return "";
    }
    function keys(step) {
        if (step.action === "press") {
            for (const shortcut of step.args) {
                app.press(shortcut);
            }
            return "";
        }
        if (step.action === "type") {
            app.type(step.args.join(""));
            return "";
        }
        return `"${step.action}" needs a ref`;
    }
    function run(step) {
        if (!step.ref) {
            const allowed = options.allow?.({
                ref: "",
                component: "",
                label: "",
                action: step.action,
                args: step.args,
            }) ?? true;
            return allowed ? keys(step) : "refused";
        }
        const entry = find(step.ref);
        if (!entry) {
            return `no component "${step.ref}"`;
        }
        const action = {
            ref: entry.ref,
            component: entry.component,
            label: entry.label,
            action: step.action,
            args: step.args,
        };
        if (options.allow && !options.allow(action)) {
            return "refused";
        }
        if (BUILT_IN.includes(step.action)) {
            const focused = focus(entry);
            return focused || step.action === "focus" ? focused : keys(step);
        }
        const actions = entry.describe().actions;
        const call = actions[step.action];
        if (!call) {
            return `${entry.component} has no action "${step.action}"; it has ${[...Object.keys(actions), ...BUILT_IN].join(", ")}`;
        }
        const error = call(step.args);
        app.settle();
        return error;
    }
    function act(input) {
        const changes = [];
        let error = "";
        for (const step of input.steps) {
            const result = runAsAgent(() => run(step));
            for (const change of result.changes) {
                const entry = find(change.ref);
                changes.push(entry?.secret ? { ref: change.ref, key: change.key, value: REDACTED } : change);
            }
            if (result.error) {
                error = `${step.ref || "keys"} ${step.action}: ${result.error}`;
                break;
            }
        }
        return { ok: error === "", error, changes, snapshot: snapshot() };
    }
    return { act, snapshot };
}
/**
 * `snapshot` and `act` as tools for a model: names, descriptions and input schemas. Run a call
 * with the agent's method of the same name.
 * @experimental
 */
const agentTools = [
    {
        name: "snapshot",
        description: "Lists the terminal app's components with their state, items and actions, and the screen as text.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
        name: "act",
        description: "Runs steps in order, each on a component by its ref or label: one of its actions, or focus, press (shortcuts like enter, down, ctrl+k) or type (text). A step with no ref presses or types into whatever has the keys. Stops at the first step that fails, and returns the changes and a new snapshot.",
        inputSchema: {
            type: "object",
            properties: {
                steps: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: {
                            ref: { type: "string" },
                            action: { type: "string" },
                            args: { type: "array", items: { type: "string" } },
                        },
                        required: ["ref", "action", "args"],
                        additionalProperties: false,
                    },
                },
            },
            required: ["steps"],
            additionalProperties: false,
        },
    },
];
export { agentTools, createAgent, };
