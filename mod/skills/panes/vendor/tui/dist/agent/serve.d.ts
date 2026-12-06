import { type AgentAction, type AgentApp, type AgentStep } from "./agent.js";
/** What the app answers a request with: a tool's result, as JSON. */
type Handler = (tool: string, steps: AgentStep[]) => string;
/**
 * Takes requests from `yourapp mcp` on a socket only this user can open, while the app runs.
 * Returns a function that stops.
 * @internal
 */
declare function listenForAgents(name: string, handle: Handler): () => void;
/**
 * `yourapp mcp`: an MCP server on stdin and stdout whose tools drive the app running in a
 * terminal. It never takes the terminal itself.
 * @internal
 */
declare function serveMcp(name: string): void;
/** @experimental */
interface AgentServerOptions {
    /** The app's command: `name mcp` is its MCP server. */
    name: string;
    /** Decides each step an agent asks for, before it runs. */
    allow: (action: AgentAction) => boolean;
}
/**
 * Lets AI agents use an app, given to `runApp` as its `agent`: `yourapp mcp` serves an MCP server
 * whose `snapshot` and `act` drive the app running in a terminal.
 * @experimental
 */
declare function agentServer(options: AgentServerOptions): {
    serve: () => boolean;
    listen: (app: AgentApp) => void;
};
export { agentServer, type AgentServerOptions, listenForAgents, serveMcp };
