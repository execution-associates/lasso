import { bounded, limit, type SandboxResult, type FromWorker } from "./codemode-messages.ts"
import type { GatewayCodeMode } from "@throne/protocol"
import type { Gateway } from "./catalog.ts"
import type { Caller } from "./registry.ts"
import { object, type Fields, RpcError } from "./protocol.ts"

export function active(mode: GatewayCodeMode, query: string | null) {
  return (
    mode === "enforced" ||
    (mode === "default_on" && query !== "off") ||
    (mode === "opt_in" && query === "search_and_execute")
  )
}
const search = "portal_codemode_search",
  execute = "portal_codemode_execute"
const inputSchema = {
  type: "object",
  properties: { code: { type: "string" } },
  required: ["code"],
  additionalProperties: false,
}
export const codeTools = [
  {
    name: search,
    inputSchema,
    description:
      'Searches available tools by running JavaScript in a sandbox. Use codemode.tools() for a compact list (name, server and first description line for large catalogs), codemode.search(query) for ranked {tools,total,truncated}, and codemode.describe(name) for a TypeScript signature. Example: async () => codemode.search("calendar")',
  },
  {
    name: execute,
    inputSchema,
    description:
      'Calls upstream tools by running JavaScript in a sandbox. Use names from portal_codemode_search, await codemode.<name>(args) or Promise.all, and return JSON. Example: async () => await codemode.docs_find({query:"notes"})',
  },
]
export interface Definition {
  name: string
  server: string
  originalName: string
  description: string
  inputSchema: unknown
}
function definitions(rows: Awaited<ReturnType<Gateway["visible"]>>, logs: string[]) {
  const used = new Set<string>()
  return rows.flatMap(({ server, data }) =>
    data.tools
      .toSorted((a, b) =>
        String(a.name) < String(b.name) ? -1 : String(a.name) > String(b.name) ? 1 : 0,
      )
      .map((tool) => {
        const originalName = String(tool.name)
        // The mandatory separator means a full identifier cannot be a JS keyword.
        const base = `${server.id}_${originalName}`
          .replace(/[^a-zA-Z0-9_$]/g, "_")
          .replace(/^(?=\d)/, "_")
        let name = base,
          n = 2
        while (used.has(name)) name = `${base}_${n++}`
        if (name !== base && logs.length < 10)
          logs.push(`Name collision: ${server.id}/${originalName} exposed as ${name}`.slice(0, 400))
        used.add(name)
        return {
          name,
          server: server.id,
          originalName,
          description: String(tool.description ?? ""),
          inputSchema: tool.inputSchema ?? {},
        }
      }),
  )
}
class ToolError extends Error {}
function unwrap(result: Fields) {
  if (result.isError) {
    const text = Array.isArray(result.content)
      ? result.content
          .flatMap((item) => (typeof item?.text === "string" ? [item.text] : []))
          .join("\n")
      : ""
    throw new ToolError(text.slice(0, 2048) || "Upstream tool failed")
  }
  if (result.structuredContent !== undefined) return result.structuredContent
  const content = result.content
  if (!Array.isArray(content) || content.length !== 1 || typeof content[0]?.text !== "string")
    return content
  try {
    return JSON.parse(content[0].text)
  } catch {
    return content[0].text
  }
}
// Bun keeps the worker entry relative to the common source root (src/) in
// compiled executables. In development this module sits beside the worker.
const workerUrl = new URL(
  Bun.isStandaloneExecutable ? "./gateway/codemode-worker.ts" : "./codemode-worker.ts",
  import.meta.url,
)
let running = 0
export async function sandbox(
  code: string,
  tools: Definition[],
  call?: (tool: Definition, args: Fields, signal: AbortSignal) => Promise<unknown>,
  timeoutMs = 60000,
): Promise<SandboxResult> {
  if (running >= 4) return { status: "error", error: "busy", logs: [] }
  const controller = new AbortController(),
    byName = new Map(tools.map((t) => [t.name, t]))
  const warnings: string[] = []
  let logs: string[] = [],
    count = 0,
    worker: Worker | undefined,
    timer: ReturnType<typeof setTimeout> | undefined
  const failure = (error: string): SandboxResult => ({ status: "error", error, logs })
  running++
  try {
    const request = bounded(
      JSON.stringify({
        code,

        execute: !!call,
        timeoutMs,
      }),
    )
    const thread = (worker = new Worker(workerUrl))
    return await new Promise<SandboxResult>((resolve) => {
      timer = setTimeout(() => resolve(failure("Sandbox timeout")), timeoutMs)
      thread.addEventListener("error", () => resolve(failure("Sandbox worker failed")))
      thread.addEventListener("close", () => resolve(failure("Sandbox worker stopped")))
      thread.addEventListener("message", ({ data }: MessageEvent<FromWorker>) => {
        try {
          if (controller.signal.aborted) return
          if (data.type === "done")
            return resolve({ ...data.result, logs: [...warnings, ...data.result.logs] })
          logs = data.logs
          for (const { id, name, args } of data.calls) {
            const tool = byName.get(name)
            if (
              !call ||
              !tool ||
              !Number.isSafeInteger(id) ||
              args !== object(args) ||
              ++count > 32
            )
              return resolve(failure("Invalid tool request or call limit exceeded"))
            void call(tool, args, controller.signal)
              .then(
                (value) => ({ id, value }),
                (e) => ({
                  id,
                  error:
                    e instanceof ToolError || e instanceof RpcError
                      ? e.message
                      : "Upstream tool call failed",
                }),
              )
              .then((reply) => {
                if (!controller.signal.aborted)
                  thread.postMessage(bounded(JSON.stringify(reply)), [])
              })
              .catch(() => resolve(failure("Sandbox message exceeds 1 MiB")))
          }
        } catch {
          resolve(failure("Invalid sandbox message"))
        }
      })
      // Send bounded batches. The worker indexes the catalog outside QuickJS.
      let batch: string[] = [],
        size = 2
      for (const tool of tools) {
        let json = JSON.stringify(call ? { name: tool.name } : tool)
        if (Buffer.byteLength(json) + 3 > limit) {
          if (warnings.length < 10)
            warnings.push(`Oversized tool ${tool.name.slice(0, 150)}: schema omitted`)
          json = JSON.stringify({
            ...tool,
            description: tool.description.slice(0, 200),
            inputSchema: {},
            schemaOmitted: true,
          })
          if (Buffer.byteLength(json) + 3 > limit) continue
        }
        const bytes = Buffer.byteLength(json) + 1
        if (size + bytes > limit) {
          thread.postMessage(bounded(`[${batch.join(",")}]`), [])
          batch = []
          size = 2
        }
        batch.push(json)
        size += bytes
      }
      if (batch.length) thread.postMessage(bounded(`[${batch.join(",")}]`), [])
      thread.postMessage(request, [])
    })
  } catch (error) {
    return failure(error instanceof Error ? error.message.slice(0, 2048) : "Sandbox failed")
  } finally {
    running--
    clearTimeout(timer)
    controller.abort()
    worker?.terminate()
  }
}
export async function codeCall(gateway: Gateway, caller: Caller, params: Fields) {
  const code = object(params.arguments).code
  if ((params.name !== search && params.name !== execute) || typeof code !== "string")
    throw new RpcError(-32602, "Expected a code mode tool and string code")
  const logs: string[] = [],
    tools = definitions(await gateway.visible(caller), logs)
  const result = await sandbox(
    code,
    tools,
    params.name === execute
      ? async (t, args, signal) =>
          unwrap(
            await gateway.callTool(
              caller,
              t.server,
              t.originalName,
              { arguments: args },
              undefined,
              undefined,
              signal,
            ),
          )
      : undefined,
    gateway.registry.options.codeTimeoutMs,
  )
  const structuredContent = { ...result, logs: [...logs, ...result.logs] }
  return { structuredContent, content: [{ type: "text", text: JSON.stringify(structuredContent) }] }
}
