// An omp (Oh My Pi) agent's session, read as a Claude Code transcript, so the
// chat renders it unchanged. omp keeps each session as JSONL at
// ~/.omp/agent/sessions/<bucket>/<stamp>_<id>.jsonl, the bucket being the
// folder it runs in relative to the home with every `/` made `-` (orca's
// omp-session-cwd-lookup.ts reads them the same way). Its records are a tree
// (`id`, `parentId`) of `message` entries whose `message.role` is user,
// assistant (text, thinking and toolCall blocks) or toolResult, among
// bookkeeping entries (model and title changes, compaction, custom ones) the
// chat has no use for.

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
  'case "$cwd" in "$HOME") rel="";; "$HOME"/*) rel=${cwd#"$HOME"/};; *) exit 0;; esac;',
  'bucket="-$(printf %s "$rel" | tr "/:" "--")";',
  'cd "$HOME/.omp/agent/sessions/$bucket" 2>/dev/null || exit 0;',
  "f=$(ls -t -- *.jsonl 2>/dev/null | head -n 1);",
  '[ -n "$f" ] || exit 0;',
  '[ "$(stat -c %Y -- "$f")" -ge "$start" ] && printf %s "$PWD/$f"',
].join("")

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

/** One omp record as the Claude Code records the chat reads; none for bookkeeping. */
export function ompToClaude(record: unknown): ReadonlyArray<Json> {
  if (!isObject(record) || record.type !== "message" || !isObject(record.message)) return []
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
                model: str(message.model) ?? "",
                content,
              },
            },
          ]
    }
    case "toolResult":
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
              },
            ],
          },
        },
      ]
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
