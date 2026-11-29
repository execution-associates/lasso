// The release build, the same steps scripts/deploy.sh runs in the sandbox:
// install, typecheck, the UI, the tests, the UI embedded in one binary, and
// the Go relay. It runs in a snapshot of the source, never in the tree people
// are editing, and its output goes to a log beside the snapshot.
import { spawn } from "node:child_process"
import { closeSync, openSync, readFileSync } from "node:fs"
import { join } from "node:path"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"

export class BuildFailed extends Data.TaggedError("BuildFailed")<{
  readonly message: string
  readonly step: string
  readonly log: string
}> {}

interface Step {
  readonly name: string
  readonly cwd: string
  readonly argv: readonly string[]
  readonly env?: Record<string, string>
}

const steps = (src: string): readonly Step[] => [
  { name: "install", cwd: src, argv: ["bun", "install", "--frozen-lockfile"] },
  { name: "typecheck server", cwd: join(src, "packages/server"), argv: ["bunx", "tsc", "-p", "."] },
  { name: "typecheck ui", cwd: join(src, "packages/ui"), argv: ["bunx", "tsc", "-p", "."] },
  { name: "build ui", cwd: join(src, "packages/ui"), argv: ["bunx", "vite", "build"] },
  { name: "test server", cwd: src, argv: ["bun", "test", "packages/server"] },
  { name: "test chat", cwd: src, argv: ["bun", "test", "packages/chat"] },
  { name: "test ui", cwd: join(src, "packages/ui"), argv: ["bun", "run", "test"] },
  { name: "embed ui", cwd: src, argv: ["bun", "scripts/embed-ui.ts"] },
  {
    name: "compile lasso",
    cwd: src,
    argv: [
      "bun",
      "build",
      "--compile",
      "--minify",
      "packages/server/src/main.ts",
      "--outfile",
      "dist/lasso",
    ],
  },
  {
    name: "build lasso-chat-relay",
    cwd: join(src, "relay"),
    argv: ["go", "build", "-trimpath", "-ldflags", "-s -w", "-o", "../dist/lasso-chat-relay", "."],
    env: { CGO_ENABLED: "0" },
  },
]

const tail = (path: string, lines: number): string => {
  try {
    return readFileSync(path, "utf8").split("\n").slice(-lines).join("\n")
  } catch {
    return ""
  }
}

const run = (step: Step, logPath: string) =>
  Effect.callback<void, BuildFailed>((resume) => {
    const fd = openSync(logPath, "a")
    const child = spawn(step.argv[0] as string, step.argv.slice(1), {
      cwd: step.cwd,
      env: { ...process.env, ...step.env },
      stdio: ["ignore", fd, fd],
    })
    const fail = (message: string) =>
      resume(Effect.fail(new BuildFailed({ message, step: step.name, log: tail(logPath, 40) })))
    child.on("error", (error) => {
      closeSync(fd)
      fail(`${step.name}: ${error.message}`)
    })
    child.on("exit", (code, signal) => {
      closeSync(fd)
      if (code === 0) resume(Effect.void)
      else fail(`${step.name} exited with ${signal ?? code} (log: ${logPath})`)
    })
    return Effect.sync(() => child.kill("SIGTERM"))
  })

/**
 * Builds the snapshot at `src` into `src/dist/lasso` and `src/dist/lasso-chat-relay`.
 * `note` reports each step as it starts.
 */
export const build = (src: string, logPath: string, note: (step: string) => Effect.Effect<void>) =>
  Effect.forEach(steps(src), (step) => note(step.name).pipe(Effect.andThen(run(step, logPath))), {
    discard: true,
  })
