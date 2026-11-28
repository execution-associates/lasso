import { expect, test } from "bun:test"
import { machineOf, parseStatus, readChanges } from "../src/changes.ts"

test("status lines become files, with renames and odd names intact", () => {
  const output = [
    "## feature...origin/feature [ahead 1]",
    " M src/a.ts",
    "A  src/new file.ts",
    " D gone.txt",
    "R  now.ts",
    "before.ts",
    "?? notes/ünïcode.md",
  ].join("\0")
  expect(parseStatus(`${output}\0`)).toEqual({
    branch: "feature",
    files: [
      { path: "src/a.ts", status: "modified" },
      { path: "src/new file.ts", status: "added" },
      { path: "gone.txt", status: "deleted" },
      { path: "now.ts", status: "renamed" },
      { path: "notes/ünïcode.md", status: "untracked" },
    ],
  })
  expect(parseStatus("## No commits yet on main\0").branch).toBe("main")
})

test("a terminal on another machine is read there, and a plain folder says so", async () => {
  expect(machineOf("t3")).toBeUndefined()
  expect(machineOf("box/t3")).toBe("box")
  const calls: Array<{ on?: string; cwd: string }> = []
  const changes = await readChanges(
    async (params) => {
      calls.push(params.on ? { on: params.on, cwd: params.cwd } : { cwd: params.cwd })
      return params.argv.includes("status")
        ? { code: 0, stdout: "## main\0 M a.ts\0" }
        : { code: 0, stdout: "x".repeat(500_000) }
    },
    "box/t3",
    "/work",
  )
  expect(calls).toEqual([
    { on: "box", cwd: "/work" },
    { on: "box", cwd: "/work" },
  ])
  expect(changes).toMatchObject({ repository: true, branch: "main", truncated: true })
  expect(changes.diff.length).toBe(400_000)
  expect(await readChanges(async () => ({ code: 128, stdout: "" }), "t1", "/tmp")).toMatchObject({
    repository: false,
    files: [],
  })
})
