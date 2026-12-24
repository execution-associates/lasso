// The project a terminal groups under when throne did not start it in one (no
// `throne.project` label). An agent that made its own worktree, or works in a
// scratch folder, sits in a folder of its own, so grouping by the folder gives
// every agent a group of one. Worktrees group under their repository, scratch
// folders under "scratch", and any other folder in a git repository under
// that repository; the rest keep their folder's name (the UI's fallback).
import { spawn } from "node:child_process"
import { basename, dirname } from "node:path"
import { FORMER_NAME } from "@throne/protocol"

/** What the path alone says: a worktree's repository, or scratch. */
export function projectFromPath(cwd: string): string | null {
  const parts = cwd.split("/").filter((one) => one !== "")
  const at = (name: string) => parts.indexOf(name)
  // throne's own worktrees: ~/.throne/worktrees/<repo>/<branch>.
  const throne = Math.max(at(".throne"), at(`.${FORMER_NAME}`))
  if (throne >= 0 && parts[throne + 1] === "worktrees" && parts[throne + 2])
    return parts[throne + 2]!
  // <repo>/.claude/worktrees/<name> and <repo>/.worktrees/<name>.
  const claude = at(".claude")
  if (claude > 0 && parts[claude + 1] === "worktrees") return parts[claude - 1]!
  const worktrees = at(".worktrees")
  if (worktrees > 0) return parts[worktrees - 1]!
  if (parts.includes("scratch")) return "scratch"
  return null
}

/** A repository's name from its common git directory (`…/repo/.git`, or a bare `…/repo.git`). */
export function repoName(commonDir: string): string {
  const trimmed = commonDir.replace(/\/+$/, "")
  return basename(trimmed) === ".git" ? basename(dirname(trimmed)) : basename(trimmed, ".git")
}

type Lookup = (cwd: string) => Promise<string | null>

const gitCommonDir: Lookup = (cwd) =>
  new Promise((resolve) => {
    const child = spawn(
      "git",
      ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { stdio: ["ignore", "pipe", "ignore"], timeout: 5000 },
    )
    let out = ""
    child.stdout.on("data", (chunk) => (out += String(chunk)))
    child.on("error", () => resolve(null))
    child.on("close", (code) => resolve(code === 0 && out.trim() !== "" ? out.trim() : null))
  })

/**
 * Repositories of this machine's folders, from git, remembered per folder.
 * `get` answers from memory at once and asks git in the background the first
 * time, calling `changed` when the answer arrives, so the fleet never waits.
 */
export class GitProjects {
  private readonly known = new Map<string, string | null>()

  constructor(
    private readonly changed: () => void,
    private readonly lookup: Lookup = gitCommonDir,
  ) {}

  get(cwd: string): string | null {
    if (this.known.has(cwd)) return this.known.get(cwd) ?? null
    this.known.set(cwd, null)
    void this.lookup(cwd).then((dir) => {
      if (dir === null) return
      this.known.set(cwd, repoName(dir))
      this.changed()
    })
    return null
  }
}
