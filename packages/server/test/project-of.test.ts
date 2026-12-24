import { expect, test } from "bun:test"
import { GitProjects, projectFromPath, repoName } from "../src/project-of.ts"

test("worktrees group under their repository, scratch folders under scratch", () => {
  expect(projectFromPath("/home/s/.throne/worktrees/throne/fix-thing-ab12/packages")).toBe("throne")
  expect(projectFromPath("/home/s/src/app/.claude/worktrees/try-x")).toBe("app")
  expect(projectFromPath("/home/s/src/app/.worktrees/feature")).toBe("app")
  expect(projectFromPath("/home/s/scratch/notes-1")).toBe("scratch")
  expect(projectFromPath("/home/s/src/app")).toBeNull()
})

test("a repository's name comes from its common git directory", () => {
  expect(repoName("/home/s/src/app/.git")).toBe("app")
  expect(repoName("/srv/git/app.git/")).toBe("app")
})

test("git is asked once per folder, in the background, and a change is announced", async () => {
  const asked: Array<string> = []
  let changes = 0
  const git = new GitProjects(
    () => changes++,
    async (cwd) => {
      asked.push(cwd)
      return cwd === "/r/sub" ? "/r/.git" : null
    },
  )
  expect(git.get("/r/sub")).toBeNull()
  expect(git.get("/r/sub")).toBeNull()
  await Bun.sleep(0)
  expect(git.get("/r/sub")).toBe("r")
  expect(git.get("/plain")).toBeNull()
  await Bun.sleep(0)
  expect(asked).toEqual(["/r/sub", "/plain"])
  expect(changes).toBe(1)
})
