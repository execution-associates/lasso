import { chmodSync, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentTools, createAgent, } from "./agent.js";
// Each person's apps, each in a directory only they can open.
function directoryOf(name) {
    const uid = process.getuid?.() ?? 0;
    const root = join(tmpdir(), `tui-agent-${uid}`);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    chmodSync(root, 0o700);
    const directory = join(root, name.replace(/[^a-zA-Z0-9._-]/g, "_"));
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
    return directory;
}
// scriptc builds a TextDecoder as a dynamic object; outside `lines`, it stays off the hot path.
function createDecoder() {
    return new TextDecoder();
}
/** One request a line, one answer a line. Chunks arrive as bytes, and a character can span two. */
function lines(onLine) {
    const decoder = createDecoder();
    let buffer = "";
    return (chunk) => {
        buffer += decoder.decode(chunk, { stream: true });
        let end = buffer.indexOf("\n");
        while (end >= 0) {
            const line = buffer.slice(0, end).trim();
            buffer = buffer.slice(end + 1);
            if (line) {
                onLine(line);
            }
            end = buffer.indexOf("\n");
        }
    };
}
function parseJson(source) {
    return JSON.parse(source);
}
function objectOf(value) {
    return value !== null && value !== undefined && typeof value === "object" && !Array.isArray(value)
        ? value
        : null;
}
function stringOf(value) {
    return typeof value === "string" ? value : "";
}
function textOf(value) {
    return typeof value === "string" ? value : JSON.stringify(value);
}
function stepOf(value) {
    const step = objectOf(value);
    if (!step) {
        return { ref: "", action: "", args: [] };
    }
    const args = step.args;
    return {
        ref: stringOf(step.ref),
        action: stringOf(step.action),
        args: Array.isArray(args) ? args.map((arg) => textOf(arg)) : [],
    };
}
function stepsOf(input) {
    const steps = objectOf(input)?.steps;
    return Array.isArray(steps) ? steps.map((step) => stepOf(step)) : [];
}
/**
 * Takes requests from `yourapp mcp` on a socket only this user can open, while the app runs.
 * Returns a function that stops.
 * @internal
 */
function listenForAgents(name, handle) {
    const path = join(directoryOf(name), `${process.pid}.sock`);
    try {
        unlinkSync(path);
    }
    catch {
        // Nothing was there.
    }
    const server = createServer((socket) => {
        socket.on("data", lines((line) => {
            let request = null;
            try {
                request = parseJson(line);
            }
            catch {
                socket.write(`${JSON.stringify({ error: "not JSON" })}\n`);
                return;
            }
            const asked = objectOf(request);
            socket.write(`${handle(stringOf(asked?.tool), stepsOf(asked?.input))}\n`);
        }));
    });
    server.listen(path, () => chmodSync(path, 0o600));
    function stop() {
        server.close();
        try {
            unlinkSync(path);
        }
        catch {
            // Already gone.
        }
    }
    process.on("exit", stop);
    return stop;
}
/** Asks the newest running instance, and clears out the sockets of ones that quit. */
function ask(name, request) {
    const directory = directoryOf(name);
    const sockets = readdirSync(directory)
        .filter((file) => file.endsWith(".sock"))
        .map((file) => join(directory, file))
        .toSorted((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    return new Promise((resolve) => {
        function next(index) {
            const path = sockets[index];
            if (!path) {
                resolve("");
                return;
            }
            const socket = createConnection(path);
            let answered = false;
            socket.on("data", lines((line) => {
                answered = true;
                socket.end();
                resolve(line);
            }));
            socket.on("error", () => {
                if (!answered) {
                    try {
                        unlinkSync(path);
                    }
                    catch {
                        // Already gone.
                    }
                    next(index + 1);
                }
            });
            socket.write(`${request}\n`);
        }
        next(0);
    });
}
// The tools capability, which has no options to give.
const noOptions = {};
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const annotations = {
    snapshot: { readOnlyHint: true, destructiveHint: false },
    act: { readOnlyHint: false, destructiveHint: true },
};
function send(message) {
    process.stdout.write(`${message}\n`);
}
function reply(id, result) {
    send(`{"jsonrpc":"2.0","id":${JSON.stringify(id)},"result":${result}}`);
}
function fail(id, code, message) {
    send(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }));
}
function text(content, isError) {
    return JSON.stringify({ content: [{ type: "text", text: content }], isError });
}
/**
 * `yourapp mcp`: an MCP server on stdin and stdout whose tools drive the app running in a
 * terminal. It never takes the terminal itself.
 * @internal
 */
function serveMcp(name) {
    async function call(id, tool, input) {
        if (tool !== "snapshot" && tool !== "act") {
            fail(id, -32602, `no tool "${tool}"`);
            return;
        }
        const answer = await ask(name, JSON.stringify({ tool, input }));
        if (!answer) {
            reply(id, text(`${name} isn't running. Start it in a terminal, then call ${tool} again.`, true));
            return;
        }
        reply(id, text(answer, false));
    }
    const read = lines((line) => {
        let parsed = null;
        try {
            parsed = parseJson(line);
        }
        catch {
            fail(null, -32700, "not JSON");
            return;
        }
        const message = objectOf(parsed);
        if (!message || message.method === undefined) {
            return;
        }
        const method = stringOf(message.method);
        const id = message.id ?? null;
        const params = objectOf(message.params);
        if (id === null) {
            // A notification, like `notifications/initialized`: nothing to answer.
            return;
        }
        if (method === "initialize") {
            const asked = stringOf(params?.protocolVersion);
            // The client's version when it's one this speaks, else the newest.
            const version = PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0];
            reply(id, JSON.stringify({
                protocolVersion: version,
                capabilities: { tools: noOptions },
                serverInfo: { name, title: name, version: "0.0.0" },
                instructions: `Drives ${name}, a terminal app running on this computer, through its components. Call snapshot to see it, and act to use it.`,
            }));
        }
        else if (method === "ping") {
            reply(id, "{}");
        }
        else if (method === "tools/list") {
            const tools = agentTools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                inputSchema: tool.inputSchema,
                annotations: annotations[tool.name],
            }));
            reply(id, JSON.stringify({ tools }));
        }
        else if (method === "tools/call") {
            void call(id, stringOf(params?.name), params?.arguments);
        }
        else {
            fail(id, -32601, `no method "${method}"`);
        }
    });
    process.stdin.on("data", read);
}
/**
 * Lets AI agents use an app, given to `runApp` as its `agent`: `yourapp mcp` serves an MCP server
 * whose `snapshot` and `act` drive the app running in a terminal.
 * @experimental
 */
function agentServer(options) {
    return {
        serve: () => {
            if (process.argv[2] !== "mcp") {
                return false;
            }
            serveMcp(options.name);
            return true;
        },
        listen: (app) => {
            const driver = createAgent(app, { allow: options.allow });
            listenForAgents(options.name, (tool, steps) => JSON.stringify(tool === "act" ? driver.act({ steps }) : driver.snapshot()));
        },
    };
}
export { agentServer, listenForAgents, serveMcp };
