import assert from "node:assert/strict"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { history, status, turn } from "./session.ts"

// Read exactly the relay command and token that Connect provisioned. The SDK
// stands in for Claude Code, not for the relay, its HTTP stream or its tools.
const config = await Bun.file(".mcp.json").json()
const entry = config.mcpServers["lasso-chat"]
const client = new Client({ name: "journey", version: "1" })
const transport = new StdioClientTransport({
  command: entry.command,
  args: entry.args ?? [],
  env: { ...entry.env, HC_TERMINAL_ID: process.env.HC_TERMINAL_ID },
})
client.fallbackNotificationHandler = async ({ method, params }) => {
  if (method !== "notifications/claude/channel") return
  const { content, meta } = params as unknown as { content: string; meta: Record<string, string> }
  if (meta.event === "external" && meta.origin === "mcp-events") {
    status("working")
    turn(content, "Received external event")
    return
  }
  if (meta.event !== "message") return
  status("working")
  assert.equal(meta.is_owner, "true")
  assert.equal(meta.thread_id, undefined)
  const reply_token = meta.reply_token
  if (content.startsWith("ASK: ")) {
    // Filed through the relay's own ask tool, as Claude Code would.
    const asked = await client.callTool({
      name: "ask",
      arguments: {
        question: content.slice(5),
        why: "The journey needs a decision.",
        options: [
          { id: "alpha", label: "Alpha" },
          { id: "beta", label: "Beta" },
        ],
      },
    })
    assert.ok(!asked.isError)
    const [out] = asked.content as Array<{ text: string }>
    const text = `Asked ${(JSON.parse(out!.text) as { ask_id: string }).ask_id}`
    const reply = await client.callTool({ name: "reply", arguments: { reply_token, text } })
    assert.ok(!reply.isError)
    status("idle")
    return
  }
  const result = await client.callTool({ name: "history_read", arguments: { reply_token } })
  assert.ok(!result.isError)
  const [block] = result.content as Array<{ text: string }>
  const { messages } = JSON.parse(block!.text) as {
    messages: Array<{ role: string; text: string }>
  }
  const people = messages.filter((one) => one.role === "person")
  // Require both sources of continuity: local transcript and server history.
  assert.deepEqual(
    people.map((one) => one.text),
    [...history, content],
  )
  const text = history.length ? `After ${history[0]}: ${content}` : `Received: ${content}`
  const reply = await client.callTool({ name: "reply", arguments: { reply_token, text } })
  assert.ok(!reply.isError)
  turn(content, text)
}
await client.connect(transport)
await client.listTools()
status("idle")
