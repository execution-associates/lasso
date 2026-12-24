// What a bot's session does with throne's chat, as the fake Claude Code and
// the fake omp both do it: read back the lines throne types into the terminal
// (bot-door.ts chatLine), and call throne-chat's tools over HTTP with the entry
// Connect wrote into the folder's .mcp.json.
import assert from "node:assert/strict"
import { appendFileSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { mcpHeaders, modernParams } from "@throne/protocol"

export interface ChatEvent {
  readonly content: string
  readonly meta: Record<string, string>
  readonly line: string
}

/** One line's words, split on spaces outside quotes. */
function words(head: string): string[] {
  const out: string[] = []
  const rule = /"([^"]*)"|(\S+)/g
  for (let m = rule.exec(head); m; m = rule.exec(head)) out.push(m[1] ?? m[2] ?? "")
  return out
}

/** Whether a line is one of throne's chat lines. */
export const isChatLine = (line: string) => /^\[(chat|webhook) /.test(line)

/** A typed line back into what it carries: its mark's attributes and its body, a file's when it points at one. */
export function parseLine(line: string, cwd = process.cwd()): ChatEvent {
  const m = /^\[([^\]]*)\] ?(.*)$/s.exec(line)
  assert.ok(m, `not a line of throne's: ${line}`)
  const head = m[1]!
  const body = m[2]!
  const meta: Record<string, string> = {}
  const attrs = /\s([A-Za-z0-9_]+)=("[^"]*"|\S+)/g
  const first = head.search(/\s[A-Za-z0-9_]+=/)
  const lead = words(first < 0 ? head : head.slice(0, first))
  for (let a = attrs.exec(head); a; a = attrs.exec(head)) {
    meta[a[1]!] = a[2]!.startsWith('"') ? a[2]!.slice(1, -1) : a[2]!
  }
  const [kind, ...rest] = lead
  if (kind === "webhook") {
    meta.event = "job"
    meta.job = rest[0] ?? ""
    meta.run_id = rest[1] ?? ""
  } else if (head.slice(5).startsWith('"')) {
    meta.event = "message"
    meta.person = rest[0] ?? ""
    meta.message_id = rest[1] ?? ""
  } else {
    meta.event = rest[0] ?? ""
  }
  const file = /^\(the whole text is in (\S+): read it\)$/.exec(body)
  const content = file ? readFileSync(join(cwd, file[1]!), "utf8").replace(/\n$/, "") : body
  return { content, meta, line }
}

/** Every line a fake bot took, for the journey to read back: `$HOME/bot-events.jsonl`. */
export function logEvent(event: ChatEvent) {
  appendFileSync(join(process.env.HOME!, "bot-events.jsonl"), `${JSON.stringify(event)}\n`)
}

/** throne-chat's tools, called over HTTP with the bot's own token, as Claude Code and omp call them. */
export async function botChat(clientInfo = { name: "journey", version: "1" }) {
  const config = await Bun.file(".mcp.json").json()
  const entry = config.mcpServers["throne-chat"] as {
    type: string
    url: string
    headers: Record<string, string>
  }
  assert.equal(entry.type, "http")
  assert.match(entry.headers.Authorization ?? "", /^Bearer pb_/)
  let id = 0
  async function call(method: string, params: Record<string, unknown> = {}) {
    const sent = modernParams(params, clientInfo)
    const response = await fetch(entry.url, {
      method: "POST",
      headers: { ...Object.fromEntries(mcpHeaders(method, sent)), ...entry.headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params: sent }),
    })
    assert.equal(response.status, 200, `${method}: ${response.status}`)
    const reply = (await response.json()) as {
      result?: Record<string, unknown>
      error?: { message: string }
    }
    assert.ok(reply.result, `${method}: ${reply.error?.message}`)
    return reply.result
  }
  async function tool(name: string, args: Record<string, unknown>) {
    const result = (await call("tools/call", { name, arguments: args })) as {
      isError?: boolean
      content: Array<{ text: string }>
    }
    const text = result.content[0]?.text ?? ""
    assert.ok(!result.isError, `${name}: ${text}`)
    return JSON.parse(text) as Record<string, unknown>
  }
  await call("server/discover")
  await call("tools/list")
  return { call, tool }
}
