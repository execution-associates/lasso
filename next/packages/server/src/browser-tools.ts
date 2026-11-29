// lasso's browsers as `browser_*` tools on `/mcp`, as today's lasso serves
// them: chrome-devtools-mcp's own tools, each with a `browser` argument (a
// browser's id or name; none means the default for agents). lasso never
// speaks CDP here: it runs one chrome-devtools-mcp per browser used, dialing
// that browser's lasso address (`/cdp/b/<id>/<token>`, the admin's), and
// passes each call through as it is, its answer (screenshots included)
// untouched. A child idle for 30 minutes is stopped; the tool list is read
// once from a child and kept, so listing tools never starts a browser.
import type { Subprocess } from "bun"
import type { BrowserSpec, BrowserStore, BrowserTokens } from "./browsers.ts"
import { cdpAddress } from "./cdp.ts"
import { devtoolsServer } from "./handoff.ts"
import type { Tool, ToolAnswer } from "./mcp.ts"

export interface BrowserToolDeps {
  readonly store: BrowserStore
  readonly tokens: BrowserTokens
  readonly localBase: () => string
  /** The chrome-devtools-mcp on PATH, else null (npx then). */
  readonly devtools: () => string | null
  /** Starts a child that speaks MCP over stdio; tests give a fake. */
  readonly spawn?: (command: string, args: ReadonlyArray<string>) => StdioPeer
  readonly idleMs?: number
}

/** The other end of a stdio MCP server: lines in, lines out. */
export interface StdioPeer {
  write(line: string): void
  onLine(listener: (line: string) => void): void
  onExit(listener: () => void): void
  kill(): void
}

interface McpTool {
  readonly name: string
  readonly description?: string
  readonly inputSchema?: Record<string, unknown>
}

const prefix = "browser_"
const callTimeoutMs = 120_000

function bunPeer(command: string, args: ReadonlyArray<string>): StdioPeer {
  const child: Subprocess<"pipe", "pipe", "ignore"> = Bun.spawn([command, ...args], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  })
  const lines = new Set<(line: string) => void>()
  const exits = new Set<() => void>()
  void (async () => {
    const decoder = new TextDecoder()
    let buffer = ""
    const reader = child.stdout.getReader()
    for (;;) {
      const { value: chunk, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(chunk, { stream: true })
      let at = buffer.indexOf("\n")
      while (at >= 0) {
        const line = buffer.slice(0, at)
        buffer = buffer.slice(at + 1)
        if (line.trim() !== "") for (const listener of lines) listener(line)
        at = buffer.indexOf("\n")
      }
    }
  })().catch(() => undefined)
  void child.exited.then(() => {
    for (const listener of exits) listener()
  })
  return {
    write: (line) => {
      child.stdin.write(`${line}\n`)
      void child.stdin.flush()
    },
    onLine: (listener) => void lines.add(listener),
    onExit: (listener) => void exits.add(listener),
    kill: () => child.kill(),
  }
}

/** One chrome-devtools-mcp, initialized, its calls matched by id. */
class Child {
  private next = 1
  private readonly waiting = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >()
  private alive = true
  readonly ready: Promise<void>
  lastUsed = Date.now()

  constructor(private readonly peer: StdioPeer) {
    peer.onLine((line) => {
      let message: { id?: number; result?: unknown; error?: { message?: string } }
      try {
        message = JSON.parse(line)
      } catch {
        return
      }
      if (typeof message.id !== "number") return
      const waiter = this.waiting.get(message.id)
      if (!waiter) return
      this.waiting.delete(message.id)
      if (message.error)
        waiter.reject(new Error(message.error.message ?? "the browser tool failed"))
      else waiter.resolve(message.result)
    })
    peer.onExit(() => {
      this.alive = false
      for (const waiter of this.waiting.values())
        waiter.reject(new Error("the browser tool exited"))
      this.waiting.clear()
    })
    this.ready = this.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "lasso", version: "next" },
    }).then(() =>
      this.peer.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })),
    )
  }

  get live(): boolean {
    return this.alive
  }

  request(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (!this.alive) return Promise.reject(new Error("the browser tool exited"))
    this.lastUsed = Date.now()
    const id = this.next++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        reject(new Error("the browser did not answer in time"))
      }, callTimeoutMs)
      this.waiting.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      this.peer.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }))
    })
  }

  stop(): void {
    this.alive = false
    this.peer.kill()
  }
}

export class BrowserTools {
  private readonly children = new Map<string, Child>()
  private listed: ReadonlyArray<McpTool> | undefined
  private listing: Promise<ReadonlyArray<McpTool>> | undefined
  /** Why there are no browser tools, when there are none. */
  reason: string | null = null
  private readonly sweeper: ReturnType<typeof setInterval>

  constructor(private readonly deps: BrowserToolDeps) {
    this.sweeper = setInterval(() => this.sweep(), 60_000)
    this.sweeper.unref?.()
  }

  /** The browser a call names: by id or name, else the default for agents. */
  resolve(named: unknown): BrowserSpec {
    const all = this.deps.store.list()
    const asked = typeof named === "string" ? named.trim().toLowerCase() : ""
    if (asked === "") {
      const fallback = this.deps.store.defaultForAgents() ?? all[0]
      if (!fallback) throw new Error("lasso has no browser; create_browser makes one")
      return fallback
    }
    const found = all.find(
      (one) => one.id.toLowerCase() === asked || one.name.toLowerCase() === asked,
    )
    if (!found) {
      throw new Error(
        `no browser "${named}"; list_browsers shows ${all.map((one) => one.id).join(", ")}`,
      )
    }
    return found
  }

  private child(spec: BrowserSpec): Child {
    const known = this.children.get(spec.id)
    if (known?.live) return known
    const url = cdpAddress(this.deps.localBase(), spec.id, this.deps.tokens.token(spec.id, "admin"))
    const { command, args } = devtoolsServer(url, this.deps.devtools())
    const child = new Child((this.deps.spawn ?? bunPeer)(command, args))
    this.children.set(spec.id, child)
    return child
  }

  /** chrome-devtools-mcp's tools, read once (from the default browser's child). */
  async tools(): Promise<ReadonlyArray<McpTool>> {
    if (this.listed) return this.listed
    if (this.listing) return this.listing
    const listing = (async () => {
      try {
        const child = this.child(this.resolve(undefined))
        await child.ready
        const answer = (await child.request("tools/list", {})) as { tools?: Array<McpTool> }
        this.listed = (answer.tools ?? []).filter((one) => typeof one.name === "string")
        this.reason = this.listed.length === 0 ? "chrome-devtools-mcp listed no tools" : null
        return this.listed
      } catch (error) {
        this.reason = error instanceof Error ? error.message : "chrome-devtools-mcp did not start"
        return []
      }
    })()
    // Cleared once it has settled, so a failure is tried again on the next listing.
    this.listing = listing
    void listing.then(() => {
      if (this.listing === listing) this.listing = undefined
    })
    return this.listing
  }

  /** The tools as lasso's own: browser_<name>, with a browser argument. */
  async asTools(): Promise<ReadonlyArray<Tool>> {
    const tools = await this.tools()
    return tools.map((one) => {
      const schema = (one.inputSchema ?? { type: "object", properties: {} }) as {
        properties?: Record<string, unknown>
      }
      return {
        name: `${prefix}${one.name}`,
        description: `${one.description ?? one.name} In one of lasso's browsers: pass browser (an id or name from list_browsers; omitted, the default), and the same browser on every call about a page it gave you.`,
        inputSchema: {
          ...schema,
          type: "object",
          properties: {
            ...schema.properties,
            browser: {
              type: "string",
              description:
                "Which of lasso's browsers: its id or name (list_browsers). Omit for the default.",
            },
          },
        },
        run: async () => "",
        answer: (args) => this.call(one.name, args),
      }
    })
  }

  async call(name: string, args: Record<string, unknown>): Promise<ToolAnswer> {
    const { browser, ...rest } = args
    const spec = this.resolve(browser)
    const child = this.child(spec)
    await child.ready
    const answer = (await child.request("tools/call", { name, arguments: rest })) as ToolAnswer
    return answer
  }

  private sweep(): void {
    const idle = this.deps.idleMs ?? 30 * 60_000
    for (const [id, child] of this.children) {
      if (!child.live || Date.now() - child.lastUsed > idle) {
        child.stop()
        this.children.delete(id)
      }
    }
  }

  stopAll(): void {
    clearInterval(this.sweeper)
    for (const child of this.children.values()) child.stop()
    this.children.clear()
  }
}
