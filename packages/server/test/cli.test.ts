import { expect, test } from "bun:test"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// A command throne does not have must not start a whole second server on the
// user's state: it refuses and leaves the state folder untouched.
test("an unknown command exits without starting a server", async () => {
  const state = mkdtempSync(join(tmpdir(), "throne-cli-"))
  try {
    const child = Bun.spawn(
      [process.execPath, join(import.meta.dir, "../src/cli.ts"), "create_agent", "--title", "x"],
      {
        env: { ...process.env, THRONE_STATE_DIR: state, THRONE_PORT: "1", THRONE_DATABASE_URL: "" },
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const code = await Promise.race([child.exited, Bun.sleep(20000).then(() => "running")])
    if (code === "running") child.kill()
    expect(code).toBe(2)
    expect(await new Response(child.stderr).text()).toContain("unknown command")
    expect(readdirSync(state)).toEqual([])
  } finally {
    rmSync(state, { recursive: true, force: true })
  }
}, 30000)

// The panes skill's canvas is built into throne: `throne pane …` runs it.
test("throne pane runs the panes skill's command", async () => {
  const panes = mkdtempSync(join(tmpdir(), "throne-panes-"))
  try {
    const child = Bun.spawn(
      [process.execPath, join(import.meta.dir, "../src/cli.ts"), "pane", "dir", "build"],
      { env: { ...process.env, THRONE_PANES_DIR: panes }, stdout: "pipe", stderr: "pipe" },
    )
    expect(await child.exited).toBe(0)
    expect(await new Response(child.stdout).text()).toBe(`${join(panes, "build")}\n`)
    expect(readdirSync(panes)).toEqual(["build"])
  } finally {
    rmSync(panes, { recursive: true, force: true })
  }
}, 30000)
