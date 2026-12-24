// An MCP server with ordinary tools, reached by Throne's stdio gateway: what
// its calls leave in the log is the log journey's.
import { createInterface } from "node:readline"
const tool = (name: string) => ({
  name,
  description: name,
  inputSchema: { type: "object", properties: { query: { type: "string" } } },
})
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) continue
  const answer = (fields: object) => console.log(JSON.stringify({ jsonrpc: "2.0", id, ...fields }))
  const result = (fields: object) =>
    answer({ result: { resultType: "complete", ttlMs: 60000, cacheScope: "private", ...fields } })
  if (method === "server/discover")
    result({ supportedVersions: ["2026-07-28"], capabilities: { tools: {} } })
  else if (method === "tools/list") result({ tools: [tool("find_tree"), tool("secret_get")] })
  else if (method === "tools/call")
    result({
      content: [
        {
          type: "text",
          text: JSON.stringify({ [params.name]: `${params.arguments.query} grows here` }),
        },
      ],
    })
  else answer({ error: { code: -32601, message: "Method not found" } })
}
