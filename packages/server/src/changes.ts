// What a terminal's folder has changed: its branch, the files that differ
// from the last commit, and the diff. Read through herdr-core's exec, so it
// works the same for a terminal on this machine, another one, or a sandbox.
import type { ChangedFile, Changes } from "@throne/protocol"

export interface Exec {
  (params: {
    argv: ReadonlyArray<string>
    cwd: string
    on?: string
    timeout?: number
  }): Promise<{ code: number | null; stdout: string; truncated?: boolean }>
}

const diffCap = 400_000

/** Parses `git status --porcelain=v1 -b -z`. */
export function parseStatus(output: string): { branch: string | null; files: Array<ChangedFile> } {
  const parts = output.split("\0").filter((part) => part !== "")
  let branch: string | null = null
  const files: Array<ChangedFile> = []
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index] ?? ""
    if (part.startsWith("## ")) {
      const head = part.slice(3)
      branch = head.startsWith("No commits yet on ")
        ? head.slice("No commits yet on ".length)
        : (head.split("...")[0] ?? null)
      continue
    }
    const code = part.slice(0, 2)
    const path = part.slice(3)
    // A rename or copy is followed by the path it came from.
    if (code.includes("R") || code.includes("C")) index++
    files.push({
      path,
      status:
        code === "??"
          ? "untracked"
          : code.includes("D")
            ? "deleted"
            : code.includes("A")
              ? "added"
              : code.includes("R")
                ? "renamed"
                : "modified",
    })
  }
  return { branch, files }
}

/** The machine a terminal's address names, or undefined for this one. */
export const machineOf = (address: string): string | undefined =>
  address.includes("/") ? address.slice(0, address.indexOf("/")) : undefined

export async function readChanges(exec: Exec, address: string, cwd: string): Promise<Changes> {
  const on = machineOf(address)
  const where = on ? { cwd, on } : { cwd }
  const git = ["git", "--no-optional-locks", "-c", "core.quotepath=off"]
  const status = await exec({ argv: [...git, "status", "--porcelain=v1", "-b", "-z"], ...where })
  if (status.code !== 0)
    return { repository: false, branch: null, files: [], diff: "", truncated: false }
  const { branch, files } = parseStatus(status.stdout)
  const diff = await exec({
    argv: [...git, "diff", "HEAD", "--no-color", "--no-ext-diff"],
    ...where,
  })
  const text = diff.code === 0 ? diff.stdout : ""
  return {
    repository: true,
    branch,
    files,
    diff: text.slice(0, diffCap),
    truncated: text.length > diffCap || diff.truncated === true,
  }
}
