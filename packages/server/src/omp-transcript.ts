// An omp (Oh My Pi) agent's session, read as a Claude Code transcript, so the
// chat renders it unchanged. omp keeps each session as JSONL at
// ~/.omp/agent/sessions/<bucket>/<stamp>_<id>.jsonl, the bucket being the
// folder it runs in relative to the home with every `/` made `-` (orca's
// omp-session-cwd-lookup.ts reads them the same way). Its records are a tree
// (`id`, `parentId`) of `message` entries whose `message.role` is user,
// assistant (text, thinking and toolCall blocks) or toolResult, among
// bookkeeping entries. Keep session settings and background task outcomes;
// leave the rest out.

/** Without the extension, prefer the open file or this tty's own breadcrumb to a shared cwd bucket. */
export const ompSessionScript = [
  'for f in /proc/"$1"/fd/*; do t=$(readlink "$f" 2>/dev/null) || continue;',
  // A subagent's file sits a folder deeper (<bucket>/<session>/<Name>.jsonl) and is held
  // open beside the session's own while it runs: never take it for the session.
  ' case "$t" in */.omp/agent/sessions/*/*/*) ;; */.omp/agent/sessions/*.jsonl) printf %s "$t"; exit 0;; esac; done;',
  'cwd=$(readlink /proc/"$1"/cwd) || exit 0;',
  // date and etimes both truncate, so allow one second for a newly written breadcrumb.
  'start=$(( $(date +%s) - $(ps -o etimes= -p "$1") - 1 ));',
  'tty=$(readlink /proc/"$1"/fd/0);',
  'case "$tty" in /dev/pts/[0-9]*) b="$HOME/.omp/agent/terminal-sessions/pts-${tty##*/}";',
  ' if [ -f "$b" ] && [ "$(stat -c %Y -- "$b")" -ge "$start" ]; then',
  ' { read -r dir && read -r file; } < "$b";',
  ' if [ "$dir" = "$cwd" ] && [ -n "$file" ]; then printf %s "$file"; exit 0; fi; fi;; esac;',
  // The newest file in a shared folder is a display hint, never a delivery address.
  '[ "$2" = "bound" ] && exit 0;',
  'case "$cwd" in "$HOME") rel="";; "$HOME"/*) rel=${cwd#"$HOME"/};; *) exit 0;; esac;',
  'bucket="-$(printf %s "$rel" | tr "/:" "--")";',
  'cd "$HOME/.omp/agent/sessions/$bucket" 2>/dev/null || exit 0;',
  "f=$(ls -t -- *.jsonl 2>/dev/null | head -n 1);",
  '[ -n "$f" ] || exit 0;',
  '[ "$(stat -c %Y -- "$f")" -ge "$start" ] && printf %s "$PWD/$f"',
].join("")

// Approving with a fresh context copies the plan, but omp writes no parent
// id. Look only for the same local plan beside a completed planning session.
// Return metadata, never the plan or the developer instructions it generated.
export const ompPlanningScript = `
  root=\${1%.jsonl}
  header=$(awk '/^\\{"type":"session"/ { print }
    /^\\{"type":"message"/ { exit }
    /^\\{"type":"mode_change"/ { if (/"approvedPlanFilePath"/) print; exit }' "$1")
  name=$(printf '%s\\n' "$header" | sed -n 's|.*"approvedPlanFilePath":"local://\\([a-zA-Z0-9_.-]*\\.md\\)".*|\\1|p')
  [ -n "$name" ] && [ -f "$root/local/$name" ] || exit 0
  for plan in "\${root%/*}"/*/local/"$name"; do
    prev=\${plan%/local/*}
    [ "$prev" != "$root" ] && [ -f "$prev.jsonl" ] && [ ! -L "$prev.jsonl" ] &&
      [ -f "$plan" ] && cmp -s "$plan" "$root/local/$name" || continue
    id=\${prev##*/}
    case "$id" in *[!a-zA-Z0-9_-]*) continue;; esac
    metadata=$(awk '/^\\{"type":"session"/ { session=$0 }
      /^\\{"type":"mode_change"/ { previous=last; last=$0 }
      END { if (session && previous && last) { print session; print previous; print last } }' "$prev.jsonl")
    [ -n "$metadata" ] && printf '%s\\n' "$id" "$header" "$metadata"
  done
  exit 0
  `

export function ompPlanningId(output: string): string | undefined {
  const lines = output.trimEnd().split("\n")
  let found: string | undefined
  for (let i = 0; i < lines.length; i += 6) {
    const id = lines[i]!
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) continue
    try {
      const [current, approval, prior, plan, exit] = lines
        .slice(i + 1, i + 6)
        .map((s) => JSON.parse(s))
      // The old session leaves plan mode immediately before the new one opens.
      const gap = Date.parse(current.timestamp) - Date.parse(exit.timestamp)
      if (
        !(Date.parse(prior.timestamp) < Date.parse(current.timestamp)) ||
        current.cwd !== prior.cwd ||
        !current.cwd ||
        plan.mode !== "plan" ||
        exit.mode !== "none" ||
        !approval.data?.approvedPlanFilePath ||
        plan.data?.planFilePath !== approval.data.approvedPlanFilePath ||
        !(gap >= 0 && gap < 10_000)
      )
        continue
      if (found) return // Ambiguous handoff: never borrow another agent's history.
      found = id
    } catch {
      // An incomplete sibling is not a candidate.
      continue
    }
  }
  return found
}

// Read only the imported prefix, on the machine holding the transcript. Keep
// ask ids from Claude tool results, not prompts or later references to an ask.
// A snapshot made before the question was filed does not inherit it.
export const ompImportScript = String.raw`
  /^\{"type":"custom","customType":"session_activation"/ { exit }
  /^\{"type":"custom","customType":"foreign_session_import"/ { print; exit }
  /^\{"type":"message","id":"claude-/ && /"role":"toolResult"/ {
    while (match($0, /aask_[a-zA-Z0-9_-]+/)) {
      print substr($0, RSTART, RLENGTH)
      $0 = substr($0, RSTART + RLENGTH)
    }
  }
`

export function importedAsks(output: string) {
  const lines = output.trimEnd().split("\n")
  const marker = lines.pop()
  if (!marker?.startsWith("{") || !lines.length) return undefined
  try {
    const record = JSON.parse(marker)
    const data = record?.data
    if (
      record.type === "custom" &&
      record.customType === "foreign_session_import" &&
      data?.source === "claude" &&
      typeof data.sourceId === "string" &&
      data.sourceId !== ""
    ) {
      return { session: data.sourceId as string, asks: new Set(lines) }
    }
  } catch {
    // Import still being written.
  }
  return undefined
}

/** A path the script may name: an omp session file, nothing else. */
export const ompSessionPath = (path: string): string | undefined =>
  /\/\.omp\/agent\/sessions\/[^/]+\/[A-Za-z0-9_-]{1,128}\.jsonl$/.test(path) ? path : undefined

/** The session's id, from its file's name: `<stamp>_<id>.jsonl`. */
export const ompSessionId = (path: string): string =>
  path.slice(path.lastIndexOf("/") + 1).replace(/\.jsonl$/, "")

type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined)

// omp's tools under the names (and argument names) the chat knows from Claude Code.
const toolNames: Record<string, string> = {
  bash: "Bash",
  read: "Read",
  write: "Write",
  edit: "Edit",
  grep: "Grep",
  glob: "Glob",
  task: "Task",
  ask: "AskUserQuestion",
  web_search: "WebSearch",
}

const toolInput = (name: string, args: unknown): Json => {
  const input: Json = isObject(args) ? { ...args } : {}
  if (typeof input.path === "string" && input.file_path === undefined) {
    if (name === "read" || name === "write" || name === "edit") input.file_path = input.path
  }
  if (name === "task" && input.description === undefined && Array.isArray(input.tasks)) {
    const first = input.tasks.find(isObject)
    const text = first && (str(first.description) ?? str(first.prompt) ?? str(first.task))
    if (text) input.description = text
  }
  return input
}

// The call is only an operation ("done", "append", ...). Its successful
// result carries the whole list, including the next task omp started.
const todoSnapshot = (message: Json) => {
  if (message.toolName !== "todo" || message.isError === true || !isObject(message.details))
    return {}
  const phases = message.details.phases
  if (!Array.isArray(phases)) return {}
  return {
    throne_todos: phases.flatMap((phase) => {
      if (!isObject(phase) || !Array.isArray(phase.tasks)) return []
      const name = str(phase.name)
      return phase.tasks.filter(isObject).map((task) => ({
        content: str(task.content),
        status: str(task.status),
        ...(name && (phases.length > 1 || name !== "Tasks") ? { phase: name } : {}),
      }))
    }),
  }
}

// A batch has one tool call id, but omp assigns a distinct job id to each
// child. Progress also carries the assignment without the prompt wrapper.
const taskJobs = (details: Json) => {
  const launch = isObject(details.async) ? details.async : undefined
  if (launch?.type !== "task") return []
  const state = str(launch.state) ?? ""
  const progress = Array.isArray(details.progress) ? details.progress : []
  const jobs = progress.flatMap((one) => {
    if (!isObject(one) || typeof one.id !== "string") return []
    return [
      {
        id: one.id,
        text: str(one.assignment) ?? str(one.task) ?? "",
        status: str(one.status) ?? state,
      },
    ]
  })
  if (jobs.length > 0) return jobs
  const ids = Array.isArray(launch.jobIds) ? launch.jobIds : [launch.jobId]
  return ids.flatMap((id) => (typeof id === "string" ? [{ id, text: "", status: state }] : []))
}

/**
 * Where omp keeps the bytes a record names `blob:sha256:<hash>`: in `blobs`
 * beside the `sessions` folder its transcript is in. Undefined for anything
 * else, such as base64 the record carries itself.
 */
export function ompBlobPath(session: string, data: string): string | undefined {
  const hash = /^blob:sha256:([0-9a-f]{64})$/.exec(data)?.[1]
  const at = session.lastIndexOf("/sessions/")
  return hash && at >= 0 ? `${session.slice(0, at)}/blobs/${hash}` : undefined
}

const unfinished: Record<string, true> = {
  pending: true,
  queued: true,
  running: true,
  starting: true,
}
const endedJobs = (jobs: ReadonlyArray<{ id: string; status: string }>): ReadonlyArray<Json> => {
  const seen = new Set<string>()
  return jobs.flatMap(({ id, status }) => {
    if (!status || unfinished[status] || seen.has(id)) return []
    seen.add(id)
    return [{ type: "throne-agent-end", id, status }]
  })
}

// A wait lists running jobs too; an async-result only delivers finished jobs.
const deliveredJobs = (details: unknown, delivered: boolean) => {
  if (!isObject(details) || !Array.isArray(details.jobs)) return []
  return endedJobs(
    details.jobs.flatMap((job) => {
      if (!isObject(job) || job.type !== "task") return []
      const id = str(job.jobId) ?? str(job.id)
      return id ? [{ id, status: str(job.status) ?? (delivered ? "completed" : "") }] : []
    }),
  )
}

const userBlocks = (content: unknown): Array<Json> =>
  (Array.isArray(content) ? content : []).flatMap((block): Array<Json> => {
    if (!isObject(block)) return []
    if (block.type === "text") return [{ type: "text", text: str(block.text) ?? "" }]
    if (block.type === "image")
      return [
        {
          type: "image",
          // The bytes stay: the page cuts them, keeping a ref the chat fetches them by.
          source: {
            type: "base64",
            media_type: str(block.mimeType) ?? "image/png",
            data: str(block.data) ?? "",
          },
        },
      ]
    return []
  })

// omp reports a turn's tokens under its own names: input, output, cacheRead
// and cacheWrite. The chat reads Claude Code's names and sums them the same
// way to see how full the context is. A turn that recorded no tokens adds
// nothing, so it cannot erase the last reply's fill.
const usageOf = (usage: unknown): Json | undefined => {
  if (!isObject(usage)) return undefined
  const count = (key: string) => {
    const value = usage[key]
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0
  }
  const input = count("input")
  const output = count("output")
  const cacheRead = count("cacheRead")
  const cacheWrite = count("cacheWrite")
  if (input + output + cacheRead + cacheWrite === 0) return undefined
  return {
    input_tokens: input,
    output_tokens: output,
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheWrite,
  }
}

/** One omp record as the records Chat reads, without provider or credential metadata. */
export function ompToClaude(record: unknown): ReadonlyArray<Json> {
  if (!isObject(record)) return []
  if (record.type === "model_change" && typeof record.model === "string")
    return [{ type: record.type, model: record.model }]
  if (record.type === "thinking_level_change" && typeof record.thinkingLevel === "string")
    return [
      {
        type: record.type,
        thinkingLevel: record.thinkingLevel,
        configured: str(record.configured) ?? null,
      },
    ]
  if (record.type === "custom" && record.customType === "session_exit")
    return [{ type: "throne-agents-end" }]
  if (record.type === "custom" && record.customType === "job_result") {
    const data = isObject(record.data) ? record.data : undefined
    const result = data && isObject(data.result) ? data.result : undefined
    return result && isObject(result.details) ? endedJobs(taskJobs(result.details)) : []
  }
  if (record.type === "custom_message" && record.customType === "async-result")
    return deliveredJobs(record.details, true)
  if (record.type !== "message" || !isObject(record.message)) return []
  const message = record.message
  const base = { uuid: str(record.id) ?? "", timestamp: str(record.timestamp) ?? "" }
  switch (message.role) {
    case "user": {
      const content = userBlocks(message.content)
      return content.length === 0
        ? []
        : [{ ...base, type: "user", message: { role: "user", content } }]
    }
    case "assistant": {
      const provider = str(message.provider)
      const model = str(message.model) ?? ""
      const usage = usageOf(message.usage)
      const content = (Array.isArray(message.content) ? message.content : []).flatMap(
        (block): Array<Json> => {
          if (!isObject(block)) return []
          if (block.type === "text") return [{ type: "text", text: str(block.text) ?? "" }]
          if (block.type === "thinking")
            return [{ type: "thinking", thinking: str(block.thinking) ?? "" }]
          if (block.type === "toolCall") {
            const name = str(block.name) ?? "tool"
            return [
              {
                type: "tool_use",
                id: str(block.id) ?? "",
                name: toolNames[name] ?? name,
                input: toolInput(name, block.arguments),
              },
            ]
          }
          return []
        },
      )
      return content.length === 0
        ? []
        : [
            {
              ...base,
              type: "assistant",
              message: {
                role: "assistant",
                ...(typeof message.timestamp === "number"
                  ? { id: `omp:${message.timestamp}` }
                  : {}),
                model:
                  provider && model && !model.startsWith(`${provider}/`)
                    ? `${provider}/${model}`
                    : model,
                ...(usage ? { usage } : {}),
                content,
              },
            },
          ]
    }
    case "toolResult": {
      const details = message.details
      const jobs = message.toolName === "task" && isObject(details) ? taskJobs(details) : []
      const launched =
        jobs.length > 0 &&
        isObject(details) &&
        isObject(details.async) &&
        details.async.state === "running"
      return [
        {
          ...base,
          type: "user",
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: str(message.toolCallId) ?? "",
                content: userBlocks(message.content),
                is_error: message.isError === true,
                ...todoSnapshot(message),
                ...(launched ? { throne_agents: jobs.map(({ id, text }) => ({ id, text })) } : {}),
              },
            ],
          },
        },
        ...(message.toolName === "wait"
          ? deliveredJobs(details, false)
          : jobs.length
            ? endedJobs(jobs)
            : []),
      ]
    }
    case "bashExecution": {
      // A command the person ran themselves with `!`.
      const command = str(message.command) ?? ""
      const output = str(message.output) ?? ""
      return [
        {
          ...base,
          type: "user",
          message: {
            role: "user",
            content: [{ type: "text", text: `$ ${command}\n${output}`.trimEnd() }],
          },
        },
      ]
    }
    default:
      return []
  }
}
