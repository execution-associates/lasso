// The `pane` command: `throne pane …` where throne is installed (built into its
// binary), else `bun main.ts …` or `node main.ts …` (Node 22.18 or newer).
//
//   pane canvas <pane>          draw <pane>/spec.json, redrawn as it changes
//   pane dir <pane>             print the pane's folder (made if missing)
//   pane demo [pane]            a canvas fed a live demo spec (default pane: demo)
//
// A pane only shows. Anything an agent needs from the person goes through throne's ask_user.
import { renameSync, watchFile, writeFileSync } from "node:fs"
import { matchesShortcut, runApp } from "../vendor/tui/dist/index.js"
import { createCanvas } from "./canvas.ts"
import { demoSpec } from "./demo.ts"
import { files, paneDir } from "./paths.ts"

const USAGE = `usage: throne pane canvas|dir|demo <pane>
  <pane> is a name (a folder under $THRONE_PANES_DIR, default ~/.cache/throne/panes) or a path`

function canvas(dir: string, feed?: (dir: string) => void) {
  const pane = createCanvas({ dir })
  feed?.(dir)
  pane.load()
  const app = runApp({
    fps: pane.fps(),
    mouse: true,
    view: pane.view,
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

/** Runs the command: a canvas or a demo is started and left running. */
async function main(argv: ReadonlyArray<string>) {
  const [command, target] = argv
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
    default:
      throw new Error(USAGE)
  }
}

/** `pane …`: what it prints and exits with; a canvas or a demo never returns. */
export async function runPane(argv: ReadonlyArray<string>): Promise<never> {
  try {
    await main(argv)
  } catch (error: unknown) {
    process.stderr.write(`pane: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  }
  const [command] = argv
  if (command === "canvas" || command === "demo") {
    // The canvas's own timers and input keep it running until it exits itself.
    await new Promise(() => {})
  }
  await new Promise((done) => process.stdout.write("", done))
  process.exit(0)
}
