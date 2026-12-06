import type { Frame } from "../app/frame.js";
import { type AgentChange, type AgentValue } from "../primitive/primitive.js";
/**
 * An app an agent drives: `runApp`'s or `createTestApp`'s.
 * @experimental
 */
interface AgentApp {
    frame: Frame;
    press: (shortcut: string) => void;
    type: (text: string) => void;
    screen: () => string[];
    settle: () => void;
}
/**
 * One component as an agent sees it.
 * @experimental
 */
interface AgentComponent {
    /** What a step's `ref` takes: its id. Stable while it's drawn every frame. */
    ref: string;
    /** The component, like `"listbox"`. */
    component: string;
    /** Its `label` prop, or "". */
    label: string;
    /** Its values, like `value` and `open`, and more it reports, like `placeholder`. */
    state: Record<string, AgentValue>;
    /** The items it takes, like a listbox's. */
    items: readonly {
        value: string;
        label: string;
    }[];
    /** The actions a step can run on it, besides `focus`, `press` and `type`. */
    actions: string[];
    /** Whether it has the keys. */
    focused: boolean;
}
/**
 * The app as an agent sees it: its components, and the screen as text.
 * @experimental
 */
interface AgentSnapshot {
    components: AgentComponent[];
    /** The screen, line by line, without trailing spaces. */
    screen: string[];
}
/**
 * One step for `act`: a component's ref or label, and an action with its arguments. Every
 * component takes `focus`, `press` with shortcuts like `"enter"`, and `type` with text; a step
 * with no ref presses or types into whatever has the keys.
 * @experimental
 */
interface AgentStep {
    ref: string;
    action: string;
    args: readonly string[];
}
/**
 * A step resolved to its component, for `allow` to decide.
 * @experimental
 */
interface AgentAction {
    ref: string;
    component: string;
    label: string;
    action: string;
    args: readonly string[];
}
/**
 * What `act` did: whether every step ran, the changes they made, and the app after.
 * @experimental
 */
interface AgentResult {
    ok: boolean;
    /** Why the step that failed didn't run, or "". Steps after it don't run. */
    error: string;
    /** The changes the steps made, as the components' change callbacks heard them. */
    changes: AgentChange[];
    snapshot: AgentSnapshot;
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
declare function createAgent(app: AgentApp, options?: {
    allow?: (action: AgentAction) => boolean;
}): {
    act: (input: {
        steps: readonly AgentStep[];
    }) => AgentResult;
    snapshot: () => AgentSnapshot;
};
/**
 * `snapshot` and `act` as tools for a model: names, descriptions and input schemas. Run a call
 * with the agent's method of the same name.
 * @experimental
 */
declare const agentTools: ({
    name: string;
    description: string;
    inputSchema: {
        type: string;
        properties: {
            steps?: undefined;
        };
        additionalProperties: boolean;
        required?: undefined;
    };
} | {
    name: string;
    description: string;
    inputSchema: {
        type: string;
        properties: {
            steps: {
                type: string;
                items: {
                    type: string;
                    properties: {
                        ref: {
                            type: string;
                        };
                        action: {
                            type: string;
                        };
                        args: {
                            type: string;
                            items: {
                                type: string;
                            };
                        };
                    };
                    required: string[];
                    additionalProperties: boolean;
                };
            };
        };
        required: string[];
        additionalProperties: boolean;
    };
})[];
export { type AgentAction, type AgentApp, type AgentChange, type AgentComponent, type AgentResult, type AgentSnapshot, type AgentStep, agentTools, createAgent, };
