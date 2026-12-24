// The MCP servers one Claude Code agent is started with, as a file for its
// `claude --mcp-config`. It holds throne's gateway entries, so it is private.
import { randomBytes } from "node:crypto"
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/** A launch's file outlives its start only as long as a resume may want it. */
const KEEP_MS = 7 * 24 * 3600_000

const prune = (dir: string): void => {
  let names: ReadonlyArray<string>
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const old of names) {
    const path = join(dir, old)
    try {
      if (Date.now() - statSync(path).mtimeMs > KEEP_MS) rmSync(path, { force: true })
    } catch {
      // Gone meanwhile.
    }
  }
}

/** Writes a launch's servers under `<state>/agent-mcp` and answers the file. */
export function writeAgentMcpConfig(state: string, mcpServers: Record<string, unknown>): string {
  const dir = join(state, "agent-mcp")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  prune(dir)
  // Where terminals started by throne 10.37 and earlier keep theirs: their
  // `claude` function still names those files, so they stay for the same week.
  prune(join(state, "agent-browsers"))
  const file = join(dir, `agent-${randomBytes(9).toString("hex")}.json`)
  writeFileSync(file, JSON.stringify({ mcpServers }), { mode: 0o600, flag: "wx" })
  return file
}
