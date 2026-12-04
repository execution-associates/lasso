// A checkout is an agent's own working copy of a repository. One interface,
// several ways to make one; which is used is the person's choice per start.
import { mkdir } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, join } from "node:path"

export type CheckoutKind = "none" | "worktree"

export interface Checkout {
  readonly kind: CheckoutKind
  /** Where the agent runs. */
  readonly path: string
  /** The repository it was made from. */
  readonly repo: string
  /** The branch made for it, when the kind makes one. */
  readonly branch: string | null
}

export class CheckoutError extends Error {}

interface Ran {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

export type Run = (argv: ReadonlyArray<string>, cwd: string) => Promise<Ran>

const spawn: Run = async (argv, cwd) => {
  const child = Bun.spawn([...argv], {
    cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    // Hooks and prompts of the repository must not run or block here.
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { code, stdout, stderr }
}

/** A branch-safe name from a prompt: its first words, then a short random tail. */
export function checkoutName(prompt: string, random = Math.random): string {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter((word) => word !== "")
    .slice(0, 5)
    .join("-")
    .slice(0, 32)
    .replace(/-+$/, "")
  const tail = Array.from({ length: 4 }, () =>
    "abcdefghjkmnpqrstuvwxyz23456789".charAt(Math.floor(random() * 31)),
  ).join("")
  return `${words === "" ? "agent" : words}-${tail}`
}

/**
 * A branch or commit lasso passes to git: letters, digits and `._/-`, never
 * an option and never `..`. Narrower than git's rules on purpose.
 */
export const branchName = (name: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(name) && !name.includes("..") && !name.endsWith(".lock")

export const checkoutsRoot = (): string =>
  process.env.LASSO_CHECKOUTS_DIR ?? join(homedir(), ".lasso", "checkouts")

/**
 * Makes a checkout of `repo` for an agent. `none` runs the agent in the
 * repository itself. `worktree` adds a git worktree on a new branch from the
 * repository's current commit, under the checkouts root.
 */
export async function createCheckout(
  kind: CheckoutKind,
  repo: string,
  name: string,
  run: Run = spawn,
  root = checkoutsRoot(),
  base?: string,
): Promise<Checkout> {
  if (kind === "none") return { kind, path: repo, repo, branch: null }
  if (!branchName(name)) throw new CheckoutError(`${name} is not a branch name lasso makes`)
  if (base !== undefined && !branchName(base))
    throw new CheckoutError(`${base} is not a commit to start from`)

  const top = await run(["git", "rev-parse", "--show-toplevel"], repo)
  if (top.code !== 0) throw new CheckoutError(`${repo} is not a git repository`)
  const toplevel = top.stdout.trim()
  const parent = join(root, basename(toplevel))
  await mkdir(parent, { recursive: true })
  const path = join(parent, name.replaceAll("/", "-"))
  // A base on a remote (origin/main) is fetched first, so the worktree starts
  // from what the remote has now. Offline, it starts from what was fetched last.
  const slash = base?.indexOf("/") ?? -1
  if (base !== undefined && slash > 0) {
    const remotes = await run(["git", "remote"], toplevel)
    const remote = base.slice(0, slash)
    if (remotes.code === 0 && remotes.stdout.split("\n").includes(remote)) {
      await run(["git", "fetch", "--quiet", remote, base.slice(slash + 1)], toplevel)
    }
  }
  const added = await run(
    [
      "git",
      "-c",
      "core.hooksPath=/dev/null",
      "worktree",
      "add",
      "-b",
      name,
      path,
      ...(base === undefined ? [] : [base]),
    ],
    toplevel,
  )
  if (added.code !== 0) {
    throw new CheckoutError(added.stderr.trim().split("\n").at(-1) ?? "git worktree add failed")
  }
  return { kind, path, repo: toplevel, branch: name }
}

export interface CheckoutState {
  /** Uncommitted changes, counted in files. */
  readonly dirty: number
  /** Commits on its branch that the repository's main line does not have. */
  readonly ahead: number
}

/** What a checkout still holds, so nothing is discarded by accident. */
export async function checkoutState(path: string, run: Run = spawn): Promise<CheckoutState> {
  const status = await run(["git", "status", "--porcelain"], path)
  if (status.code !== 0) throw new CheckoutError(`${path} is not a checkout`)
  const dirty = status.stdout.split("\n").filter((line) => line.trim() !== "").length
  let ahead = 0
  for (const base of ["origin/HEAD", "main", "master"]) {
    const count = await run(["git", "rev-list", "--count", `${base}..HEAD`], path)
    if (count.code === 0) {
      ahead = Number(count.stdout.trim()) || 0
      break
    }
  }
  return { dirty, ahead }
}

/**
 * Removes a worktree lasso made, and its branch when the main line has all of it.
 * `force`: the folder goes even with uncommitted changes or commits the main line
 * lacks (lost, the changes; the commits stay on its branch, which then is kept).
 */
export async function removeCheckout(
  checkout: Pick<Checkout, "path" | "repo" | "branch">,
  run: Run = spawn,
  force = false,
): Promise<{ removed: boolean; reason: string | null }> {
  const state = force ? { dirty: 0, ahead: 0 } : await checkoutState(checkout.path, run)
  if (state.dirty > 0) {
    return { removed: false, reason: `${state.dirty} uncommitted file(s)` }
  }
  if (state.ahead > 0) {
    return { removed: false, reason: `${state.ahead} commit(s) not on the main line` }
  }
  const removed = await run(
    ["git", "worktree", "remove", ...(force ? ["--force"] : []), checkout.path],
    checkout.repo,
  )
  if (removed.code !== 0) {
    return { removed: false, reason: removed.stderr.trim().split("\n").at(-1) ?? "failed" }
  }
  if (checkout.branch) await run(["git", "branch", "-d", checkout.branch], checkout.repo)
  return { removed: true, reason: null }
}
