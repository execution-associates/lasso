// An agent on the Claude Agent SDK, billed to the API key throne hands it (the
// monthly API credits of the Console organization linked to the plan), never
// to the plan's own login. It runs as `throne sdk-run <dir>` in the agent's
// herdr-core terminal, so it is in the fleet like any agent:
//
//   <dir>/spec.json     what to run: folder, prompt, model, effort, resume (throne writes it)
//   <dir>/key           the API key, mode 600; read and removed at start
//   <dir>/events.jsonl  every SDK message, partial ones included, one per line
//   <dir>/state.json    its session id, whether a turn is running, its key's source
//   <dir>/control.sock  throne's follow-up messages and interrupts, one JSON per line
//
// The terminal shows a plain render of the conversation; throne's Chat view
// renders events.jsonl live. A line typed into the terminal is a message too.
// The runner reports its own status to herdr-core over OSC 7501, as Claude
// Code does (idle, working, done, error), so herdr-core's status is the one
// every view reads; state.json's `busy` is the runner's own bookkeeping.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { appendFileSync } from "node:fs"
import { join } from "node:path"
import { query, type SDKMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk"

export interface SdkSpec {
  readonly cwd: string
  readonly prompt: string
  readonly model?: string
  readonly effort?: string
  /** An SDK session to continue. */
  readonly resume?: string
}

export interface SdkState {
  readonly sessionId: string | null
  readonly busy: boolean
  readonly apiKeySource: string | null
  readonly error: string | null
  readonly pid: number
}

/** A queue of user messages the SDK reads as its prompt stream. */
export class Inbox implements AsyncIterable<SDKUserMessage> {
  private readonly items: Array<SDKUserMessage> = []
  private waiting: ((item: IteratorResult<SDKUserMessage>) => void) | undefined
  private closed = false

  push(text: string): void {
    const item: SDKUserMessage = {
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
    }
    const wake = this.waiting
    if (wake) {
      this.waiting = undefined
      wake({ value: item, done: false })
    } else this.items.push(item)
  }

  close(): void {
    this.closed = true
    this.waiting?.({ value: undefined, done: true })
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const item = this.items.shift()
        if (item) return Promise.resolve({ value: item, done: false })
        if (this.closed) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => {
          this.waiting = resolve
        })
      },
    }
  }
}

/**
 * An OSC 7501 status report, the way a program tells herdr-core what it is
 * doing: the state word, and a one-line message (base64, as the protocol has it).
 */
export function statusReport(state: "idle" | "working" | "done" | "error", message = ""): string {
  const msg = message.trim().split("\n")[0] ?? ""
  const fields = [`state=${state}`, "app=throne-sdk"]
  if (msg !== "") fields.push(`msg=${Buffer.from(msg, "utf8").toString("base64")}`)
  return `\x1b]7501;${fields.join(":")}\x1b\\`
}

/** What the terminal shows of one SDK message: plain text, the reply streaming in. */
export function renderPlain(message: SDKMessage): string {
  if (message.type === "stream_event") {
    const event = message.event as {
      type: string
      delta?: { type: string; text?: string }
      content_block?: { type: string; name?: string }
    }
    if (message.parent_tool_use_id !== null) return ""
    if (event.type === "content_block_delta" && event.delta?.type === "text_delta")
      return event.delta.text ?? ""
    if (event.type === "content_block_start" && event.content_block?.type === "tool_use")
      return `\n⏺ ${event.content_block.name ?? "tool"}\n`
    if (event.type === "message_stop") return "\n"
    return ""
  }
  if (message.type === "result") return "\n— done —\n\n"
  return ""
}

/** A finished turn's one line for the status: its error when it failed, else nothing. */
function resultLine(message: SDKMessage): string {
  if (message.type !== "result" || message.subtype === "success") return ""
  const errors = (message as { errors?: ReadonlyArray<string> }).errors
  return errors?.[0] ?? message.subtype.replaceAll("_", " ")
}

export async function runSdkAgent(dir: string): Promise<number> {
  const spec = JSON.parse(await readFile(join(dir, "spec.json"), "utf8")) as SdkSpec
  const keyFile = join(dir, "key")
  const key = (await readFile(keyFile, "utf8").catch(() => "")).trim()
  await rm(keyFile, { force: true })
  const eventsFile = join(dir, "events.jsonl")
  let state: SdkState = {
    sessionId: spec.resume ?? null,
    busy: false,
    apiKeySource: null,
    error: null,
    pid: process.pid,
  }
  const save = async (next: Partial<SdkState>) => {
    state = { ...state, ...next }
    await writeFile(join(dir, "state.json"), JSON.stringify(state))
  }
  const report = (state: Parameters<typeof statusReport>[0], message?: string) =>
    process.stdout.write(statusReport(state, message))
  if (key === "") {
    await save({ error: "no API key: set the Claude API key in Settings › Models" })
    report("error", "no Claude API key was handed over")
    process.stdout.write("No Claude API key was handed over; nothing runs.\n")
    return 2
  }

  const inbox = new Inbox()
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined) env[name] = value
  }
  // Only the key bills: the plan's login is never offered.
  delete env.CLAUDE_CODE_OAUTH_TOKEN
  env.ANTHROPIC_API_KEY = key
  const session = query({
    prompt: inbox,
    options: {
      cwd: spec.cwd,
      env,
      includePartialMessages: true,
      systemPrompt: { type: "preset", preset: "claude_code" },
      settingSources: ["user", "project", "local"],
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      ...(spec.model ? { model: spec.model } : {}),
      ...(spec.effort ? { effort: spec.effort as "low" | "medium" | "high" | "max" } : {}),
      ...(spec.resume ? { resume: spec.resume } : {}),
      ...(Bun.which("claude") ? { pathToClaudeCodeExecutable: Bun.which("claude")! } : {}),
    },
  })

  // A turn stopped on request ends idle, as Claude Code's does after Escape, not on an error.
  let interrupted = false
  const turn = async (text: string) => {
    if (text.trim() === "") return
    process.stdout.write(`\n› ${text}\n\n`)
    report("working")
    await save({ busy: true })
    inbox.push(text)
  }

  await mkdir(dir, { recursive: true })
  const control = Bun.listen<{ buffer: string }>({
    unix: join(dir, "control.sock"),
    socket: {
      open: (socket) => {
        socket.data = { buffer: "" }
      },
      data: (socket, chunk) => {
        socket.data.buffer += new TextDecoder().decode(chunk)
        let at = socket.data.buffer.indexOf("\n")
        while (at >= 0) {
          const line = socket.data.buffer.slice(0, at)
          socket.data.buffer = socket.data.buffer.slice(at + 1)
          at = socket.data.buffer.indexOf("\n")
          let command: { type?: string; text?: string } = {}
          try {
            command = JSON.parse(line)
          } catch {
            continue
          }
          if (command.type === "user" && typeof command.text === "string") void turn(command.text)
          else if (command.type === "interrupt") {
            interrupted = true
            void session.interrupt().catch(() => undefined)
          }
        }
      },
    },
  })

  // A line typed into the terminal is a message too.
  void (async () => {
    let pending = ""
    for await (const chunk of process.stdin) {
      pending += new TextDecoder().decode(chunk as Uint8Array)
      let at = pending.indexOf("\n")
      while (at >= 0) {
        void turn(pending.slice(0, at))
        pending = pending.slice(at + 1)
        at = pending.indexOf("\n")
      }
    }
  })()

  if (spec.prompt.trim() !== "") await turn(spec.prompt)
  else {
    report("idle")
    process.stdout.write("Waiting for a message.\n")
  }

  let code = 0
  let spentSoFar = 0
  try {
    for await (const message of session) {
      appendFileSync(eventsFile, `${JSON.stringify(message)}\n`)
      process.stdout.write(renderPlain(message))
      if (message.type === "system" && message.subtype === "init") {
        const source = (message as { apiKeySource?: string }).apiKeySource ?? null
        await save({ sessionId: message.session_id, apiKeySource: source })
        if (source !== "ANTHROPIC_API_KEY") {
          // Anything else would draw on the plan's limits, not the credits.
          await save({
            error: `Claude Code billed ${source ?? "an unknown source"}, not the API key`,
          })
          report(
            "error",
            `this session would bill ${source ?? "an unknown source"}, not the API key`,
          )
          process.stdout.write(`Stopped: this session would bill ${source}, not the API key.\n`)
          code = 3
          break
        }
      }
      if (message.type === "result") {
        if (interrupted) report("idle")
        else report(message.subtype === "success" ? "done" : "error", resultLine(message))
        interrupted = false
        await save({ busy: false })
        // What the turn cost, for the footer's credits when no Admin key reads the organization's.
        // total_cost_usd runs up over the session's turns: keep what this turn added.
        const total = (message as { total_cost_usd?: number }).total_cost_usd
        const usd = typeof total === "number" ? total - spentSoFar : 0
        if (typeof total === "number") spentSoFar = Math.max(spentSoFar, total)
        if (usd > 0)
          appendFileSync(join(dir, "spend.jsonl"), `${JSON.stringify({ at: Date.now(), usd })}\n`)
      }
    }
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    await save({ error: text, busy: false })
    report("error", text)
    process.stdout.write(`\n${text}\n`)
    code = 1
  } finally {
    inbox.close()
    control.stop(true)
    await rm(join(dir, "control.sock"), { force: true })
  }
  await save({ busy: false })
  return code
}
