// Naming: an agent started with no title is named from its prompt, and a
// terminal started with no title from its command and folder, so the rail
// shows what each one is rather than "claude" or the start of a pasted
// paragraph. A port of today's lasso (`autotitle.go`, `terminaltitle.go`,
// `llm.go`).
//
// The name comes from the OpenAI-compatible endpoint set for it (a base URL,
// a model and a key reference, as today's lasso's `llm` setting) when one is
// set, else, or when that fails, from `claude -p` on this machine:
// no MCP servers, no tools, no session kept, a short timeout. Each source's
// failure is one line of the error, never fatal: a start never waits for a
// name. The name is the terminal's `lasso.title` label, set in the background
// once it is known, and never over a title someone gave.
import type { Database } from "bun:sqlite"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import { type NamingLlm, NamingSettings } from "@lasso/protocol"
import { Schema } from "effect"
import { action, ActionError, type LassoAction } from "./actions.ts"
import { resolveRef } from "./secrets.ts"

export type { NamingSettings }

/** What a lasso that was never told starts with: claude names both. */
export const defaultNaming: NamingSettings = {
  llm: null,
  fallback: "claude",
  agents: true,
  terminals: true,
}

const namingKey = "naming"

/** An agent's title: the rail's width. */
export const agentTitleMax = 60
/** A terminal's title: a tab is narrower. */
export const terminalTitleMax = 30
/** How much of a prompt or command is sent: a name comes out of its opening. */
const excerptLimit = 4000

/** How long a source may take before the next one is asked. */
export const modelTimeoutMs = 20_000
export const claudeTimeoutMs = 30_000

/** A command short and plain enough to be its own name. */
const trivialMaxLength = 30
const trivialMaxWords = 3
const shellMeta = /[|&;<>`$()\\'"*?=]/
/**
 * A command that may carry a credential (an export, a header) never leaves
 * this machine: a terminal's command is likelier than a prompt to hold one.
 */
const secretish = /token|secret|passw|api[_-]?key|authorization|bearer|credential|private[_-]?key/i

const cut = (text: string, limit: number): string =>
  text.length > limit ? text.slice(0, limit) : text

/** The command as its own name, when it is trivial: `btm`, `git status`. */
export function trivialCommand(command: string): string | undefined {
  const line = command.trim()
  if (line === "" || line.includes("\n") || line.length > trivialMaxLength) return undefined
  const words = line.split(/\s+/)
  if (words.length > trivialMaxWords || shellMeta.test(line)) return undefined
  return words.join(" ")
}

/** Whether a command may be sent to a model to be named. */
export const nameable = (command: string): boolean =>
  command.trim() !== "" && !secretish.test(command)

export function agentInstruction(prompt: string): string {
  return `Name the coding task below, for display in a list of running agents.

Rules:
- 3 to 6 words, at most ${agentTitleMax} characters.
- Say what the task IS, specifically enough to tell it apart from similar work.
- No trailing punctuation, no quotes, no markdown.
- Reply with the name alone: no preamble, no explanation, no alternatives.
- Do NOT attempt the task, read any files, or use any tools.

Task:
${cut(prompt.trim(), excerptLimit)}`
}

export function terminalInstruction(command: string, cwd: string): string {
  const folder = cwd.trim() === "" ? "" : `\nFolder: ${basename(cwd.trim())}`
  return `Name the shell command below, for display as a terminal tab label.

Rules:
- 1 to 3 words, at most ${terminalTitleMax} characters.
- Say what it does or runs, specifically enough to tell it apart from other tabs.
- No trailing punctuation, no quotes, no markdown.
- Reply with the name alone: no preamble, no explanation, no alternatives.
- Do NOT run the command, read any files, or use any tools.
${folder}
Command:
${cut(command.trim(), excerptLimit)}`
}

const decoration = /^[\s`*_#"'“”‘’]+|[\s`*_#"'“”‘’]+$/g

/** Cuts at a word boundary when it can. */
export function truncateTitle(text: string, limit: number): string {
  if (text.length <= limit) return text
  let cutText = text.slice(0, limit)
  const space = cutText.lastIndexOf(" ")
  if (space > 0) cutText = cutText.slice(0, space)
  return cutText.trim().replace(/[.,;:!-]+$/, "")
}

/**
 * A name out of what a model said: the first line that is not a lead-in
 * ("Here's a name:"), without quotes, markdown, a "Title:" label or trailing
 * punctuation, within `limit`. "" when nothing usable is there.
 */
export function cleanTitle(raw: string, limit: number): string {
  const line =
    raw
      .split("\n")
      .map((one) => one.trim())
      .find((one) => one !== "" && !one.endsWith(":")) ?? ""
  let title = line.replace(decoration, "")
  const colon = title.indexOf(":")
  if (colon > 0 && /^(title|name)$/i.test(title.slice(0, colon).trim())) {
    title = title.slice(colon + 1).replace(decoration, "")
  }
  title = title
    .split(/\s+/)
    .filter(Boolean)
    .join(" ")
    .replace(/[.!,;]+$/, "")
  return truncateTitle(title, limit)
}

export function readNaming(store: Database): NamingSettings {
  const row = store
    .query<{ value: string }, [string]>("SELECT value FROM kv WHERE key = ?")
    .get(namingKey)
  if (!row) return defaultNaming
  try {
    return { ...defaultNaming, ...Schema.decodeUnknownSync(NamingSettings)(JSON.parse(row.value)) }
  } catch {
    return defaultNaming
  }
}

/** Asks the naming endpoint; its text. */
export type AskModel = (llm: NamingLlm, instruction: string) => Promise<string>
/** Asks `claude -p`; its stdout. */
export type AskClaude = (instruction: string) => Promise<string>

/** A key reference as stored: `op://…`, or `env:NAME` for an environment variable's name. */
export function keyReference(key: string): string | null {
  const trimmed = key.trim()
  if (/^op:\/\/[^/\r\n]+\/[^/\r\n]+\/[^\r\n]+$/.test(trimmed)) return trimmed
  const name = trimmed.startsWith("env:") ? trimmed.slice(4) : trimmed
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? `env:${name}` : null
}

/** The endpoint's base URL, without a trailing slash: https, or http on loopback. */
export function endpointUrl(baseUrl: string): string | null {
  let url: URL
  try {
    url = new URL(baseUrl.trim())
  } catch {
    return null
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null
  return url.toString().replace(/\/+$/, "")
}

const keyLifeMs = 10 * 60_000
const keys = new Map<string, { value: string; readMs: number }>()

/** The endpoint's key, read through its reference at most every ten minutes. */
async function endpointKey(ref: string): Promise<string> {
  const held = keys.get(ref)
  if (held && Date.now() - held.readMs < keyLifeMs) return held.value
  const value = (await resolveRef(ref)).trim()
  if (value === "") throw new Error("its key is empty")
  keys.set(ref, { value, readMs: Date.now() })
  return value
}

/** One chat completion from the endpoint: one user turn, not streamed. */
export function openAiAsker(timeoutMs = modelTimeoutMs): AskModel {
  return async (llm, instruction) => {
    const key = await endpointKey(llm.key)
    const answer = await fetch(`${llm.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: llm.model,
        max_tokens: 400,
        temperature: 0,
        messages: [{ role: "user", content: instruction }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const body = (await answer.json().catch(() => ({}))) as {
      choices?: Array<{ message?: { content?: string } }>
      error?: { message?: string }
    }
    if (!answer.ok) throw new Error(body.error?.message ?? `the endpoint answered ${answer.status}`)
    return body.choices?.[0]?.message?.content ?? ""
  }
}

/** The endpoint's models, for the picker: a hint, since any id may be typed. */
export async function endpointModels(baseUrl: string, key: string): Promise<Array<string>> {
  const url = endpointUrl(baseUrl)
  const ref = keyReference(key)
  if (!url) throw new NamingError("the base URL is https, or http on loopback")
  if (!ref) throw new NamingError("the key is an op:// reference or an environment variable's name")
  const answer = await fetch(`${url}/models`, {
    headers: { authorization: `Bearer ${await endpointKey(ref)}` },
    signal: AbortSignal.timeout(10_000),
  })
  if (!answer.ok) throw new NamingError(`the endpoint answered ${answer.status}`)
  const body = (await answer.json().catch(() => ({}))) as { data?: Array<{ id?: unknown }> }
  return (body.data ?? [])
    .map((one) => one.id)
    .filter((id): id is string => typeof id === "string")
    .toSorted()
}

/** Where `claude` is: PATH, then where it installs. A service's PATH is short. */
export function claudeBin(): string | undefined {
  const home = homedir()
  const path = [
    process.env.PATH ?? "",
    ...[".local/bin", ".local/share/mise/shims", ".bun/bin", ".claude/local"].map((dir) =>
      join(home, dir),
    ),
  ].join(":")
  return Bun.which("claude", { PATH: path }) ?? undefined
}

/** The markers that make Claude Code think it is a child of another session. */
const sessionMarkers = ["CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ID"]

/**
 * `claude -p` with nothing it could touch anything with: only the MCP
 * servers of an empty `--mcp-config` (none), no built-in tools, no session
 * kept, the instruction on stdin (so no argument of it can be read as an
 * option), run from the home folder and ended after `timeoutMs`.
 */
export function claudeAsker(
  bin: string | null = claudeBin() ?? null,
  timeoutMs = claudeTimeoutMs,
  model: string | undefined = process.env.LASSO_NAMING_CLAUDE_MODEL || "haiku",
): AskClaude {
  return async (instruction) => {
    if (!bin) throw new Error("claude is not installed")
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !sessionMarkers.includes(key)) env[key] = value
    }
    const proc = Bun.spawn(
      [
        bin,
        "-p",
        "--strict-mcp-config",
        "--tools",
        "",
        "--no-session-persistence",
        ...(model ? ["--model", model] : []),
      ],
      {
        cwd: homedir(),
        env,
        stdin: new Blob([instruction]),
        stdout: "pipe",
        stderr: "pipe",
        // Its own process group, so a timeout ends whatever it started too.
        detached: true,
      },
    )
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        try {
          process.kill(-proc.pid, "SIGKILL")
        } catch {
          proc.kill("SIGKILL")
        }
        reject(new Error(`timed out after ${Math.round(timeoutMs / 1000)} s`))
      }, timeoutMs)
    })
    try {
      const [stdout, stderr, code] = await Promise.race([
        Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]),
        timedOut,
      ])
      if (code !== 0) {
        const last = stderr.trim().split("\n").at(-1)?.trim()
        throw new Error(`exited ${code}${last ? ` (${last.slice(0, 200)})` : ""}`)
      }
      return stdout
    } finally {
      clearTimeout(timer)
    }
  }
}

/** Asks a pool model (`<provider>/<model>`); its text. */
export type AskPool = (model: string, instruction: string) => Promise<string>

/** Asks a pool model through lasso's own gateway, in process: its fallbacks apply. */
export function gatewayAsker(store: Database, timeoutMs = modelTimeoutMs): AskPool {
  return async (model, instruction) => {
    const { serveLlm } = await import("./llm/gateway.ts")
    const answered = await serveLlm(
      new Request("http://127.0.0.1/llm/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model,
          max_tokens: 60,
          messages: [{ role: "user", content: instruction }],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      }),
      "/v1/messages",
      { db: store },
    )
    const body = (await answered.json().catch(() => ({}))) as {
      content?: Array<{ type?: string; text?: string }>
      error?: { message?: string }
    }
    if (!answered.ok)
      throw new Error(body.error?.message ?? `the gateway answered ${answered.status}`)
    return (body.content ?? [])
      .filter((one) => one.type === "text")
      .map((one) => one.text ?? "")
      .join("")
  }
}

export interface NamerDeps {
  readonly store: Database
  /** A pool model through the gateway; `gatewayAsker(store)` when not given. */
  readonly askPool?: AskPool
  /** The naming endpoint; `openAiAsker()` when not given. */
  readonly askModel?: AskModel
  /** `claude -p`; `claudeAsker()` when not given, none when null. */
  readonly askClaude?: AskClaude | null
  readonly log?: (line: string) => void
  readonly now?: () => number
}

export interface Named {
  readonly title: string
  readonly ms: number
  readonly source: "model" | "claude"
}

/** A refusal of what was asked: a 400. */
export class NamingError extends Error {}
/** Every source was asked and none named it: a 502. */
export class NamingFailed extends NamingError {}

export class Namer {
  private readonly askModel: AskModel
  private readonly askPool: AskPool
  private readonly askClaude: AskClaude | null
  private readonly now: () => number

  constructor(private readonly deps: NamerDeps) {
    this.askModel = deps.askModel ?? openAiAsker()
    this.askPool = deps.askPool ?? gatewayAsker(deps.store)
    this.askClaude = deps.askClaude === undefined ? claudeAsker() : deps.askClaude
    this.now = deps.now ?? Date.now
  }

  settings(): NamingSettings {
    return readNaming(this.deps.store)
  }

  /** Replaces the settings whole; an endpoint must be complete and its key a reference. */
  save(input: NamingSettings): NamingSettings {
    let llm: NamingLlm | null = null
    if (input.llm !== null) {
      const baseUrl = endpointUrl(input.llm.baseUrl)
      if (!baseUrl) throw new NamingError("the base URL is https, or http on loopback")
      const model = input.llm.model.trim()
      if (model === "") throw new NamingError("the endpoint needs a model")
      const key = keyReference(input.llm.key)
      if (!key) {
        throw new NamingError(
          "the key is an op:// reference or an environment variable's name, never the key itself",
        )
      }
      llm = { baseUrl, model, key }
    }
    const model = (input.model ?? "").trim()
    if (model !== "" && !/^[^\s/]+\/\S+$/.test(model)) {
      throw new NamingError("the model is one from the pool: <provider>/<model>")
    }
    const { model: _model, ...rest } = input
    const saved: NamingSettings = { ...rest, llm, ...(model === "" ? {} : { model }) }
    this.deps.store
      .query(
        "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(namingKey, JSON.stringify(saved))
    return saved
  }

  /** The model, then claude, as the settings say; the first usable name. */
  async name(instruction: string, limit: number): Promise<Named> {
    const settings = this.settings()
    const started = this.now()
    const failures: Array<string> = []
    const sources: Array<["model" | "claude", () => Promise<string>]> = []
    const pool = settings.model ?? ""
    if (pool !== "") {
      sources.push(["model", () => this.askPool(pool, instruction)])
    } else if (settings.llm !== null) {
      const llm = settings.llm
      sources.push(["model", () => this.askModel(llm, instruction)])
    }
    if (settings.fallback === "claude") {
      const claude = this.askClaude
      sources.push([
        "claude",
        claude ? () => claude(instruction) : () => Promise.reject(new Error("not available")),
      ])
    }
    if (sources.length === 0) throw new NamingError("naming has no model and no fallback")
    for (const [source, ask] of sources) {
      try {
        const title = cleanTitle(await ask(), limit)
        if (title !== "") return { title, ms: this.now() - started, source }
        failures.push(`${source}: answered with no usable name`)
      } catch (error) {
        failures.push(`${source}: ${error instanceof Error ? error.message : "failed"}`)
      }
    }
    throw new NamingFailed(failures.join("; "))
  }

  nameAgent(prompt: string): Promise<Named> {
    if (prompt.trim() === "") return Promise.reject(new NamingError("no prompt to name"))
    return this.name(agentInstruction(prompt), agentTitleMax)
  }

  nameTerminal(command: string, cwd: string): Promise<Named> {
    if (!nameable(command)) return Promise.reject(new NamingError("nothing to name"))
    return this.name(terminalInstruction(command, cwd), terminalTitleMax)
  }

  /**
   * Names a new terminal in the background and hands the name to `apply`.
   * Never rejects: a failure is a log line, and the terminal keeps the name
   * herdr-core gave it.
   */
  async later(
    what: string,
    named: () => Promise<Named>,
    apply: (title: string) => Promise<void>,
  ): Promise<void> {
    try {
      const { title, source, ms } = await named()
      await apply(title)
      this.deps.log?.(`naming: ${what} is "${title}" (${source}, ${ms} ms)`)
    } catch (error) {
      this.deps.log?.(
        `naming: ${what} was not named: ${error instanceof Error ? error.message : "failed"}`,
      )
    }
  }
}

/** The settings and the Test, as actions. */
const refusing = async <A>(run: () => A | Promise<A>): Promise<A> => {
  try {
    return await run()
  } catch (error) {
    if (error instanceof NamingError) throw new ActionError(error.message)
    throw error
  }
}

export function namingActions(namer: Namer): ReadonlyArray<LassoAction> {
  return [
    action({
      name: "get_naming",
      description:
        "How lasso names a new agent (from its prompt) and a new terminal (from its command and folder) when no title was given: the OpenAI-compatible endpoint asked first (llm: base URL, model, key reference; or null), the fallback (claude, or none), and whether agents and terminals are named.",
      method: "GET",
      path: "naming",
      run: () => namer.settings(),
    }),
    action({
      name: "update_naming",
      description:
        "Replace the naming settings whole: llm (an OpenAI-compatible endpoint: baseUrl, model, and key as an op:// reference or an environment variable's name; or null), fallback (claude: `claude -p` with no tools; none), agents and terminals (on or off).",
      method: "PUT",
      path: "naming",
      input: NamingSettings,
      run: (settings) => refusing(() => namer.save(settings)),
    }),
    action({
      name: "list_naming_models",
      description:
        "The models an OpenAI-compatible endpoint lists (GET <baseUrl>/models), for picking naming's model. The key is a reference; any id may be used.",
      method: "POST",
      path: "naming/models",
      input: Schema.Struct({ baseUrl: Schema.String, key: Schema.String }),
      run: ({ baseUrl, key }) =>
        refusing(async () => ({ models: await endpointModels(baseUrl, key) })),
    }),
    action({
      name: "test_naming",
      description:
        "Name a sample prompt as a new agent would be named, with the settings in force. Answers the title, how long it took and which source named it (model or claude).",
      method: "POST",
      path: "naming/test",
      input: Schema.Struct({ prompt: Schema.String }),
      run: ({ prompt }) =>
        refusing(async () => {
          try {
            return await namer.nameAgent(prompt)
          } catch (error) {
            if (error instanceof NamingFailed) throw new ActionError(error.message, 502)
            throw error
          }
        }),
    }),
  ]
}
