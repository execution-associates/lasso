import { ChangedFile, Changes } from "@throne/protocol"

export { ChangedFile, Changes }

export interface DiffLine {
  readonly kind: "hunk" | "added" | "removed" | "context" | "note"
  readonly text: string
}

export interface DiffFile {
  readonly path: string
  readonly lines: ReadonlyArray<DiffLine>
}

const named = (line: string, prefix: string): string | undefined => {
  if (!line.startsWith(prefix)) return undefined
  const path = line.slice(prefix.length).replace(/\t.*$/, "")
  return path === "/dev/null" ? undefined : path.replace(/^[ab]\//, "")
}

/**
 * A unified diff, file by file. Git's bookkeeping lines (`index`, modes, the
 * `---` and `+++` pair) are read for the path and left out; a line that says
 * something a reader needs, such as "Binary files differ", stays as a note.
 */
export const parseDiff = (diff: string): ReadonlyArray<DiffFile> => {
  const files: Array<{ path: string; lines: Array<DiffLine> }> = []
  let file: { path: string; lines: Array<DiffLine> } | undefined
  let inHunk = false
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      file = { path: /^diff --git a\/(.*) b\/(.*)$/.exec(line)?.[2] ?? line.slice(11), lines: [] }
      files.push(file)
      inHunk = false
      continue
    }
    if (!file) continue
    if (line.startsWith("@@")) {
      inHunk = true
      file.lines.push({ kind: "hunk", text: line })
    } else if (!inHunk) {
      const path = named(line, "+++ ") ?? named(line, "--- ")
      if (path !== undefined) file.path = path
      else if (line.startsWith("Binary files "))
        file.lines.push({ kind: "note", text: "Binary file" })
      else if (line.startsWith("rename from ")) file.lines.push({ kind: "note", text: line })
    } else if (line.startsWith("+")) {
      file.lines.push({ kind: "added", text: line.slice(1) })
    } else if (line.startsWith("-")) {
      file.lines.push({ kind: "removed", text: line.slice(1) })
    } else if (line.startsWith("\\")) {
      file.lines.push({ kind: "note", text: line.slice(2) })
    } else if (line.startsWith(" ")) {
      file.lines.push({ kind: "context", text: line.slice(1) })
    }
  }
  return files
}

/** The one-letter mark beside a changed file. */
export const statusMark = (status: ChangedFile["status"]): string =>
  ({ modified: "M", added: "A", deleted: "D", renamed: "R", untracked: "?" })[status]
