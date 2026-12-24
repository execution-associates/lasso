/**
 * A bot as Chat reaches it, standing in for Claude Code in its terminal: the
 * lines throne types are read back into their attributes, the bot answers with
 * the tools of `/mcp` over HTTP with its own token, and its folder is the
 * real `botPlace` (packages/server/src/bot-place.ts) with herdr-core's
 * `machine.exec` run here, so the inbox, the outbox and the watches are the
 * scripts that run beside a real bot.
 */
import { readFileSync } from "node:fs"
import { mcpHeaders, modernParams } from "@throne/protocol"
import type { BotPlace } from "@throne/chat-server"
import type { Terminal } from "@throne/protocol"
import { botPlace, chatByLines, chatLabel } from "../../../server/src/bot-place.ts"

export interface ChannelEvent {
  content: string
  meta: Record<string, string>
  line: string
}

/** Every bot's place now, by name: the harness's `reach` reads it. */
export const places = new Map<string, BotPlace>()
/** What the server's door is handed for `reach`. */
export const reach = async (name: string): Promise<BotPlace | null> => places.get(name) ?? null

/** One line's words, split on spaces outside quotes. */
function words(head: string): string[] {
  const out: string[] = []
  const rule = /"([^"]*)"|(\S+)/g
  for (let m = rule.exec(head); m; m = rule.exec(head)) out.push(m[1] ?? m[2] ?? "")
  return out
}

/** A typed line back into what it carries: its mark's attributes and its body. */
export function parseLine(line: string, read: (path: string) => string): ChannelEvent {
  const m = /^\[([^\]]*)\] ?(.*)$/s.exec(line)
  if (!m) throw new Error(`not a line of throne's: ${line}`)
  const head = m[1]!
  const body = m[2]!
  const meta: Record<string, string> = {}
  // Attributes: key=value or key="value with spaces".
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
  const content = file ? read(file[1]!).replace(/\n$/, "") : body
  return { content, meta, line }
}

const exec = async (params: Record<string, unknown>) => {
  const argv = params.argv as string[]
  const child = Bun.spawn(argv, {
    cwd: params.cwd as string,
    stdin: typeof params.input === "string" ? Buffer.from(params.input, "base64") : "ignore",
    stdout: "pipe",
    stderr: "pipe",
    // herdr-core's: everything it started ends with it.
    detached: true,
  })
  const started = Date.now()
  let timedOut = false
  const timer = setTimeout(
    () => {
      timedOut = true
      try {
        process.kill(-child.pid, "SIGTERM")
      } catch {}
    },
    Number(params.timeout ?? 60) * 1000,
  )
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).arrayBuffer(),
    child.exited,
  ])
  clearTimeout(timer)
  return {
    code: timedOut ? null : code,
    signal: timedOut ? 15 : null,
    stdout: Buffer.from(stdout).toString("base64"),
    stderr: Buffer.from(stderr).toString("base64"),
    timed_out: timedOut,
    truncated: false,
    ms: Date.now() - started,
  }
}

/**
 * A bot in `botDir` with the token given, its terminal ready to be typed
 * into. `ready: false` holds its terminal as one still starting.
 */
export async function spawnChannel(
  url: string,
  botToken: string,
  botDir: string,
  start: { bot?: string; ready?: boolean } = {},
) {
  const name = start.bot ?? "jess"
  const received: ChannelEvent[] = []
  const waiting: ((e: ChannelEvent) => void)[] = []
  const verdicts: { request_id: string; behavior: string }[] = []
  const terminal = {
    address: "t1",
    live: true,
    createdMs: 0,
    labels: { [chatLabel]: chatByLines },
    status: { state: start.ready === false ? undefined : "idle" },
  } as unknown as Terminal
  const read = (path: string) => readFileSync(`${botDir}/${path}`, "utf8")
  const place = botPlace({
    call: async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
      if (method === "machine.exec") return (await exec(params)) as T
      if (method === "terminal.send") {
        const e = parseLine(params.text as string, read)
        const next = waiting.shift()
        if (next) next(e)
        else received.push(e)
        return {} as T
      }
      throw new Error(`no ${method} here`)
    },
    terminal,
    folder: botDir,
    machine: null,
    answerPermission: async (request_id, behavior) => {
      verdicts.push({ request_id, behavior })
    },
  })
  places.set(name, place)
  let id = 0
  const rpc = async (method: string, params: Record<string, unknown>, token = botToken) => {
    const sent = modernParams(params, { name: "claude-code-stand-in", version: "0" })
    const res = await fetch(`${url}/mcp`, {
      method: "POST",
      headers: {
        ...Object.fromEntries(mcpHeaders(method, sent)),
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params: sent }),
    })
    return { status: res.status, body: (await res.json().catch(() => undefined)) as any }
  }
  return {
    rpc,
    verdicts,
    /** The terminal comes up: its program reports a status. */
    ready() {
      ;(terminal as { status: unknown }).status = { state: "idle" }
    },
    next(timeoutMs = 8000): Promise<ChannelEvent> {
      const ready = received.shift()
      if (ready) return Promise.resolve(ready)
      return new Promise((resolve, reject) => {
        const taker = (e: ChannelEvent) => {
          clearTimeout(timer)
          resolve(e)
        }
        const timer = setTimeout(() => {
          // Whoever gave up waiting must not swallow the next event.
          const at = waiting.indexOf(taker)
          if (at >= 0) waiting.splice(at, 1)
          reject(new Error("no channel event in time"))
        }, timeoutMs)
        waiting.push(taker)
      })
    },
    async tool(name: string, args: Record<string, unknown>) {
      const { body } = await rpc("tools/call", { name, arguments: args })
      const r = body?.result ?? { isError: true, content: [{ text: JSON.stringify(body?.error) }] }
      const text = r.content?.[0]?.text ?? ""
      return { isError: r.isError === true, text, json: safeJson(text) }
    },
    close: async () => {
      if (places.get(name) === place) places.delete(name)
    },
  }
}

function safeJson(text: string): any {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
