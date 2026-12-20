export {}
// A stdio MCP server for the gateway's tests: newline-delimited JSON-RPC on
// stdin and stdout, as `python server.py --transport stdio` and npx servers speak it.
const tools = [
  { name: "env", description: "Read an environment variable", inputSchema: { type: "object" } },
  { name: "pid", description: "This process's id", inputSchema: { type: "object" } },
  { name: "crash", description: "Exit at once", inputSchema: { type: "object" } },
  { name: "slow", description: "Answer after progress", inputSchema: { type: "object" } },
]
const send = (message: unknown) => process.stdout.write(JSON.stringify(message) + "\n")
if (process.env.STDIO_FIXTURE_FAIL) {
  console.error(`refusing to start with ${process.env.STDIO_FIXTURE_FAIL}`)
  process.exit(3)
}
// Noise on stdout before the session must not break it.
process.stdout.write("starting up\n")
console.error("ready on stdio")
let buffer = ""
for await (const chunk of Bun.stdin.stream()) {
  buffer += new TextDecoder().decode(chunk)
  for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
    const line = buffer.slice(0, end)
    buffer = buffer.slice(end + 1)
    if (!line.trim()) continue
    const msg = JSON.parse(line)
    if (msg.id === undefined) continue
    const reply = (result: unknown) => send({ jsonrpc: "2.0", id: msg.id, result })
    if (msg.method === "initialize")
      reply({
        protocolVersion: "2025-06-18",
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: "stdio-fixture", version: "1" },
        instructions: "a fixture",
      })
    else if (msg.method === "tools/list") reply({ tools })
    else if (msg.method === "tools/call") {
      const name = msg.params.name
      const args = msg.params.arguments ?? {}
      const text = (value: string) => reply({ content: [{ type: "text", text: value }] })
      if (name === "env") text(process.env[args.name] ?? "<unset>")
      else if (name === "pid") text(`${process.pid} ${process.cwd()}`)
      else if (name === "crash") process.exit(1)
      else if (name === "slow") {
        send({
          jsonrpc: "2.0",
          method: "notifications/progress",
          params: { progressToken: msg.params._meta?.progressToken, progress: 1, total: 2 },
        })
        setTimeout(() => text("done"), args.ms ?? 50)
      } else send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "Unknown tool" } })
    } else
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } })
  }
}
