// A Claude Code session as the chat view draws it, read from the session's
// transcript: the JSONL records Claude Code writes to
// ~/.claude/projects/<encoded cwd>/<session>.jsonl, which the server pages
// out as they are (`GET /api/terminals/<address>/transcript`, owed). Only
// what the chat shows is read; any record or block it does not know is
// skipped, so a newer Claude Code never breaks the view.
import { isOmpAgent, mainTurnEnded, onlyBackgroundShells, type Terminal } from "@throne/protocol"
import { Schema } from "effect"

/** Only a local foreground turn needs throne's editable queue. If the chat
 * hasn't read far enough, the server looks further back to drain the queue. */
export function shouldQueueChat(terminal: Terminal, records?: ReadonlyArray<unknown>): boolean {
  if (
    terminal.status?.state !== "working" ||
    terminal.labels["throne.sdk"] ||
    terminal.address.includes("/")
  )
    return false
  if (terminal.queued?.length) return true
  // omp takes steering input even while waiting on a job. Don't pass older messages.
  if (isOmpAgent(terminal) || onlyBackgroundShells(terminal)) return false
  if (terminal.program === "claude" && records) {
    for (let i = records.length - 1; i >= 0; i--) {
      const ended = mainTurnEnded(records[i], terminal.statusMs)
      if (ended !== undefined) return !ended
    }
  }
  return true
}

export const Todo = Schema.Struct({
  text: Schema.String,
  phase: Schema.optionalKey(Schema.String),
  state: Schema.Literals(["done", "active", "pending"]),
})
export type Todo = typeof Todo.Type

/** One event of a session: what the person wrote, a reply, thinking, a tool call, a subagent's task, the todos. */
export const ChatEvent = Schema.Struct({
  kind: Schema.Literals([
    "user",
    "text",
    "thinking",
    "tool",
    "task",
    "todos",
    "spawn",
    "turnEnd",
    "interrupted",
    "note",
  ]),
  text: Schema.optionalKey(Schema.String),
  /** A note that is a command the session ran itself, or its answer: no part of the model's work. */
  command: Schema.optionalKey(Schema.Boolean),
  seconds: Schema.optionalKey(Schema.Number),
  /** The model a subagent runs on, as Claude Code resolved or was asked for it. */
  model: Schema.optionalKey(Schema.String),
  /** A tool's name (Read, Bash, Edit, Write, Grep, TodoWrite) and what it acted on. */
  name: Schema.optionalKey(Schema.String),
  target: Schema.optionalKey(Schema.String),
  summary: Schema.optionalKey(Schema.String),
  input: Schema.optionalKey(Schema.String),
  output: Schema.optionalKey(Schema.String),
  diff: Schema.optionalKey(Schema.String),
  added: Schema.optionalKey(Schema.Number),
  removed: Schema.optionalKey(Schema.Number),
  todos: Schema.optionalKey(Schema.Array(Todo)),
  tools: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ name: Schema.String, target: Schema.String, summary: Schema.String }),
    ),
  ),
  address: Schema.optionalKey(Schema.String),
  files: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ path: Schema.String, added: Schema.Number, removed: Schema.Number }),
    ),
  ),
  /** The tool call a tool event answers to, while its result is awaited. */
  id: Schema.optionalKey(Schema.String),
  /** When it was written (ms since the epoch), from its record's timestamp. */
  at: Schema.optionalKey(Schema.Number),
  /** The reply's message id, for an assistant's block: what a live stream of it gives way to. */
  message: Schema.optionalKey(Schema.String),
  /** A tool call's result arrived (its call is no longer running). */
  done: Schema.optionalKey(Schema.Boolean),
  /** A tool call's result was an error. */
  failed: Schema.optionalKey(Schema.Boolean),
  /** Images the person pasted, or a tool's result carried (screenshots): where each one's bytes are. */
  images: Schema.optionalKey(Schema.Array(Schema.String)),
  /** What the person wrote while the agent worked, which Claude Code hands it inside the running turn. */
  midTurn: Schema.optionalKey(Schema.Boolean),
})
export type ChatEvent = typeof ChatEvent.Type

/** The owed endpoint's answer: the records after `after`, and the cursor to ask from next. */
export const TranscriptPage = Schema.Struct({
  records: Schema.Array(Schema.Unknown),
  cursor: Schema.String,
  /** For a tail or a backward read: where the page before it ends; null at the first record. */
  older: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
export type TranscriptPage = typeof TranscriptPage.Type

type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined)

const firstLine = (text: string, max = 96): string => {
  const line =
    text
      .split("\n")
      .find((one) => one.trim() !== "")
      ?.trim() ?? ""
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** The text of a tool result or a message's content, whichever form it came in. */
const textOf = (content: unknown): string => {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((block) => (isObject(block) && block.type === "text" ? (str(block.text) ?? "") : ""))
    .filter((text) => text !== "")
    .join("\n")
}

/**
 * The images a content array holds, each as the server's ref to its bytes
 * (`throne_image`: a page never carries an image's base64), made a URL by `src`.
 */
const imagesOf = (content: unknown, src: ((ref: string) => string) | undefined): Array<string> =>
  src === undefined || !Array.isArray(content)
    ? []
    : content.flatMap((block) =>
        isObject(block) && block.type === "image" && typeof block.throne_image === "string"
          ? [src(block.throne_image)]
          : [],
      )

const shortPath = (path: string, cwd: string | null): string =>
  cwd !== null && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path

/** What a tool acted on, as one short line. */
const targetOf = (name: string, input: Json, cwd: string | null): string => {
  const path = str(input.file_path) ?? str(input.notebook_path) ?? str(input.path)
  if (path !== undefined && name !== "Grep" && name !== "Glob") return shortPath(path, cwd)
  return (
    str(input.command) ??
    str(input.pattern) ??
    str(input.url) ??
    str(input.query) ??
    str(input.description) ??
    str(input.prompt) ??
    ""
  )
}

const todoState = (status: unknown): Todo["state"] =>
  status === "completed" ? "done" : status === "in_progress" ? "active" : "pending"

const todosOf = (items: ReadonlyArray<unknown>): ReadonlyArray<Todo> =>
  items.filter(isObject).map((todo) => ({
    text: str(todo.content) ?? str(todo.activeForm) ?? "",
    state: todoState(todo.status),
    ...(typeof todo.phase === "string" ? { phase: todo.phase } : {}),
  }))

const lines = (text: string) => (text === "" ? [] : text.split("\n"))

/** An Edit's or MultiEdit's change as a small unified diff, with its counts. */
const editDiff = (input: Json): { diff: string; added: number; removed: number } | undefined => {
  const edits: ReadonlyArray<Json> = Array.isArray(input.edits)
    ? input.edits.filter(isObject)
    : str(input.old_string) !== undefined || str(input.new_string) !== undefined
      ? [input]
      : []
  if (edits.length === 0) return undefined
  const out: Array<string> = []
  let added = 0
  let removed = 0
  for (const edit of edits) {
    const before = lines(str(edit.old_string) ?? "")
    const after = lines(str(edit.new_string) ?? "")
    out.push(`@@ -${before.length} +${after.length} @@`)
    for (const line of before) out.push(`-${line}`)
    for (const line of after) out.push(`+${line}`)
    removed += before.length
    added += after.length
  }
  return { diff: out.join("\n"), added, removed }
}

/** A file plan mode writes its plan to: `~/.claude/plans/<name>.md`. */
const isPlanFile = (path: string) => /\/\.claude\/plans\/[^/]+\.md$/.test(path)

/** A file's text after an Edit or MultiEdit, its replacements made in order. */
const applyEdits = (text: string, input: Json): string => {
  const edits: ReadonlyArray<Json> = Array.isArray(input.edits)
    ? input.edits.filter(isObject)
    : [input]
  let out = text
  for (const edit of edits) {
    const before = str(edit.old_string) ?? ""
    const after = str(edit.new_string) ?? ""
    if (before === "") continue
    out =
      edit.replace_all === true ? out.split(before).join(after) : out.replace(before, () => after)
  }
  return out
}

const interruptedText = /^\[Request interrupted by user/

/**
 * What the person wrote, as they wrote it: Claude Code wraps what was pasted
 * into its prompt in `<pasted_content id="…">…</pasted_content>`, which is
 * its bookkeeping, not their words. Its closing tag can carry the id too.
 */
export const ownWords = (text: string): string =>
  text.replace(/<pasted_content\b[^>]*>\n?([\s\S]*?)\n?<\/pasted_content\b[^>]*>/g, "$1").trim()

/** A slash command or its output, as Claude Code records them in the person's turn. */
const commandNote = (text: string): string | undefined => {
  const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(text)?.[1]
  if (name !== undefined) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim()
    return args ? `${name.trim()} ${args}` : name.trim()
  }
  const output = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(text)?.[1]
  return output !== undefined ? firstLine(output) || undefined : undefined
}

const MAX_ANSWER = 8000

/**
 * A command the session ran itself, and what it answered the person alone: a
 * plugin's (`/buddies list`) is a system record, whole, since no turn repeats it.
 */
const localCommand = (record: Record<string, unknown>): string | undefined => {
  if (record.type !== "system" || record.subtype !== "local_command") return undefined
  const content = str(record.content) ?? ""
  const output = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(content)?.[1]
  if (output === undefined) return commandNote(content)
  // oxlint-disable-next-line no-control-regex
  const plain = output.replace(/\x1b\[[0-9;]*m/g, "").trimEnd()
  return plain.trim() === "" ? undefined : plain.slice(0, MAX_ANSWER)
}

const taskTag = (text: string, name: string) =>
  new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim() ?? ""

/**
 * A background task's notice, which Claude Code hands the session as a user
 * turn (`origin.kind: "task-notification"`): one quiet line saying what ended,
 * never the person's message. Its event line, when it has one, follows.
 */
export const taskNote = (record: Record<string, unknown>, text: string): string | undefined => {
  const origin = isObject(record.origin) ? record.origin : undefined
  if (origin?.kind !== "task-notification" && !text.trimStart().startsWith("<task-notification>"))
    return undefined
  const summary =
    taskTag(text, "summary") || `Background task ${taskTag(text, "status") || "finished"}`
  const event = firstLine(taskTag(text, "event"))
  return event ? `${summary} · ${event}` : summary
}

/**
 * What the person sent while the agent was working: Claude Code records it
 * as a `queued_command` attachment, absorbed into the running turn, never as
 * a user turn of its own. Only their own words count: typed (`human`) or
 * sent through a plugin as them (throne's Chat composer); a channel's post, a
 * peer's message or a task's notice is not theirs.
 */
const queuedPrompt = (record: Json): Json | undefined => {
  if (record.type !== "attachment" || !isObject(record.attachment)) return undefined
  const attachment = record.attachment
  if (attachment.type !== "queued_command") return undefined
  if (attachment.commandMode !== undefined && attachment.commandMode !== "prompt") return undefined
  const origin = isObject(attachment.origin) ? attachment.origin : undefined
  const own = origin?.kind === "human" || (origin?.kind === "plugin" && origin.asUser === true)
  return own ? attachment : undefined
}

/** A task's notice Claude Code queued into a running turn, as its text. */
const queuedNotice = (record: Json): string | undefined => {
  if (record.type !== "attachment" || !isObject(record.attachment)) return undefined
  const { type, prompt } = record.attachment
  return type === "queued_command" &&
    typeof prompt === "string" &&
    prompt.trimStart().startsWith("<task-notification>")
    ? prompt
    : undefined
}

/**
 * The subagent a SendMessage result resumed, from its tool result or, when a
 * record lacks that, the JSON its text carries.
 */
const resumedAgent = (result: Json | undefined, content: unknown): string | undefined => {
  const named = str(result?.resumedAgentId)
  if (named !== undefined) return named
  const text = textOf(content).trim()
  if (!text.startsWith("{") || !text.includes("resumedAgentId")) return undefined
  try {
    const parsed: unknown = JSON.parse(text)
    return isObject(parsed) ? str(parsed.resumedAgentId) : undefined
  } catch {
    return undefined
  }
}

/**
 * The chat a session's records make, oldest first. A tool's result is joined
 * to its call; a subagent's own records (side chains) and Claude Code's meta
 * turns are left out.
 */
export const chatOfRecords = (
  records: ReadonlyArray<unknown>,
  cwd: string | null = null,
  /** Where an image's bytes are, by its ref; without it images are left out. */
  imageSrc?: (ref: string) => string,
): ReadonlyArray<ChatEvent> => {
  const events: Array<ChatEvent> = []
  const calls = new Map<string, number>()
  // A background launch returns before its work ends. Each child of one
  // omp call has its own job id; Claude also names the original tool use.
  const jobs = new Map<string, number>()
  // Claude's subagents by agent id, and what each SendMessage asked: a
  // SendMessage that resumes a finished subagent starts it running again.
  const agents = new Map<
    string,
    { readonly name?: string; readonly text?: string; readonly model?: string }
  >()
  const sends = new Map<string, string>()
  // Plan mode's plan file as its Write and Edits left it: newer Claude Code
  // calls ExitPlanMode with no input, the plan only in that file.
  let plan: { path: string; text: string } | undefined
  const finish = (at: number | undefined, summary: string) => {
    if (at === undefined || events[at]?.kind !== "task") return
    events[at] = { ...events[at], done: true, summary }
  }
  // A task's notice ends the subagent (or shell) it names, unless it says it still runs.
  const ended = (whole: string, notice: string) => {
    const job = taskTag(whole, "task-id")
    const status = taskTag(whole, "status")
    if (status === "running" || status === "in_progress") return
    // A resumed subagent keeps its agent id: a notice naming an earlier call
    // ends that call's row, never the run going on now.
    const use = taskTag(whole, "tool-use-id")
    const at = jobs.get(job)
    if (at !== undefined && (use === "" || events[at]?.id === use)) {
      finish(at, notice)
      jobs.delete(job)
    } else finish(calls.get(use), notice)
  }
  for (const record of records) {
    if (!isObject(record) || record.isSidechain === true) continue
    if (record.type === "throne-agent-end") {
      const job = str(record.id) ?? ""
      finish(jobs.get(job), str(record.status) ?? "finished")
      jobs.delete(job)
      continue
    }
    if (record.type === "throne-agents-end") {
      for (const at of jobs.values()) finish(at, "session ended")
      jobs.clear()
      continue
    }
    if (record.isMeta === true) continue
    const message = isObject(record.message) ? record.message : undefined
    const stamp = typeof record.timestamp === "string" ? Date.parse(record.timestamp) : Number.NaN
    const said = record.type === "assistant" && message ? str(message.id) : undefined
    const push = (event: ChatEvent) =>
      events.push({
        ...event,
        ...(Number.isFinite(stamp) ? { at: stamp } : {}),
        ...(said === undefined ? {} : { message: said }),
      })
    // A notice that arrived mid-turn is absorbed into it as a queued command:
    // it says nothing in the chat, but what it names has ended.
    const absorbed = queuedNotice(record)
    if (absorbed !== undefined) {
      ended(absorbed, taskNote(record, absorbed) ?? "finished")
      continue
    }
    const queued = queuedPrompt(record)
    if (queued !== undefined) {
      const prompt = queued.prompt
      const text = ownWords(typeof prompt === "string" ? prompt : textOf(prompt))
      const pasted = imagesOf(prompt, imageSrc)
      if (text !== "" || pasted.length > 0)
        push({
          kind: "user",
          text,
          midTurn: true,
          ...(pasted.length > 0 ? { images: pasted } : {}),
        })
      continue
    }
    const ran = localCommand(record)
    if (ran !== undefined) {
      push({ kind: "note", text: ran, command: true })
      continue
    }
    if (record.type === "user" && message) {
      const content = message.content
      const whole =
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content
                .filter(isObject)
                .map((block) => (block.type === "text" ? (str(block.text) ?? "") : ""))
                .join("")
            : ""
      // Claude Code's own summary of a compacted conversation, written as a
      // user turn: one quiet line, never the person's message.
      if (record.isCompactSummary === true) {
        push({ kind: "note", text: "Earlier conversation summarized to free context" })
        continue
      }
      const notice = taskNote(record, whole)
      if (notice !== undefined) {
        ended(whole, notice)
        push({ kind: "note", text: notice })
        continue
      }
      if (typeof content === "string") {
        if (interruptedText.test(content)) push({ kind: "interrupted" })
        else {
          const note = commandNote(content)
          if (note !== undefined) push({ kind: "note", text: note })
          else if (content.trim() !== "") push({ kind: "user", text: ownWords(content) })
        }
        continue
      }
      if (!Array.isArray(content)) continue
      const from = events.length
      for (const block of content) {
        if (!isObject(block)) continue
        if (block.type === "tool_result") {
          const id = str(block.tool_use_id) ?? ""
          const at = calls.get(id)
          const failed = block.is_error === true
          if (!failed && Array.isArray(block.throne_todos)) {
            const snapshot = { kind: "todos", todos: todosOf(block.throne_todos) } as const
            // A tail page can begin between the call and its result.
            if (at === undefined) push(snapshot)
            else {
              const call = events[at]!
              events[at] = {
                ...snapshot,
                ...(call.at === undefined ? {} : { at: call.at }),
                ...(call.message === undefined ? {} : { message: call.message }),
              }
            }
            continue
          }
          if (!failed && Array.isArray(block.throne_agents)) {
            let index = at
            for (const agent of block.throne_agents) {
              if (!isObject(agent) || typeof agent.id !== "string") continue
              const task = {
                kind: "task",
                id,
                name: agent.id,
                text: str(agent.text) ?? "",
                summary: "working",
              } as const
              if (
                index !== undefined &&
                events[index]?.kind === "task" &&
                events[index]?.id === id
              ) {
                jobs.set(agent.id, index)
                events[index] = {
                  ...events[index],
                  ...task,
                  text: task.text || events[index]!.text || "",
                }
                index++
              } else {
                jobs.set(agent.id, events.length)
                push(task)
              }
            }
            continue
          }
          const result = isObject(record.toolUseResult) ? record.toolUseResult : undefined
          if (
            !failed &&
            result?.status === "async_launched" &&
            typeof result.agentId === "string"
          ) {
            const model = str(result.resolvedModel)
            const ran = model === undefined ? {} : { model }
            if (at === undefined && typeof result.description === "string") {
              jobs.set(result.agentId, events.length)
              push({ kind: "task", id, text: result.description, summary: "working", ...ran })
            } else if (at !== undefined && events[at]?.kind === "task") {
              jobs.set(result.agentId, at)
              events[at] = { ...events[at], ...ran }
            }
            const task = events[jobs.get(result.agentId) ?? -1]
            agents.set(result.agentId, {
              ...(task?.name ? { name: task.name } : {}),
              ...(task?.text ? { text: task.text } : {}),
              ...(task?.model ? { model: task.model } : {}),
            })
            continue
          }
          const resumed = failed ? undefined : resumedAgent(result, block.content)
          if (resumed !== undefined) {
            // A result read again must not reopen the run its notice ended.
            if (at !== undefined && events[at]?.kind === "task") continue
            const known = agents.get(resumed)
            const call = at === undefined ? undefined : events[at]
            const task: ChatEvent = {
              kind: "task",
              id,
              ...(known?.name ? { name: known.name } : {}),
              ...(known?.model ? { model: known.model } : {}),
              text: sends.get(id) || known?.text || "a subagent",
              summary: "working",
              ...(call?.at === undefined ? {} : { at: call.at }),
              ...(call?.message === undefined ? {} : { message: call.message }),
            }
            // Only a stopped subagent is resumed: whatever row it had is over.
            const before = jobs.get(resumed)
            if (before !== undefined && events[before]?.done !== true) finish(before, "finished")
            if (at === undefined) {
              jobs.set(resumed, events.length)
              push(task)
            } else {
              jobs.set(resumed, at)
              events[at] = task
            }
            continue
          }
          if (at === undefined) continue
          const model = str(result?.resolvedModel)
          if (events[at]?.kind === "task" && model !== undefined)
            events[at] = { ...events[at]!, model }
          const call = events[at]!
          if (call.kind === "task" && typeof result?.agentId === "string")
            agents.set(result.agentId, {
              ...(call.name ? { name: call.name } : {}),
              ...(call.text ? { text: call.text } : {}),
              ...(call.model ? { model: call.model } : {}),
            })
          const output = textOf(block.content)
          if (call.kind === "task") {
            const summary = firstLine(output) || (failed ? "failed" : "done")
            for (let i = at; events[i]?.kind === "task" && events[i]?.id === id; i++)
              finish(i, summary)
            continue
          }
          const shots = imagesOf(block.content, imageSrc)
          events[at] = {
            ...call,
            output,
            done: true,
            ...(failed ? { failed: true } : {}),
            ...(shots.length > 0 ? { images: shots } : {}),
            summary: failed ? `failed: ${firstLine(output)}` : (call.summary ?? firstLine(output)),
          }
        } else if (block.type === "text") {
          const text = str(block.text) ?? ""
          if (interruptedText.test(text)) push({ kind: "interrupted" })
          else if (text.trim() !== "" && commandNote(text) === undefined) {
            push({ kind: "user", text: ownWords(text) })
          }
        }
      }
      // What the person pasted goes with what they wrote, or is the turn's prompt alone.
      const pasted = imagesOf(content, imageSrc)
      if (pasted.length > 0) {
        const own = events.findIndex((event, at) => at >= from && event.kind === "user")
        if (own >= 0) events[own] = { ...events[own]!, images: pasted }
        else push({ kind: "user", text: "", images: pasted })
      }
      continue
    }
    if (record.type === "assistant" && message && Array.isArray(message.content)) {
      for (const block of message.content) {
        if (!isObject(block)) continue
        if (block.type === "text") {
          const text = str(block.text) ?? ""
          if (text.trim() !== "") push({ kind: "text", text })
        } else if (block.type === "thinking") {
          const text = str(block.thinking) ?? ""
          if (text.trim() !== "") push({ kind: "thinking", text })
        } else if (block.type === "tool_use") {
          const name = str(block.name) ?? "Tool"
          const given = isObject(block.input) ? block.input : {}
          const path = str(given.file_path) ?? ""
          if (name === "Write" && isPlanFile(path)) plan = { path, text: str(given.content) ?? "" }
          else if ((name === "Edit" || name === "MultiEdit") && plan?.path === path)
            plan = { path, text: applyEdits(plan.text, given) }
          const input =
            name === "ExitPlanMode" && str(given.plan) === undefined && plan
              ? { ...given, plan: plan.text }
              : given
          const id = str(block.id) ?? ""
          if (name === "TodoWrite") {
            push({ kind: "todos", todos: todosOf(Array.isArray(input.todos) ? input.todos : []) })
            continue
          }
          if (name === "Task" || name === "Agent") {
            calls.set(id, events.length)
            const tasks = Array.isArray(input.tasks) ? input.tasks.filter(isObject) : []
            for (const task of tasks.length ? tasks : [input]) {
              const agent = str(task.name) ?? str(task.subagent_type) ?? str(task.agent)
              const model = str(task.model) ?? str(input.model)
              push({
                kind: "task",
                ...(agent ? { name: agent } : {}),
                ...(model ? { model } : {}),
                text: str(task.description) ?? str(task.task) ?? str(task.prompt) ?? "a subagent",
                summary: "working",
                id,
              })
            }
            continue
          }
          if (name === "SendMessage") {
            const summary = str(input.summary)
            if (summary) sends.set(id, summary)
          }
          const command = str(input.command) ?? ""
          const spawned = /\bhc run --bg\b(?:\s+--)?\s+(.+)$/.exec(command)
          if (name === "Bash" && spawned) {
            push({ kind: "spawn", text: spawned[1]!.trim() })
            continue
          }
          const edit = name === "Edit" || name === "MultiEdit" ? editDiff(input) : undefined
          const written = name === "Write" ? lines(str(input.content) ?? "").length : undefined
          calls.set(id, events.length)
          push({
            kind: "tool",
            name,
            target: targetOf(name, input, cwd),
            input: JSON.stringify(input, null, 2),
            id,
            ...(edit ? { diff: edit.diff, added: edit.added, removed: edit.removed } : {}),
            ...(written !== undefined ? { added: written } : {}),
          })
        }
      }
    }
  }
  return events
}

/** The most records a chat holds: past it, the oldest are let go. */
export const heldRecords = 4000

/**
 * A chat with newer records added at its end: its records, events and `base`.
 * `base` (world.ts Transcript) carries over, so every row on screen keeps its
 * key as a reply arrives; records let go at the front take as many events off it.
 */
export const withNewer = (
  held: { readonly records: ReadonlyArray<unknown>; readonly base?: number } | undefined,
  newer: ReadonlyArray<unknown>,
  cwd: string | null,
  imageSrc?: (ref: string) => string,
): { records: ReadonlyArray<unknown>; events: ReadonlyArray<ChatEvent>; base: number } => {
  const all = [...(held?.records ?? []), ...newer]
  const records = all.length > heldRecords ? all.slice(-heldRecords) : all
  const events = chatOfRecords(records, cwd, imageSrc)
  const dropped =
    records.length === all.length ? 0 : chatOfRecords(all, cwd, imageSrc).length - events.length
  return { records, events, base: (held?.base ?? 0) - dropped }
}
