// Drives a running canvas the way tui's `mcp` mode does, from a shell: each canvas listens on a
// socket only its user can open (tui's agent protocol: one JSON line asked, one answered).
import { readdirSync, statSync, unlinkSync } from "node:fs"
import { createConnection } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** The name a canvas serves its agent socket under (tui's agentServer `name`). */
export const agentName = (pane: string) => `lasso-pane-${pane}`

/** Where tui keeps that socket: one per running instance, named by its pid. */
export function socketDir(pane: string) {
  const uid = process.getuid?.() ?? 0
  return join(tmpdir(), `tui-agent-${uid}`, agentName(pane).replace(/[^a-zA-Z0-9._-]/g, "_"))
}

/**
 * Asks the newest running canvas of that pane one thing (`{tool, input}`) and resolves with its
 * JSON answer. Sockets of canvases that quit are cleared out on the way.
 */
export function request(pane: string, tool: "snapshot" | "act", input: unknown = {}) {
  const dir = socketDir(pane)
  let sockets: string[] = []
  try {
    sockets = readdirSync(dir)
      .filter((file) => file.endsWith(".sock"))
      .map((file) => join(dir, file))
      .toSorted((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  } catch {
    // No canvas of this pane has run.
  }
  const line = `${JSON.stringify({ tool, input })}\n`
  return new Promise<unknown>((resolve, reject) => {
    function next(index: number) {
      const path = sockets[index]
      if (!path) {
        reject(new Error(`no running canvas for pane ${pane}`))
        return
      }
      const socket = createConnection(path)
      let buffer = ""
      let answered = false
      socket.on("data", (chunk) => {
        buffer += chunk.toString()
        const end = buffer.indexOf("\n")
        if (end < 0) {
          return
        }
        answered = true
        socket.end()
        try {
          resolve(JSON.parse(buffer.slice(0, end)))
        } catch (error) {
          reject(error)
        }
      })
      socket.on("error", () => {
        if (answered) {
          return
        }
        try {
          unlinkSync(path)
        } catch {
          // Already gone.
        }
        next(index + 1)
      })
      socket.write(line)
    }
    next(0)
  })
}

/** `act`'s input from the shell: a steps array, or `{steps}`. */
export function stepsInput(json: string) {
  const parsed: unknown = JSON.parse(json)
  return Array.isArray(parsed) ? { steps: parsed } : parsed
}
