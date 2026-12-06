// The `pane` command. Run it through ../pane, which picks a runtime.
//
//   pane canvas <pane>          draw <pane>/spec.json, redrawn as it changes
//   pane dir <pane>             print the pane's folder (made if missing)
//   pane snapshot <pane>        what a running canvas shows an agent: components, refs, screen
//   pane act <pane> <steps>     act on a running canvas: a JSON array of steps, or {steps}
//   pane mcp <pane>             an MCP server (snapshot, act) for a running canvas
//   pane demo [pane]            a canvas fed a live demo spec (default pane: demo)
//
// snapshot, act and mcp are for the agent: they read and drive a running canvas, or any tui app
// that serves its agent as lasso-pane-<pane>. Nothing here asks the person anything: that is
// lasso's ask_user.
import { renameSync, watchFile, writeFileSync } from "node:fs"
import { agentServer } from "../vendor/tui/dist/agent/index.js"
import { matchesShortcut, runApp } from "../vendor/tui/dist/index.js"
import { createCanvas } from "./canvas.ts"
import { agentName, request, stepsInput } from "./client.ts"
import { demoSpec } from "./demo.ts"
import { files, paneDir, paneName } from "./paths.ts"

const USAGE = `usage: pane canvas|dir|snapshot|act|mcp|demo <pane> [steps]
  <pane> is a name (a folder under $LASSO_PANES_DIR, default ~/.cache/lasso/panes) or a path`

function canvas(dir: string, feed?: (dir: string) => void) {
  const pane = createCanvas({ dir })
  feed?.(dir)
  pane.load()
  const app = runApp({
    fps: pane.fps(),
    mouse: true,
    view: pane.view,
    agent: agentServer({ name: agentName(pane.name), allow: () => true }),
    keys: (key) => {
      if (matchesShortcut(key, "ctrl+c")) {
        process.exit(0)
      }
      return false
    },
  })
  // Polled rather than watched: a rename into place and folders mounted into a sandbox both reach
  // a poll, where an inotify watch can miss them.
  watchFile(files(dir).spec, { interval: 150 }, () => {
    pane.load()
    app.redraw()
  })
}

/** Writes a spec as an agent should: whole, to a temporary file renamed into place. */
function put(dir: string, spec: unknown) {
  const path = files(dir).spec
  writeFileSync(`${path}.tmp`, JSON.stringify(spec))
  renameSync(`${path}.tmp`, path)
}

async function main(argv: string[]) {
  const [command, target, extra] = argv
  if (!command || command === "help" || command === "--help") {
    process.stdout.write(`${USAGE}\n`)
    return
  }
  if (command === "demo") {
    const dir = paneDir(target ?? "demo")
    const started = Date.now()
    canvas(dir, (at) => {
      put(at, demoSpec(0))
      setInterval(() => put(at, demoSpec((Date.now() - started) / 1000)), 250)
    })
    return
  }
  if (!target) {
    throw new Error(USAGE)
  }
  const dir = paneDir(target)
  switch (command) {
    case "canvas":
      canvas(dir)
      return
    case "dir":
      process.stdout.write(`${dir}\n`)
      return
    case "mcp":
      // tui's MCP server: it reads `mcp` as the first argument, which this command is.
      agentServer({ name: agentName(paneName(dir)), allow: () => true }).serve()
      return
    case "snapshot":
      process.stdout.write(`${JSON.stringify(await request(paneName(dir), "snapshot"), null, 2)}\n`)
      return
    case "act":
      if (!extra) {
        throw new Error('pane act <pane> \'[{"ref":"…","action":"…","args":[…]}]\'')
      }
      process.stdout.write(
        `${JSON.stringify(await request(paneName(dir), "act", stepsInput(extra)), null, 2)}\n`,
      )
      return
    default:
      throw new Error(USAGE)
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write(`pane: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
