// The checks and the tests, each as a job of its own, all at once: the one
// list of them. Runs where the dependencies are: in the sandbox
// (infra/verify/verify.ts puts it there), or on a CI runner set up as one.
//
//   bun infra/verify/jobs.ts [check|test|all]
//
// A job's output is shown only when it fails. Exits non-zero when any job did.
import { resolve } from "node:path"
import { ensurePostgres } from "./postgres.ts"

type Kind = "check" | "test"
interface Job {
  readonly kind: Kind
  readonly name: string
  /** A bash command line, run from the checkout's root. */
  readonly command: string
  readonly env?: Record<string, string>
}

const checks = (): Array<Job> => [
  { kind: "check", name: "tsc-docs", command: "cd packages/docs && bun run check" },
  { kind: "check", name: "tsc-protocol", command: "cd packages/protocol && bun run check" },
  { kind: "check", name: "tsc-share", command: "cd packages/share && bun run check" },
  { kind: "check", name: "tsc-server", command: "cd packages/server && bunx tsc -p ." },
  {
    kind: "check",
    name: "tsc-ui",
    command: "cd packages/ui && bunx tsc -p . && bun scripts/classes.ts",
  },
  { kind: "check", name: "tsc-chat", command: "cd packages/chat && bunx tsc -p ." },
  { kind: "check", name: "tsc-panes", command: "bunx tsc -p mod/skills/panes" },
  // The deploy, the releases and the tools run with bun (infra/ has packages of its own).
  {
    kind: "check",
    name: "tsc-infra",
    command:
      "cd infra && bun install --frozen-lockfile --ignore-scripts >/dev/null && bunx tsc -p . && bunx tsc -p tsconfig.tools.json",
  },
  {
    kind: "check",
    name: "desktop",
    command:
      "cd desktop/src-tauri && cargo fmt --check && cargo clippy --locked --all-targets -- -D warnings",
  },
  { kind: "check", name: "names", command: "bun scripts/rename-to-throne.ts --check" },
  { kind: "check", name: "lint", command: "bunx oxlint && bunx oxfmt --check" },
]

// The first test in a run to open a database builds the template every test's
// database is copied from (every migration, a few seconds), and the jobs here
// run at once: bun's 5 s per test is too short for that one. CI supplies a
// Postgres service; the sandbox starts its own. Browser journeys are ordinary
// Bun tests under packages/server, not a separate opt-in runner.
const tests = (database: string | undefined): Array<Job> => [
  { kind: "test", name: "test-share", command: "cd packages/share && bun run test" },
  ...(database === undefined
    ? []
    : [
        {
          kind: "test" as const,
          name: "test-server",
          command:
            "bun test --timeout 20000 packages/server/test packages/server/src packages/protocol",
          env: { THRONE_TEST_DATABASE_URL: database },
        },
        // The browser journeys mostly wait: beside the other server tests, not after.
        {
          kind: "test" as const,
          name: "test-journeys",
          command: "bun test --timeout 20000 packages/server/e2e",
          env: { THRONE_TEST_DATABASE_URL: database },
        },
        {
          kind: "test" as const,
          name: "test-chat",
          command: "bun test --timeout 20000 packages/chat",
          env: { THRONE_TEST_DATABASE_URL: database },
        },
      ]),
  {
    kind: "test",
    name: "test-mod",
    command: "cd mod && bunx --package @anthropic-ai/claude-code@2.1.348 claude plugin test .",
  },
  { kind: "test", name: "test-infra", command: "bun test infra/src" },
  { kind: "test", name: "test-panes", command: "bun test mod/skills/panes" },
  { kind: "test", name: "test-desktop", command: "cd desktop/src-tauri && cargo test --locked" },
  { kind: "test", name: "test-ui", command: "cd packages/ui && bun run test" },
]

interface Result {
  readonly name: string
  readonly ok: boolean
  readonly seconds: number
  readonly log: string
}

const runJob = async (job: Job, cwd: string): Promise<Result> => {
  const started = Date.now()
  const child = Bun.spawn(["bash", "-c", `exec 2>&1; ${job.command}`], {
    cwd,
    env: { ...process.env, ...job.env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  })
  const [log, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
  return { name: job.name, ok: code === 0, seconds: Math.round((Date.now() - started) / 1000), log }
}

const what = process.argv[2] ?? "all"
if (!["check", "test", "all"].includes(what)) {
  console.error("usage: bun infra/verify/jobs.ts [check|test|all]")
  process.exit(2)
}
const cwd = resolve(import.meta.dir, "../..")

const share = Bun.spawnSync(["bun", "run", "build"], {
  cwd: `${cwd}/packages/share`,
  stdin: "ignore",
  stdout: "inherit",
  stderr: "inherit",
})
if (share.exitCode !== 0) process.exit(1)

const early: Array<Result> = []
let database: string | undefined
if (what !== "check") {
  try {
    database = process.env.THRONE_TEST_DATABASE_URL || ensurePostgres()
  } catch (error) {
    early.push({
      name: "postgres",
      ok: false,
      seconds: 0,
      log: `infra/verify/postgres.ts could not start Postgres: ${String(error)}\n`,
    })
  }
}
const jobs = [...checks(), ...tests(database)].filter((job) => what === "all" || job.kind === what)
const results = [...early, ...(await Promise.all(jobs.map((job) => runJob(job, cwd))))]

for (const r of results)
  console.log(`${(r.ok ? "ok" : "FAILED").padEnd(7)} ${r.name.padEnd(12)} ${r.seconds}s`)
const failed = results.filter((r) => !r.ok)
for (const r of failed) {
  // Bun's own summary of the failures is at the end of a long log: said first as well.
  const named = r.log.split("\n").filter((line) => line.startsWith("(fail)"))
  await Bun.write(
    Bun.stdout,
    `\n=== ${r.name} ===\n${named.length > 0 ? `${[...new Set(named)].join("\n")}\n\n` : ""}${r.log}`,
  )
}
// Not process.exit: that drops what a pipe has not taken yet, the end of the log.
process.exitCode = failed.length === 0 ? 0 : 1
