import type { GatewayServer } from "@lasso/protocol"
import type { Upstream } from "./client.ts"
import {
  type Fields,
  type Progress,
  identity,
  legacy,
  maxResponseBytes,
  object,
  prefix,
  RpcError,
} from "./protocol.ts"

/** How a stdio server reaches what it needs outside the gateway's tables. */
export interface StdioOptions {
  /** The values of Settings › Secrets named, read for `by`. */
  readonly secrets?: (
    names: ReadonlyArray<string>,
    by: string,
  ) => Promise<{ values: Record<string, string>; missing: Record<string, string> }>
  /** How herdr-core reaches a machine: an ssh target, or a command (`via`) a script is appended to. */
  readonly machine?: (name: string) => Promise<{ target: string; via: boolean } | undefined>
  /** How long a stopped process has between SIGTERM and SIGKILL. */
  readonly stopMs?: number
  readonly startMs?: number
}

/** What a local server gets of lasso's own environment: enough to run, none of lasso's settings. */
const inherited = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "TZ",
  "TMPDIR",
  "XDG_RUNTIME_DIR",
]
export const envName = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * Run on the other machine. It reads the environment from stdin, one base64
 * `NAME=value` a line up to an empty line, so no value is ever in an argv
 * there or here, then starts the server from the login shell (sh's own when
 * the person's is not POSIX), whose PATH a
 * person's tools are on. `read` takes a pipe a byte at a time, so the rest of
 * stdin is left to the server.
 */
const bootstrap = [
  'while IFS= read -r l && [ -n "$l" ]; do export "$(printf %s "$l" | base64 -d)" || exit 97; done',
  '[ -z "$1" ] || cd "$1" || exit 98',
  "shift",
  // A login shell that is not POSIX (fish, nushell) cannot run `exec "$@"`: then sh's own.
  'case "${SHELL##*/}" in sh|bash|zsh|dash|ksh|mksh) login="$SHELL" ;; *) login=/bin/sh ;; esac',
  `exec "$login" -lc 'exec "$@"' lasso-gateway "$@"`,
].join("\n")
export const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`

/** The argv that runs `server` on `machine`, and the bytes its stdin starts with. */
export function remoteLaunch(
  server: GatewayServer,
  machine: { target: string; via: boolean },
  env: Record<string, string>,
) {
  const words = [server.cwd ?? "", server.command ?? "", ...(server.args ?? [])]
  const script = `exec /bin/sh -c ${quote(bootstrap)} lasso-gateway ${words.map(quote).join(" ")}`
  const argv = machine.via
    ? [...machine.target.split(/\s+/).filter(Boolean), script]
    : [
        "ssh",
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "ServerAliveInterval=30",
        "-o",
        "ServerAliveCountMax=3",
        machine.target,
        script,
      ]
  const preamble =
    Object.entries(env)
      .map(([k, v]) => Buffer.from(`${k}=${v}`).toString("base64") + "\n")
      .join("") + "\n"
  return { argv, preamble }
}

interface Pending {
  readonly resolve: (value: Fields) => void
  readonly reject: (error: unknown) => void
  readonly progress?: Progress | undefined
  readonly token: unknown
  readonly limit: number
}

/** One running server process and its JSON-RPC session. */
class Running {
  info: Fields = {}
  dead = false
  private nextId = 1
  private pending = new Map<number, Pending>()
  private stderr = ""
  readonly exited: Promise<string>
  constructor(
    private proc: Bun.Subprocess<"pipe", "pipe", "pipe">,
    private secrets: ReadonlyArray<readonly [string, string]>,
    private changed: () => void,
    private stopMs: number,
  ) {
    void this.drain()
    void this.read()
    this.exited = proc.exited.then((code) => {
      this.dead = true
      const last = this.redact(this.stderr.trim().split("\n").at(-1) ?? "")
      const why = `exited with ${proc.signalCode ?? `code ${code}`}${last ? `: ${last}` : ""}`
      for (const p of this.pending.values()) p.reject(new Error(why))
      this.pending.clear()
      return why
    })
  }
  redact(text: string) {
    for (const [name, value] of this.secrets)
      if (value.length >= 4) text = text.replaceAll(value, `⟨secret ${name}⟩`)
    return text.slice(0, 300)
  }
  write(message: Fields) {
    if (this.dead) return
    try {
      this.proc.stdin.write(JSON.stringify(message) + "\n")
      void this.proc.stdin.flush()
    } catch {
      // The process is going; `exited` rejects what waits.
    }
  }
  /** Keeps the tail of stderr, and keeps the pipe empty so the server never blocks on it. */
  private async drain() {
    const decoder = new TextDecoder()
    try {
      for await (const chunk of this.proc.stderr) {
        this.stderr = (this.stderr + decoder.decode(chunk, { stream: true })).slice(-4096)
      }
    } catch {}
  }
  private async read() {
    const decoder = new TextDecoder()
    let buffer = ""
    try {
      for await (const chunk of this.proc.stdout) {
        buffer += decoder.decode(chunk, { stream: true })
        for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
          const line = buffer.slice(0, end).trim()
          buffer = buffer.slice(end + 1)
          if (line) this.handle(line)
        }
        if (buffer.length > maxResponseBytes) throw new Error("Upstream response too large")
      }
    } catch {}
    // Nothing more can be answered: a process that closed stdout but lives on would hang every call.
    this.stop()
  }
  private handle(line: string) {
    let msg: Fields
    try {
      msg = object(JSON.parse(line))
    } catch {
      // A server that logs to stdout breaks no one but itself.
      return
    }
    if (typeof msg.method === "string") {
      if (msg.id !== undefined)
        this.write(
          msg.method === "ping"
            ? { jsonrpc: "2.0", id: msg.id, result: {} }
            : {
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32601, message: "Unsupported request" },
              },
        )
      else if (msg.method.endsWith("/list_changed")) this.changed()
      else if (msg.method === "notifications/progress") {
        // Each request has a token of its own here, as callers' tokens can collide.
        const token = object(msg.params).progressToken
        for (const [id, p] of this.pending)
          if (token === `lasso-${id}`)
            p.progress?.({ ...msg, params: { ...object(msg.params), progressToken: p.token } })
      }
      return
    }
    if (typeof msg.id !== "number") return
    const p = this.pending.get(msg.id)
    if (!p) return
    this.settle(msg.id)
    if (line.length > p.limit) p.reject(new Error("Upstream response too large"))
    else if (msg.error) p.reject(this.upstreamError(msg.error))
    else if (!msg.result || typeof msg.result !== "object") p.reject(new Error())
    else p.resolve(object(msg.result))
  }
  private upstreamError(value: unknown) {
    const { code, message } = object(value)
    return new RpcError(
      typeof code === "number" ? code : -32603,
      typeof message === "string" ? this.redact(message) : "Upstream request failed",
    )
  }
  request(
    method: string,
    params: Fields,
    signal: AbortSignal,
    progress?: Progress,
    limit = maxResponseBytes,
  ): Promise<Fields> {
    if (this.dead) return Promise.reject(new Error("the server has exited"))
    if (params._meta) {
      // This session speaks a dated version: the stateless version's fields are not its own.
      const meta = { ...object(params._meta) }
      for (const key of ["protocolVersion", "clientInfo", "clientCapabilities"])
        delete meta[prefix + key]
      params = { ...params, _meta: meta }
    }
    const id = this.nextId++
    const token = object(params._meta).progressToken
    if (token !== undefined)
      params = { ...params, _meta: { ...object(params._meta), progressToken: `lasso-${id}` } }
    return new Promise<Fields>((resolve, reject) => {
      const abort = () => {
        if (!this.settle(id)) return
        this.write({
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId: id, reason: "cancelled" },
        })
        reject(signal.reason ?? new Error("cancelled"))
      }
      if (signal.aborted) return abort()
      signal.addEventListener("abort", abort, { once: true })
      const done = () => signal.removeEventListener("abort", abort)
      this.pending.set(id, {
        resolve: (value) => {
          done()
          resolve(value)
        },
        reject: (error) => {
          done()
          reject(error)
        },
        progress,
        token,
        limit,
      })
      this.write({ jsonrpc: "2.0", id, method, params })
    })
  }
  private retiring = false
  /** Forgets request `id`; a retired process stops once its last request has. */
  private settle(id: number) {
    const had = this.pending.delete(id)
    if (this.retiring && !this.pending.size) this.stop()
    return had
  }
  /** Stops once the calls in flight are answered, as a refreshed HTTP session is released. */
  retire() {
    this.retiring = true
    if (!this.pending.size) this.stop()
  }
  notify(method: string) {
    this.write({ jsonrpc: "2.0", method })
  }
  stop() {
    if (this.proc.exitCode !== null || this.proc.signalCode !== null) return
    try {
      this.proc.stdin.end()
    } catch {}
    this.proc.kill("SIGTERM")
    const hard = setTimeout(() => this.proc.kill("SIGKILL"), this.stopMs)
    hard.unref()
    void this.proc.exited.then(() => clearTimeout(hard))
  }
}

/**
 * An upstream MCP server lasso runs as a process, here or on a machine
 * herdr-core reaches, speaking newline-delimited JSON-RPC on its stdin and
 * stdout. One process serves every caller (a stdio server is always shared).
 * It starts on the first call; one that exits is started again by the next.
 */
export class StdioClient implements Upstream {
  private session: Promise<Running> | undefined
  private closed = false
  private failure: string | undefined
  constructor(
    private server: GatewayServer,
    private options: StdioOptions,
    private changed: () => void,
  ) {}
  /** Why the process last failed to start or stopped, its secrets masked. */
  problem() {
    return this.failure
  }
  /** Ends the process now: its config changed or lasso is stopping. */
  close() {
    this.closed = true
    this.drop((r) => r.stop())
  }
  /** The next call starts a new process; this one finishes what it was asked first. */
  rediscover() {
    this.drop((r) => r.retire())
  }
  private drop(end: (r: Running) => void) {
    const previous = this.session
    this.session = undefined
    void previous?.then(end, () => {})
  }
  connect(signal?: AbortSignal) {
    if (!this.session) {
      const opening = this.start()
      this.session = opening
      void opening.then(
        (running) =>
          void running.exited.then((why) => {
            if (this.session !== opening) return
            this.session = undefined
            this.failure = why
            // The next call starts it again, or the catalog's next sync: a
            // server that exits on idle is not started again for nothing.
          }),
        (error: unknown) => {
          if (this.session === opening) this.session = undefined
          this.failure = error instanceof Error && error.message ? error.message : "did not start"
        },
      )
    }
    const session = this.session
    if (!signal) return session
    return new Promise<Running>((resolve, reject) => {
      const abort = () => reject(signal.reason ?? new Error("cancelled"))
      if (signal.aborted) return abort()
      signal.addEventListener("abort", abort, { once: true })
      session.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
    })
  }
  async call(
    method: string,
    params: Fields,
    signal: AbortSignal,
    _extra?: Headers,
    progress?: Progress,
    limit = maxResponseBytes,
  ) {
    const running = await this.connect(signal)
    return running.request(method, params, signal, progress, limit)
  }
  private async environment() {
    const s = this.server
    const names = s.secrets ?? []
    let values: Record<string, string> = {}
    if (names.length) {
      if (!this.options.secrets) throw new Error("secrets are not available to the gateway")
      const got = await this.options.secrets(names, `gateway ${s.id}`)
      const missing = Object.entries(got.missing)
      if (missing.length) throw new Error(`secret ${missing[0]![0]}: ${missing[0]![1]}`)
      values = got.values
    }
    return { plain: { ...s.env }, secret: values }
  }
  private async start(): Promise<Running> {
    if (this.closed) throw new Error("closed")
    const s = this.server
    if (!s.command) throw new Error("no command")
    const { plain, secret } = await this.environment()
    const secrets = Object.entries(secret)
    let proc: Bun.Subprocess<"pipe", "pipe", "pipe">
    let preamble = ""
    try {
      if (s.host) {
        const machine = await this.options.machine?.(s.host)
        if (!machine) throw new Error(`herdr-core does not reach ${s.host}`)
        const launch = remoteLaunch(s, machine, { ...plain, ...secret })
        preamble = launch.preamble
        proc = Bun.spawn(launch.argv, { stdin: "pipe", stdout: "pipe", stderr: "pipe" })
      } else {
        const env: Record<string, string> = {}
        for (const name of inherited) {
          const value = process.env[name]
          if (value !== undefined) env[name] = value
        }
        proc = Bun.spawn([s.command, ...(s.args ?? [])], {
          cwd: s.cwd || process.env.HOME || "/",
          env: { ...env, ...plain, ...secret },
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
        })
      }
    } catch (error) {
      throw new Error(
        error instanceof Error && /ENOENT|not found/i.test(error.message)
          ? `${s.command}: command not found`
          : "could not start the command",
      )
    }
    const running = new Running(proc, secrets, this.changed, this.options.stopMs ?? 3000)
    if (preamble) {
      proc.stdin.write(preamble)
      void proc.stdin.flush()
    }
    const startup = AbortSignal.timeout(this.options.startMs ?? 20000)
    try {
      const init = await Promise.race([
        running.request(
          "initialize",
          { clientInfo: identity, capabilities: {}, protocolVersion: legacy[0] },
          startup,
        ),
        running.exited.then((why) => Promise.reject(new Error(why))),
      ])
      if (typeof init.protocolVersion !== "string" || !legacy.includes(init.protocolVersion))
        throw new Error(`unsupported protocol version ${String(init.protocolVersion)}`)
      running.info = init
      running.notify("notifications/initialized")
      this.failure = undefined
      return running
    } catch (error) {
      running.stop()
      if (error instanceof DOMException && error.name === "TimeoutError")
        throw new Error("did not answer initialize in time")
      throw error
    }
  }
}
