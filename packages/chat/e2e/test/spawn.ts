/** The channel as a child process, with an MCP client from the SDK standing in for Claude Code. */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"

const ROOT = join(import.meta.dir, "..", "..", "..", "..")

let built: string | undefined
/**
 * `lasso-chat-relay`, built once per test run from `relay/` exactly as it ships:
 * static, trimmed, stripped.
 */
export function relayBinary(): string {
  if (built) return built
  // The chat and server test processes build and execute the relay concurrently.
  const parent = join(ROOT, ".dev", "test-bin")
  mkdirSync(parent, { recursive: true })
  const dir = mkdtempSync(join(parent, "relay-"))
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }))
  const out = join(dir, "lasso-chat-relay")
  const made = Bun.spawnSync(["go", "build", "-trimpath", "-ldflags", "-s -w", "-o", out, "."], {
    cwd: join(ROOT, "relay"),
    env: { ...process.env, CGO_ENABLED: "0" },
    stdout: "pipe",
    stderr: "pipe",
  })
  if (made.exitCode !== 0) throw new Error(`lasso-chat-relay did not build: ${made.stderr}`)
  built = out
  return out
}

export interface ChannelEvent {
  content: string
  meta: Record<string, string>
}

export function relayTransport(
  url: string,
  botToken: string,
  botDir: string,
  env?: Record<string, string>,
) {
  return new StdioClientTransport({
    command: relayBinary(),
    args: [],
    cwd: botDir,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      LASSO_CHAT_URL: url,
      LASSO_CHAT_TOKEN: botToken,
      ...env,
    },
    stderr: "pipe",
  })
}

/**
 * Spawns `lasso-chat-relay` in a bot's folder and connects to it as Claude Code
 * would. `list: false` holds back the first tools/list, which is what the
 * server's settle time counts from. `env` is added to the relay's own
 * environment.
 */
export async function spawnChannel(
  url: string,
  botToken: string,
  botDir: string,
  start: { list?: boolean; env?: Record<string, string> } = {},
) {
  const transport = relayTransport(url, botToken, botDir, start.env)
  let stderr = ""
  transport.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString()
  })
  const client = new Client({ name: "claude-code-stand-in", version: "0" })
  const received: ChannelEvent[] = []
  const waiting: ((e: ChannelEvent) => void)[] = []
  const verdicts: { request_id: string; behavior: string }[] = []
  client.fallbackNotificationHandler = async (n) => {
    if (n.method === "notifications/claude/channel/permission") {
      verdicts.push(n.params as unknown as { request_id: string; behavior: string })
      return
    }
    if (n.method !== "notifications/claude/channel") return
    const e = n.params as unknown as ChannelEvent
    const next = waiting.shift()
    if (next) next(e)
    else received.push(e)
  }
  await client.connect(transport)
  // Claude Code lists a server's tools as it connects; the channel waits for that.
  if (start.list !== false) await client.listTools()
  return {
    client,
    stderr: () => stderr,
    verdicts,
    /** Claude Code asking for a tool-use approval. */
    askPermission(params: Record<string, unknown>) {
      return client.notification({
        method: "notifications/claude/channel/permission_request",
        params,
        // oxlint-disable-next-line typescript/no-explicit-any -- Claude Code's own notification
      } as any)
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
          reject(new Error(`no channel event in time. stderr: ${stderr}`))
        }, timeoutMs)
        waiting.push(taker)
      })
    },
    async tool(name: string, args: Record<string, unknown>) {
      const r = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean
        content: { type: string; text: string }[]
      }
      const text = r.content[0]?.text ?? ""
      return { isError: r.isError === true, text, json: safeJson(text) }
    },
    /** The relay's process id. */
    pid: () => transport.pid,
    close: () => client.close(),
  }
}

function safeJson(text: string): any {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
