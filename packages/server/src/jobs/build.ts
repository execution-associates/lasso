// A job's revision as a folder throne runs it in: its main.ts, throne's SDK
// (sdk/jobs.ts, as the package `throne`), a package.json of what it imports,
// and those packages installed by Bun. The first build of a revision
// resolves its packages and keeps the bun.lock it wrote with the revision
// (job_versions.build); any later build of it (another machine, a state
// folder emptied) installs from that lock, so a revision's runs all run the
// same packages.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import sdkModule from "./sdk/jobs.ts" with { type: "text" }
import { importsOf, type JobSpec } from "./spec.ts"
import { builtMarks, sdkFolders, sdkPackages, starterFiles } from "./former-name.ts"

/** Bun imports the SDK's source as its text (with { type: "text" }). */
const sdkSource = sdkModule as unknown as string

export interface Build {
  readonly ok: boolean
  readonly at: number
  /** What went wrong: the script's syntax, or bun install's own words. */
  readonly error?: string
  readonly lock?: string
  /** Each package as installed. */
  readonly resolved?: Readonly<Record<string, string>>
}

/** Bun, to run a script or install its packages: throne's own binary as bun when compiled. */
export function bun(): { command: ReadonlyArray<string>; env: Record<string, string> } {
  const compiled = process.argv[1]?.startsWith("/$bunfs") ?? false
  return compiled
    ? { command: [process.execPath], env: { BUN_BE_BUN: "1" } }
    : { command: [process.execPath], env: {} }
}

const starterFile = ".throne-start.ts"
const builtMark = ".throne-built"

/** The file that starts the revision built in `dir`. */
export const starterOf = (dir: string): string =>
  starterFiles.find((name) => existsSync(join(dir, name))) ?? starterFile

/** The script's syntax, checked without running it: an error's text, or undefined. */
export function syntaxError(code: string): string | undefined {
  try {
    new Bun.Transpiler({ loader: "ts" }).transformSync(code)
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** The packages a revision installs: those it names, and any it imports without naming, at their latest. */
export function dependenciesOf(spec: JobSpec): Record<string, string> {
  const named = { ...spec.dependencies }
  for (const name of importsOf(spec.code)) named[name] ??= "latest"
  return named
}

/** Whether `dir` holds this build, ready to run. */
export const built = (dir: string, lock: string | undefined): boolean =>
  builtMarks.some(
    (name) =>
      existsSync(join(dir, name)) && readFileSync(join(dir, name), "utf8") === (lock ?? ""),
  )

/**
 * Gives a folder built by another throne this one's SDK: the SDK and throne
 * speak to each other, so it is throne's version that counts, not the revision's.
 */
export function refreshSdk(dir: string): void {
  for (const folder of [
    ...sdkFolders.map((name) => join(dir, name)),
    ...sdkPackages.map((name) => join(dir, "node_modules", name)),
  ]) {
    if (!existsSync(folder)) continue
    const file = join(folder, "jobs.ts")
    if (existsSync(file) && readFileSync(file, "utf8") === sdkSource) continue
    // Renamed into place: another run of the revision may be reading it.
    const next = `${file}.${process.pid}`
    writeFileSync(next, sdkSource)
    renameSync(next, file)
  }
}

/**
 * Makes `dir` the revision's folder. With `lock` (the revision was built
 * before) its packages are installed from it and nothing else.
 */
export async function buildRevision(
  dir: string,
  spec: JobSpec,
  lock?: string,
  timeoutMs = 180_000,
): Promise<Build> {
  const at = Date.now()
  const wrong = syntaxError(spec.code)
  if (wrong) return { ok: false, at, error: `main.ts: ${wrong}` }
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(join(dir, ".throne-sdk"), { recursive: true })
  writeFileSync(join(dir, "main.ts"), spec.code)
  writeFileSync(join(dir, ".throne-sdk", "jobs.ts"), sdkSource)
  writeFileSync(
    join(dir, ".throne-sdk", "package.json"),
    JSON.stringify({
      name: "throne",
      private: true,
      type: "module",
      exports: { "./jobs": "./jobs.ts" },
    }),
  )
  writeFileSync(
    join(dir, starterFile),
    'import definition from "./main.ts"\nimport { __start } from "throne/jobs"\nawait __start(definition)\n',
  )
  const dependencies = dependenciesOf(spec)
  const sdk = Object.fromEntries(sdkPackages.map((name) => [name, "file:./.throne-sdk"]))
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify(
      {
        name: "throne-job",
        private: true,
        type: "module",
        dependencies: { ...dependencies, ...sdk },
      },
      null,
      2,
    ),
  )
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "esnext",
        module: "preserve",
        moduleResolution: "bundler",
        strict: true,
        skipLibCheck: true,
      },
    }),
  )
  if (lock !== undefined) writeFileSync(join(dir, "bun.lock"), lock)
  const runner = bun()
  const proc = Bun.spawn(
    [...runner.command, "install", ...(lock === undefined ? [] : ["--frozen-lockfile"])],
    {
      cwd: dir,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        HOME: homedir(),
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        LANG: process.env.LANG ?? "C.UTF-8",
        ...runner.env,
      },
    },
  )
  const killer = setTimeout(() => proc.kill("SIGKILL"), timeoutMs)
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  clearTimeout(killer)
  if (code !== 0) {
    return {
      ok: false,
      at,
      error: `bun install: ${(err || out).trim().slice(-4000) || `exited ${code}`}`,
    }
  }
  const written = existsSync(join(dir, "bun.lock"))
    ? readFileSync(join(dir, "bun.lock"), "utf8")
    : ""
  const resolved: Record<string, string> = {}
  for (const name of Object.keys(dependencies)) {
    try {
      const meta = JSON.parse(readFileSync(join(dir, "node_modules", name, "package.json"), "utf8"))
      resolved[name] = String(meta.version)
    } catch {}
  }
  writeFileSync(join(dir, builtMark), written)
  return { ok: true, at, lock: written, resolved }
}
