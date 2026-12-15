import { expect, test } from "bun:test"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// An old CLI's `lasso mcp create_agent …` once started a whole second server on the
// user's state. It must refuse and leave the state folder untouched.
test("an unknown command exits without starting a server", async () => {
  const state = mkdtempSync(join(tmpdir(), "lasso-cli-"))
  try {
    const child = Bun.spawn(
      [process.execPath, join(import.meta.dir, "../src/main.ts"), "mcp", "create_agent"],
      {
        env: { ...process.env, LASSO_STATE_DIR: state, LASSO_PORT: "1", LASSO_DATABASE_URL: "" },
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
