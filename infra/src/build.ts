// The release build, the same steps scripts/deploy.sh runs in the sandbox:
// install, typecheck, the UI, the tests (on the sandbox's throwaway Postgres,
// scripts/sandbox-postgres.sh), the UI embedded in one binary
// (scripts/compile-server.sh), and the Go relay. It runs in a snapshot of the source, never in the tree people
// are editing, and its output goes to a log beside the snapshot.
import { execFileSync, spawn } from "node:child_process"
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

const steps = (src: string, database: string): readonly Step[] => [
  { name: "install", cwd: src, argv: ["bun", "install", "--frozen-lockfile"] },
  { name: "build share", cwd: join(src, "packages/share"), argv: ["bun", "run", "build"] },
  { name: "typecheck server", cwd: join(src, "packages/server"), argv: ["bunx", "tsc", "-p", "."] },
  { name: "typecheck ui", cwd: join(src, "packages/ui"), argv: ["bunx", "tsc", "-p", "."] },
  { name: "build ui", cwd: join(src, "packages/ui"), argv: ["bunx", "vite", "build"] },
  {
    name: "test server",
    cwd: src,
    argv: ["bun", "test", "--timeout", "20000", "packages/server"],
    env: { LASSO_TEST_DATABASE_URL: database },
  },
  {
    name: "test chat",
    cwd: src,
    argv: ["bun", "test", "--timeout", "20000", "packages/chat"],
    env: { LASSO_TEST_DATABASE_URL: database },
  },
  { name: "test ui", cwd: join(src, "packages/ui"), argv: ["bun", "run", "test"] },
  { name: "embed ui", cwd: src, argv: ["bun", "scripts/embed-ui.ts"] },
  { name: "compile lasso", cwd: src, argv: ["scripts/compile-server.sh", "dist/lasso"] },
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
  Effect.gen(function* () {
    yield* note("postgres for the tests")
    const database = yield* Effect.try({
      try: () =>
        execFileSync(join(src, "scripts/sandbox-postgres.sh"), { encoding: "utf8" }).trim(),
      catch: (error) =>
        new BuildFailed({
          message: `scripts/sandbox-postgres.sh: ${String(error)}`,
          step: "postgres",
          log: tail(logPath, 40),
        }),
    })
    yield* Effect.forEach(
      steps(src, database),
      (step) => note(step.name).pipe(Effect.andThen(run(step, logPath))),
      { discard: true },
    )
  })
