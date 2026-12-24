import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  branchStatus,
  CheckoutError,
  checkoutName,
  checkoutState,
  createCheckout,
  removeCheckout,
  updateBranch,
} from "../src/checkouts.ts"

let dir = ""
let repo = ""
let root = ""

const git = async (cwd: string, ...args: Array<string>) => {
  const child = Bun.spawn(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  })
  if ((await child.exited) !== 0) throw new Error(await new Response(child.stderr).text())
  return (await new Response(child.stdout).text()).trim()
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "throne-checkouts-"))
  repo = join(dir, "repo")
  root = join(dir, "checkouts")
  await git(dir, "init", "-q", "-b", "main", repo)
  await writeFile(join(repo, "a.txt"), "one\n")
  await git(repo, "add", ".")
  await git(repo, "commit", "-q", "-m", "first")
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

test("a name comes from the prompt's first words and is branch-safe", () => {
  const name = checkoutName("Fix the Inbox's notices, please!", () => 0)
  expect(name).toBe("fix-the-inbox-s-notices-aaaa")
  expect(checkoutName("???", () => 0)).toBe("agent-aaaa")
  expect(checkoutName("x".repeat(200), () => 0).length).toBeLessThanOrEqual(37)
})

test("none runs in the repository itself", async () => {
  expect(await createCheckout("none", repo, "n", undefined, root)).toEqual({
    kind: "none",
    path: repo,
    repo,
    branch: null,
  })
})

test("a worktree checkout is a new branch in its own folder, removed only when empty", async () => {
  const made = await createCheckout("worktree", repo, "task-one", undefined, root)
  expect(made.path).toBe(join(root, "repo", "task-one"))
  expect(made.branch).toBe("task-one")
  expect(await git(made.path, "branch", "--show-current")).toBe("task-one")
  expect(await checkoutState(made.path)).toEqual({ dirty: 0, ahead: 0 })

  await writeFile(join(made.path, "b.txt"), "work\n")
  expect(await removeCheckout(made)).toEqual({ removed: false, reason: "1 uncommitted file(s)" })

  await git(made.path, "add", ".")
  await git(made.path, "commit", "-q", "-m", "work")
  expect(await removeCheckout(made)).toEqual({
    removed: false,
    reason: "1 commit(s) not on the main line",
  })

  await git(repo, "merge", "-q", "task-one")
  expect(await removeCheckout(made)).toEqual({ removed: true, reason: null })
  expect(await git(repo, "branch", "--list", "task-one")).toBe("")
})

test("forced, a worktree goes with its work; commits the main line lacks stay on its branch", async () => {
  const made = await createCheckout("worktree", repo, "task-forced", undefined, root)
  await writeFile(join(made.path, "c.txt"), "committed\n")
  await git(made.path, "add", ".")
  await git(made.path, "commit", "-q", "-m", "unmerged")
  await writeFile(join(made.path, "d.txt"), "uncommitted\n")
  expect(await removeCheckout(made, undefined, true)).toEqual({ removed: true, reason: null })
  expect(await Bun.file(join(made.path, "c.txt")).exists()).toBe(false)
  // git branch -d refuses an unmerged branch, so its commit survives.
  expect(await git(repo, "branch", "--list", "task-forced")).toContain("task-forced")
})

test("a taken name and a folder that is no repository are refused", async () => {
  await createCheckout("worktree", repo, "twice", undefined, root)
  expect(createCheckout("worktree", repo, "twice", undefined, root)).rejects.toBeInstanceOf(
    CheckoutError,
  )
  expect(createCheckout("worktree", dir, "x", undefined, root)).rejects.toBeInstanceOf(
    CheckoutError,
  )
})

test("a worktree whose base is a remote branch starts from what the remote has now", async () => {
  const remote = join(dir, "remote.git")
  await git(dir, "clone", "-q", "--bare", repo, remote)
  const local = join(dir, "clone")
  await git(dir, "clone", "-q", remote, local)
  // The remote moves on after the clone; the clone has not fetched it.
  const other = join(dir, "other")
  await git(dir, "clone", "-q", remote, other)
  await writeFile(join(other, "b.txt"), "two\n")
  await git(other, "add", ".")
  await git(other, "commit", "-q", "-m", "second")
  await git(other, "push", "-q", "origin", "main")
  const made = await createCheckout(
    "worktree",
    local,
    "from-origin",
    undefined,
    root,
    "origin/main",
  )
  expect(await git(made.path, "log", "-1", "--format=%s")).toBe("second")
})

/** A remote with one more commit on main than its clone, which also has a branch of its own. */
const behindClone = async () => {
  const origin = join(dir, `origin-${Math.random().toString(36).slice(2)}`)
  await git(dir, "clone", "-q", repo, origin)
  const clone = `${origin}-clone`
  await git(dir, "clone", "-q", origin, clone)
  await git(clone, "branch", "--track", "side", "origin/main")
  await writeFile(join(origin, "b.txt"), "two\n")
  await git(origin, "add", ".")
  await git(origin, "commit", "-q", "-m", "second")
  return { origin, clone }
}

test("branch status fetches the upstream and counts what the local branch lacks", async () => {
  const { clone } = await behindClone()
  expect(await branchStatus(clone)).toEqual({
    branch: "main",
    upstream: "origin/main",
    behind: 1,
    ahead: 0,
  })
  expect((await branchStatus(clone, "side"))?.behind).toBe(1)
  // A remote ref, an unknown branch or a commit is no local branch to update.
  expect(await branchStatus(clone, "origin/main")).toBeNull()
  expect(await branchStatus(clone, "nope")).toBeNull()
  await git(clone, "branch", "--no-track", "loose")
  expect(await branchStatus(clone, "loose")).toEqual({
    branch: "loose",
    upstream: null,
    behind: 0,
    ahead: 0,
  })
})

test("updating fast-forwards the branch where it is checked out, or moves its ref", async () => {
  const { origin, clone } = await behindClone()
  const upstream = await git(origin, "rev-parse", "main")
  // main is checked out in the clone: merged there, so its files follow.
  expect((await updateBranch(clone)).behind).toBe(0)
  expect(await git(clone, "rev-parse", "main")).toBe(upstream)
  expect(await Bun.file(join(clone, "b.txt")).text()).toBe("two\n")
  // side is checked out nowhere: only its ref moves.
  await updateBranch(clone, "side")
  expect(await git(clone, "rev-parse", "side")).toBe(upstream)
  // Up to date already: nothing to do.
  expect((await updateBranch(clone, "side")).behind).toBe(0)
})

test("a branch with commits of its own is not updated", async () => {
  const { clone } = await behindClone()
  await writeFile(join(clone, "c.txt"), "mine\n")
  await git(clone, "add", ".")
  await git(clone, "commit", "-q", "-m", "mine")
  expect(await branchStatus(clone)).toMatchObject({ behind: 1, ahead: 1 })
  await expect(updateBranch(clone)).rejects.toBeInstanceOf(CheckoutError)
  await expect(updateBranch(clone, "origin/main")).rejects.toBeInstanceOf(CheckoutError)
})
