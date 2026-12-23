// A gateway call as a log entry: who called what, with what, and what came
// back. Pictures and files are kept as their kind and size, never their bytes.
import type { Caller } from "../gateway/registry.ts"
import { type Fields, object } from "../gateway/protocol.ts"
import type { EventLog } from "./log.ts"
import { keepOfTool } from "./settings.ts"

/** Who is behind a call: the agent or bot, Duet, a person through Access, or this machine's own. */
export const whoOf = (caller: Caller | undefined): string =>
  caller?.principal ?? (caller?.client === "Duet" ? "duet:Claude" : (caller?.email ?? "you"))

const bytesOf = (base64: unknown) =>
  typeof base64 === "string" ? Math.floor((base64.length * 3) / 4) : 0

export function answerText(result: Fields): string {
  const blocks = Array.isArray(result.content)
    ? result.content
    : Array.isArray(result.contents)
      ? result.contents
      : []
  const parts = blocks.map((given: unknown) => {
    const block = object(given)
    if (typeof block.text === "string") return block.text
    const resource = object(block.resource)
    if (typeof resource.text === "string") return resource.text
    const data = block.data ?? block.blob ?? resource.blob
    return `[${String(block.mimeType ?? resource.mimeType ?? block.type ?? "file")}, ${bytesOf(data)} bytes]`
  })
  if (parts.length === 0 && result.structuredContent !== undefined)
    return JSON.stringify(result.structuredContent)
  return parts.join("\n")
}

/** Runs a gateway call and keeps it in the log after it answered, never in its way. */
export async function logged(
  log: EventLog | undefined,
  caller: Caller,
  server: string,
  method: string,
  params: Fields,
  run: () => Promise<Fields>,
): Promise<Fields> {
  if (!log || (method !== "tools/call" && method !== "resources/read")) return run()
  const name = String(method === "tools/call" ? params.name : params.uri)
  const started = Date.now()
  const keep = (result: Fields | undefined, error?: unknown) => {
    const failed = result === undefined || result.isError === true
    log.later(
      {
        at: started,
        kind: "tool_call",
        source: `mcp:${server}`,
        from: whoOf(caller),
        to: `server:${server}`,
        title: `${name}${failed ? " (failed)" : ""}`,
        text: result ? answerText(result) : error instanceof Error ? error.message : String(error),
        data: {
          ...(method === "tools/call" ? { arguments: params.arguments ?? {} } : {}),
          ok: !failed,
          ms: Date.now() - started,
        },
      },
      (settings) => keepOfTool(settings, server, name),
    )
  }
  try {
    const result = await run()
    keep(result)
    return result
  } catch (error) {
    keep(undefined, error)
    throw error
  }
}
