import type { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { modernParams } from "@lasso/protocol"
import assert from "node:assert/strict"

export async function relayRequests(
  transport: StdioClientTransport,
  notify: (method: string) => void,
) {
  let id = 0
  await transport.start()
  async function send(method: string, params: Record<string, unknown>) {
    const reply = Promise.withResolvers<{
      error?: { code: number }
      result?: Record<string, unknown>
    }>()
    transport.onmessage = (message) => {
      if ("method" in message) notify(message.method)
      else if (message.id === id) reply.resolve(message)
    }
    transport.onclose = () => reply.reject(new Error("relay closed"))
    await transport.send({ jsonrpc: "2.0", id: ++id, method, params })
    return reply.promise
  }
  return send
}

// The SDK client speaks initialize only. Use its line transport to drive the
// same sequence as omp, including the rejected probe on the same process.
export async function ompClient(transport: StdioClientTransport, notify: (method: string) => void) {
  const clientInfo = { name: "omp", version: "1" }
  const send = await relayRequests(transport, notify)
  const probe = await send("initialize", {
    protocolVersion: "2025-11-25",
    clientInfo,
    capabilities: {},
  })
  assert.equal(probe.error?.code, -32601)
  async function call(method: string, params = {}) {
    const { result } = await send(method, modernParams(params, clientInfo))
    assert.ok(result && result.resultType === "complete", method)
    return result
  }
  return { call, send }
}
