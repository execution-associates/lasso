import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  CheckoutError,
  checkoutName,
  checkoutState,
  createCheckout,
  removeCheckout,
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
  dir = await mkdtemp(join(tmpdir(), "lasso-checkouts-"))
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
