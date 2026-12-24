// Naming: an agent started with no title is named from its prompt, and a
// terminal started with no title from its command and folder, so the rail
// shows what each one is rather than "claude" or the start of a pasted
// paragraph. A port of today's throne (`autotitle.go`, `terminaltitle.go`,
// `llm.go`).
//
// The name comes from the OpenAI-compatible endpoint set for it (a base URL,
// a model and a key reference, today's throne's `llm` setting) when one is set,
// then, as today's throne does, from the first agent CLI on this machine that
// answers: claude, codex, opencode, omp, pi, each one non-interactive turn from
// the home folder. Each source's failure is one line of the error, never
// fatal: a start never waits for a name. The name is the terminal's `throne.title` label, set in the background
// once it is known, and never over a title someone gave.
import type { Db } from "@throne/chat-server/pg"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import { type NamingLlm, NamingSettings } from "@throne/protocol"
import { Schema } from "effect"
import { action, ActionError, type ThroneAction } from "./actions.ts"
import { resolveRef } from "./secrets.ts"

export type { NamingSettings }

/** What a throne that was never told starts with: claude names both. */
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
/** One other CLI's turn: generous, since a first launch loads config and MCP servers. */
export const cliTimeoutMs = 90_000

/** The CLIs asked after the endpoint, in order, as today's throne asks them. */
export const cliChain = ["claude", "codex", "opencode", "omp", "pi"] as const
export type Cli = (typeof cliChain)[number]
/** Each CLI's one-turn mode; the instruction follows as the last argument. */
const cliArgs: Record<Exclude<Cli, "claude">, ReadonlyArray<string>> = {
  // --skip-git-repo-check: it runs from the home folder, which is no repo.
  codex: ["exec", "--skip-git-repo-check"],
  opencode: ["run"],
  omp: ["-p"],
  pi: ["-p"],
}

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

/** Names an agent already at work: from what was said in its session, not its first prompt alone. */
export function conversationInstruction(conversation: string): string {
  return `Name the coding session below, for display in a list of running agents.

Rules:
- 3 to 6 words, at most ${agentTitleMax} characters.
- Say what the work IS, specifically enough to tell it apart from similar work.
- No trailing punctuation, no quotes, no markdown.
- Reply with the name alone: no preamble, no explanation, no alternatives.
- Do NOT continue the work, read any files, or use any tools.

Session:
${conversation.trim()}`
}

/** A transcript record's own words: a string, or its text blocks; never tool calls or results. */
const wordsOf = (content: unknown): string => {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .flatMap((block) =>
      block !== null &&
      typeof block === "object" &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
        ? [(block as { text: string }).text]
        : [],
    )
    .join("\n")
}

/**
 * What the person and the agent said in a Claude Code transcript's records, as
 * `Person:`/`Agent:` lines, its start and its end kept when it runs past the
 * excerpt: the start says what the work was, the end where it went.
 */
export function conversationOf(records: ReadonlyArray<unknown>): string {
  const lines: Array<string> = []
  for (const record of records) {
    if (record === null || typeof record !== "object") continue
    const { type, message, isMeta } = record as {
      type?: unknown
      message?: { content?: unknown }
      isMeta?: unknown
    }
    if ((type !== "user" && type !== "assistant") || isMeta === true) continue
    const words = wordsOf(message?.content)
      // Harness notes and command wrappers are not what was said.
      .replace(/<(system-reminder|command-[a-z-]+|local-command-[a-z-]+)>[\s\S]*?<\/\1>/g, "")
      .replace(/\s+/g, " ")
      .trim()
    if (words === "") continue
    lines.push(`${type === "user" ? "Person" : "Agent"}: ${cut(words, 600)}`)
  }
  const text = lines.join("\n")
  if (text.length <= excerptLimit) return text
  const half = Math.floor(excerptLimit / 2)
  return `${text.slice(0, half)}\n…\n${text.slice(-half)}`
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

export async function readNaming(store: Db): Promise<NamingSettings> {
  const row = await store.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", namingKey)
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
/** Asks one of the other CLIs; its stdout. */
export type AskCli = (cli: Exclude<Cli, "claude">, instruction: string) => Promise<string>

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
    const headers: Record<string, string> = { "content-type": "application/json" }
    if (llm.key !== "") headers.authorization = `Bearer ${await endpointKey(llm.key)}`
    const answer = await fetch(`${llm.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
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
  const ref = key.trim() === "" ? "" : keyReference(key)
  if (!url) throw new NamingError("the base URL is https, or http on loopback")
  if (ref === null)
    throw new NamingError("the key is an op:// reference or an environment variable's name")
  const answer = await fetch(`${url}/models`, {
    headers: ref === "" ? {} : { authorization: `Bearer ${await endpointKey(ref)}` },
    signal: AbortSignal.timeout(10_000),
  })
  if (!answer.ok) throw new NamingError(`the endpoint answered ${answer.status}`)
  const body = (await answer.json().catch(() => ({}))) as { data?: Array<{ id?: unknown }> }
  return (body.data ?? [])
    .map((one) => one.id)
    .filter((id): id is string => typeof id === "string")
    .toSorted()
}

/** Where the CLIs install, searched after PATH: a service's PATH is short. */
const installDirs = [
  ".local/bin",
  ".local/share/mise/shims",
  ".bun/bin",
  ".claude/local",
  ".opencode/bin",
  ".cargo/bin",
  "go/bin",
]

/** Where a CLI is: PATH, then where it installs. */
export function cliBin(name: string): string | undefined {
  const home = homedir()
  const path = [process.env.PATH ?? "", ...installDirs.map((dir) => join(home, dir))].join(":")
  return Bun.which(name, { PATH: path }) ?? undefined
}

export const claudeBin = (): string | undefined => cliBin("claude")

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
  model: string | undefined = process.env.THRONE_NAMING_CLAUDE_MODEL || "haiku",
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

/**
 * The other CLIs, as today's throne runs them: the instruction as the last
 * argument (argv, so nothing is quoted), from the home folder, without the
 * Claude Code session markers, ended with whatever it started after `timeoutMs`.
 */
export function cliAsker(timeoutMs = cliTimeoutMs): AskCli {
  return async (cli, instruction) => {
    const bin = cliBin(cli)
    if (!bin) throw new Error("not installed")
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !sessionMarkers.includes(key)) env[key] = value
    }
    const proc = Bun.spawn([bin, ...cliArgs[cli], instruction], {
      cwd: homedir(),
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      detached: true,
    })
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

export interface NamerDeps {
  readonly store: Db
  /** The naming endpoint; `openAiAsker()` when not given. */
  readonly askModel?: AskModel
  /** `claude -p`; `claudeAsker()` when not given, none when null. */
  readonly askClaude?: AskClaude | null
  /** The other CLIs; `cliAsker()` when not given. */
  readonly askCli?: AskCli
  /** Which CLIs are asked after the endpoint, in order; all five when not given. */
  readonly chain?: ReadonlyArray<Cli>
  readonly log?: (line: string) => void
  readonly now?: () => number
}

export interface Named {
  readonly title: string
  readonly ms: number
  /** "model" for the endpoint, else the CLI that named it. */
  readonly source: "model" | Cli
}

/** A refusal of what was asked: a 400. */
export class NamingError extends Error {}
/** Every source was asked and none named it: a 502. */
export class NamingFailed extends NamingError {}

export class Namer {
  private readonly askModel: AskModel
  private readonly askClaude: AskClaude | null
  private readonly askCli: AskCli
  private readonly chain: ReadonlyArray<Cli>
  private readonly now: () => number

  constructor(private readonly deps: NamerDeps) {
    this.askModel = deps.askModel ?? openAiAsker()
    this.askClaude = deps.askClaude === undefined ? claudeAsker() : deps.askClaude
    this.askCli = deps.askCli ?? cliAsker()
    this.chain = deps.chain ?? cliChain
    this.now = deps.now ?? Date.now
  }

  settings(): Promise<NamingSettings> {
    return readNaming(this.deps.store)
  }

  /** Replaces the settings whole; an endpoint's key is a reference, or empty for none. */
  async save(input: NamingSettings): Promise<NamingSettings> {
    let llm: NamingLlm | null = null
    if (input.llm !== null) {
      const baseUrl = endpointUrl(input.llm.baseUrl)
      if (!baseUrl) throw new NamingError("the base URL is https, or http on loopback")
      // No model yet is a draft, as today's throne holds one: kept, and asked for nothing.
      const model = input.llm.model.trim()
      // Empty sends no Authorization header (a local llama.cpp or Ollama), as today's throne.
      const key = input.llm.key.trim() === "" ? "" : keyReference(input.llm.key)
      if (key === null) {
        throw new NamingError(
          "the key is an op:// reference or an environment variable's name, never the key itself",
        )
      }
      llm = { baseUrl, model, key }
    }
    const saved: NamingSettings = {
      llm,
      fallback: input.fallback,
      agents: input.agents,
      terminals: input.terminals,
    }
    await this.deps.store.run(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      namingKey,
      JSON.stringify(saved),
    )
    return saved
  }

  /** The endpoint, then each CLI in turn, as the settings say; the first usable name. */
  async name(instruction: string, limit: number): Promise<Named> {
    const settings = await this.settings()
    const started = this.now()
    const failures: Array<string> = []
    const sources: Array<["model" | Cli, () => Promise<string>]> = []
    if (settings.llm !== null && settings.llm.model !== "") {
      const llm = settings.llm
      sources.push(["model", () => this.askModel(llm, instruction)])
    }
    // "claude" (the stored default) is the CLI chain, as today's throne always asks it.
    if (settings.fallback === "claude") {
      for (const cli of this.chain) {
        if (cli === "claude") {
          const claude = this.askClaude
          sources.push([
            "claude",
            claude ? () => claude(instruction) : () => Promise.reject(new Error("not available")),
          ])
        } else sources.push([cli, () => this.askCli(cli, instruction)])
      }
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

  /** An agent at work, from its conversation (`conversationOf`). */
  nameConversation(conversation: string): Promise<Named> {
    if (conversation.trim() === "") return Promise.reject(new NamingError("nothing said to name"))
    return this.name(conversationInstruction(conversation), agentTitleMax)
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

export function namingActions(namer: Namer): ReadonlyArray<ThroneAction> {
  return [
    action({
      name: "get_naming",
      description:
        "How throne names a new agent (from its prompt) and a new terminal (from its command and folder) when no title was given: the OpenAI-compatible endpoint asked first (llm: base URL, model, key reference; or null), then (fallback: claude) the first agent CLI on this machine that answers: claude, codex, opencode, omp, pi; fallback none asks the endpoint alone. agents and terminals say whether each is named.",
      method: "GET",
      path: "naming",
      run: () => namer.settings(),
    }),
    action({
      name: "update_naming",
      description:
        "Replace the naming settings whole: llm (an OpenAI-compatible endpoint: baseUrl, model, and key as an op:// reference or an environment variable's name; or null), fallback (claude: then the local agent CLIs, claude, codex, opencode, omp, pi, in turn; none: the endpoint alone), agents and terminals (on or off).",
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
        "Name a sample prompt as a new agent would be named, with the settings in force. Answers the title, how long it took and which source named it (model for the endpoint, else the CLI: claude, codex, opencode, omp or pi).",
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
