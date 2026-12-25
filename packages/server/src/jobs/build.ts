// A job's revision as a folder throne runs it in: its main.ts, throne's SDK
// (sdk/jobs.ts, as the package `throne`), a package.json of what it imports,
// and those packages installed by Bun. The first build of a revision
// resolves its packages and keeps the bun.lock it wrote with the revision
// (job_versions.build); any later build of it (another machine, a state
// folder emptied) installs from that lock, so a revision's runs all run the
// same packages.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { isBuiltin } from "node:module"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import sdkModule from "./sdk/jobs.ts" with { type: "text" }
import { filesOf, importNames, type JobSpec } from "./spec.ts"
import { builtMark, sdkFolder, sdkNames, sdkPackage, starterFile } from "./former-name.ts"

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

/** The script's syntax, checked without running it: an error's text, or undefined. */
export function syntaxError(code: string): string | undefined {
  try {
    new Bun.Transpiler({ loader: "ts" }).transformSync(code)
    return undefined
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/**
 * The packages a revision installs: those it names, and any it imports without
 * naming, at their latest. A built-in (`fs`) is none, though npm has packages of
 * those names; a lock written when they were installed too still gets them, or
 * it would not match and the revision could not be built again.
 */
export function dependenciesOf(spec: JobSpec, lock?: string): Record<string, string> {
  const named = { ...spec.dependencies }
  for (const name of importNames(spec.code)) {
    if (isBuiltin(name) && !lock?.includes(`"${name}": "latest"`)) continue
    named[name] ??= "latest"
  }
  return named
}

/** Whether `dir` holds this build, ready to run. */
export const built = (dir: string, lock: string | undefined): boolean =>
  existsSync(join(dir, builtMark)) && readFileSync(join(dir, builtMark), "utf8") === (lock ?? "")

/**
 * Gives a folder built by another throne this one's SDK: the SDK and throne
 * speak to each other, so it is throne's version that counts, not the revision's.
 */
export function refreshSdk(dir: string): void {
  for (const file of [
    join(dir, sdkFolder, "jobs.ts"),
    join(dir, "node_modules", sdkPackage, "jobs.ts"),
  ]) {
    if (existsSync(file) && readFileSync(file, "utf8") === sdkSource) continue
    // Renamed into place: another run of the revision may be reading it.
    const next = `${file}.${process.pid}`
    writeFileSync(next, sdkSource)
    renameSync(next, file)
  }
}

/** What its files import that is not there, by bundling them without running anything. */
async function unresolved(dir: string, timeoutMs: number): Promise<string | undefined> {
  const runner = bun()
  const into = join(dir, ".checked")
  const argv = [...runner.command, "build", "./main.ts", "--target=bun", `--outdir=${into}`]
  const proc = Bun.spawn(argv, {
    cwd: dir,
    stdout: "ignore",
    stderr: "pipe",
    timeout: timeoutMs,
    env: { HOME: homedir(), PATH: process.env.PATH ?? "/usr/bin:/bin", ...runner.env },
  })
  const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited])
  rmSync(into, { recursive: true, force: true })
  return code === 0 ? undefined : err.trim().slice(-4000) || `bun build exited ${code}`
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
  mkdirSync(join(dir, sdkFolder), { recursive: true })
  for (const [path, text] of Object.entries(filesOf(spec))) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  writeFileSync(join(dir, sdkFolder, "jobs.ts"), sdkSource)
  writeFileSync(
    join(dir, sdkFolder, "package.json"),
    JSON.stringify({
      name: sdkPackage,
      private: true,
      type: "module",
      exports: { "./jobs": "./jobs.ts" },
    }),
  )
  writeFileSync(
    join(dir, starterFile),
    spec.service
      ? `import * as main from "./main.ts"\nimport { __serve } from "${sdkPackage}/jobs"\nawait __serve(main.default)\n`
      : `import definition from "./main.ts"\nimport { __start } from "${sdkPackage}/jobs"\nawait __start(definition)\n`,
  )
  const dependencies = dependenciesOf(spec, lock)
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify(
      {
        name: `${sdkPackage}-job`,
        private: true,
        type: "module",
        dependencies: { ...dependencies, [sdkPackage]: `file:./${sdkFolder}` },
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
    // No package runs a script of its own as it installs.
    [
      ...runner.command,
      "install",
      "--ignore-scripts",
      ...(lock === undefined ? [] : ["--frozen-lockfile"]),
    ],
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
  // The names a script may import the SDK by that the lock does not have.
  for (const name of sdkNames) {
    const at = join(dir, "node_modules", name)
    if (!existsSync(at)) symlinkSync(join("..", sdkFolder), at)
  }
  if (lock === undefined) {
    const missing = await unresolved(dir, timeoutMs)
    if (missing !== undefined) return { ok: false, at, error: missing }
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
