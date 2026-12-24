import { mcpHeaders, modernParams } from "@throne/protocol"
import { serveMcp, type Tools } from "../src/mcp.ts"

interface Message {
  jsonrpc?: string
  id: number | string
  method: string
  params?: Record<string, unknown>
}

export function mcpRequest(
  url: string,
  { id, method, params = {} }: Message,
  authorization?: string,
) {
  const headers = mcpHeaders(method, params)
  if (authorization) headers.set("authorization", authorization)
  return new Request(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: modernParams(params, { name: "throne-test", version: "1" }),
    }),
  })
}

export async function handleRpc(message: Message, tools: Tools) {
  const response = await serveMcp(mcpRequest("http://localhost/mcp", message), tools)
  return response.json()
}
