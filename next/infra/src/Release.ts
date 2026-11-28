// Lasso.Release: one built release of lasso in the drop folder the host
// watches. Reconcile builds the source (in a snapshot, inside the sandbox),
// writes `<drop>/<version>/` with a manifest of sha256s, then points
// `<drop>/current` at it. The host's path unit installs it and writes
// `<drop>/status.json`, which this resource reads back.
//
// The version is the content hash of the source (and of the runtime env), so
// an unchanged tree is a no-op. Delete is a no-op: removing this resource
// never touches the running service or the releases already on the host.
import { createHash } from "node:crypto"
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { join, relative } from "node:path"
import { isResolved } from "alchemy/Diff"
import * as Provider from "alchemy/Provider"
import { Resource } from "alchemy/Resource"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Redacted from "effect/Redacted"
import { build } from "./build.ts"
import { snapshot, sourceHash } from "./tree.ts"

export interface ReleaseProps {
  /** The `next/` directory to build, as the sandbox sees it. */
  source: string
  /** The drop folder shared with the host: `<drop>/<version>/`, `<drop>/current`, `<drop>/status.json`. */
  dropDir: string
  /** `sourceHash(source)` at plan time; apply refuses a tree that changed since. */
  sourceHash: string
  /**
   * Runtime settings the host installer writes into /etc/lasso-next.env.
   * Written into the release as `env` (mode 600). Only names the installer
   * allows are accepted there.
   */
  env?: Record<string, string | Redacted.Redacted<string>>
  /** Releases kept in the drop folder, besides the current and the installed one. Default 3. */
  keep?: number
  /** How long to wait for the host to report the install. 0 returns at once. Default 90. */
  awaitInstallSeconds?: number
}

export type InstallState = "pending" | "installing" | "active" | "failed" | "rolled-back"

export interface InstallReport {
  /** What the host says about this release. */
  state: InstallState
  /** The version running on the host now, if the host has reported one. */
  installed: string | null
  /** When the host last wrote its status. */
  at: string | null
  /** The last lines of lasso-next.service's journal after the restart. */
  journal: readonly string[]
}

export interface ReleaseAttributes {
  version: string
  sourceHash: string
  envHash: string | null
  /** `<drop>/<version>`, as the sandbox sees it. */
  releaseDir: string
  builtAt: string
  install: InstallReport
}

export type Release = Resource<"Lasso.Release", ReleaseProps, ReleaseAttributes, never, Providers>
export const Release = Resource<Release>("Lasso.Release")

export class ReleaseError extends Data.TaggedError("ReleaseError")<{ readonly message: string }> {}

// ---------------------------------------------------------------------------
// The drop folder
// ---------------------------------------------------------------------------

/** What the host installer writes to `<drop>/status.json` (install-release.sh). */
interface HostStatus {
  attempted?: string
  state?: "installing" | "active" | "failed"
  installed?: string | null
  previous?: string | null
  rolled_back_from?: string | null
  at?: string
  journal?: string[]
}

const readStatus = (drop: string): HostStatus | undefined => {
  try {
    return JSON.parse(readFileSync(join(drop, "status.json"), "utf8")) as HostStatus
  } catch {
    return undefined
  }
}

const reportFor = (status: HostStatus | undefined, version: string): InstallReport => {
  const base = {
    installed: status?.installed ?? null,
    at: status?.at ?? null,
    journal: status?.journal ?? [],
  }
  if (status?.rolled_back_from === version) return { ...base, state: "rolled-back" }
  if (status?.attempted !== version || status.state === undefined)
    return { ...base, state: "pending" }
  return { ...base, state: status.state }
}

/**
 * Whether the pointer should be written again: the host has not tried this
 * version (its path unit was down, or the release predates it), and it was
 * not rolled back from on purpose.
 */
const needsNudge = (drop: string, version: string): boolean => {
  const status = readStatus(drop)
  return status?.attempted !== version && status?.rolled_back_from !== version
}

const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/

const resolveEnv = (env: ReleaseProps["env"]): Record<string, string> | undefined => {
  if (env === undefined || Object.keys(env).length === 0) return undefined
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(env).toSorted(([a], [b]) => a.localeCompare(b))) {
    const plain = Redacted.isRedacted(value) ? Redacted.value(value) : value
    if (!ENV_NAME.test(name))
      throw new Error(`env name ${JSON.stringify(name)} is not NAME_LIKE_THIS`)
    if (!/^[\x21-\x7e]{1,512}$/.test(plain))
      throw new Error(`env ${name}: the value must be one line of printable ASCII`)
    out[name] = plain
  }
  return out
}

const envText = (env: Record<string, string>): string =>
  Object.entries(env)
    .map(([name, value]) => `${name}=${value}\n`)
    .join("")

const sha256 = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex")

const envHashOf = (env: Record<string, string> | undefined): string | null =>
  env === undefined ? null : sha256(envText(env))

const versionOf = (source: string, envHash: string | null): string =>
  envHash === null ? source.slice(0, 12) : `${source.slice(0, 12)}-${envHash.slice(0, 8)}`

interface ManifestFile {
  sha256: string
  size: number
  mode: string
}

interface Manifest {
  schema: 1
  version: string
  sourceHash: string
  envHash: string | null
  builtAt: string
  files: Record<string, ManifestFile>
}

const filesUnder = (dir: string, rel = ""): string[] => {
  const out: string[] = []
  for (const name of readdirSync(join(dir, rel)).toSorted()) {
    const path = join(rel, name)
    const stat = lstatSync(join(dir, path))
    if (stat.isDirectory()) out.push(...filesUnder(dir, path))
    else if (stat.isFile()) out.push(path)
    else throw new Error(`${join(dir, path)} is neither a file nor a directory`)
  }
  return out
}

const describe = (dir: string, rel: string): ManifestFile => {
  const path = join(dir, rel)
  const stat = lstatSync(path)
  return {
    sha256: sha256(readFileSync(path)),
    size: stat.size,
    mode: (stat.mode & 0o777).toString(8),
  }
}

const readManifest = (dir: string): Manifest | undefined => {
  try {
    return JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as Manifest
  } catch {
    return undefined
  }
}

/** True when `<dir>` holds exactly the files its manifest lists, with those hashes. */
const verifies = (dir: string, version: string): boolean => {
  const manifest = readManifest(dir)
  if (manifest?.version !== version) return false
  try {
    const listed = Object.keys(manifest.files).toSorted()
    const present = filesUnder(dir).filter((rel) => rel !== "manifest.json")
    if (listed.join("\n") !== present.join("\n")) return false
    return listed.every((rel) => describe(dir, rel).sha256 === manifest.files[rel]?.sha256)
  } catch {
    return false
  }
}

const releaseDirs = (drop: string): string[] =>
  existsSync(drop)
    ? readdirSync(drop).filter(
        (name) => !name.startsWith(".") && existsSync(join(drop, name, "manifest.json")),
      )
    : []

/** A verified release built from the same source, whose binaries can be reused. */
const builtFrom = (drop: string, source: string): string | undefined =>
  releaseDirs(drop).find((name) => {
    const manifest = readManifest(join(drop, name))
    return manifest?.sourceHash === source && verifies(join(drop, name), name)
  })

/** Writes `<drop>/<version>/` from a build output (`lasso`, `lasso-chat-relay`, `mod/`). */
const assemble = (options: {
  drop: string
  version: string
  source: string
  envHash: string | null
  env: Record<string, string> | undefined
  binaries: string
  mod: string
}): Manifest => {
  const { drop, version } = options
  const partial = join(drop, `.partial-${version}`)
  rmSync(partial, { recursive: true, force: true })
  mkdirSync(partial, { recursive: true })
  for (const bin of ["lasso", "lasso-chat-relay"]) {
    copyFileSync(join(options.binaries, bin), join(partial, bin))
    chmodSync(join(partial, bin), 0o755)
  }
  cpSync(options.mod, join(partial, "mod"), {
    recursive: true,
    filter: (src) => !relative(options.mod, src).startsWith(join(".claude-plugin", "types")),
  })
  if (options.env) {
    writeFileSync(join(partial, "env"), envText(options.env), { mode: 0o600 })
    chmodSync(join(partial, "env"), 0o600)
  }
  const files: Record<string, ManifestFile> = {}
  for (const rel of filesUnder(partial)) files[rel] = describe(partial, rel)
  const manifest: Manifest = {
    schema: 1,
    version,
    sourceHash: options.source,
    envHash: options.envHash,
    builtAt: new Date().toISOString(),
    files,
  }
  writeFileSync(join(partial, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`)
  const final = join(drop, version)
  rmSync(final, { recursive: true, force: true })
  renameSync(partial, final)
  return manifest
}

/** Points `<drop>/current` at `version`, atomically (a rename the path unit sees). */
const writePointer = (drop: string, version: string): void => {
  const tmp = join(drop, ".current.tmp")
  writeFileSync(tmp, `${version}\n`)
  renameSync(tmp, join(drop, "current"))
}

/** Drops the oldest releases beyond `keep`, never the current, installed or previous one. */
const prune = (drop: string, keep: number, version: string): string[] => {
  const status = readStatus(drop)
  const protect = new Set(
    [version, status?.installed, status?.previous, status?.attempted].filter(Boolean),
  )
  const byAge = releaseDirs(drop)
    .map((name) => ({ name, builtAt: readManifest(join(drop, name))?.builtAt ?? "" }))
    .toSorted((a, b) => b.builtAt.localeCompare(a.builtAt))
  const removed: string[] = []
  for (const { name } of byAge.slice(keep)) {
    if (protect.has(name)) continue
    rmSync(join(drop, name), { recursive: true, force: true })
    removed.push(name)
  }
  return removed
}

const awaitInstall = (drop: string, version: string, seconds: number) =>
  Effect.gen(function* () {
    const deadline = Date.now() + seconds * 1000
    let report = reportFor(readStatus(drop), version)
    while (Date.now() < deadline && (report.state === "pending" || report.state === "installing")) {
      yield* Effect.sleep("2 seconds")
      report = reportFor(readStatus(drop), version)
    }
    return report
  })

const attempt = <A>(what: string, f: () => A) =>
  Effect.try({
    try: f,
    catch: (cause) => new ReleaseError({ message: `${what}: ${String(cause)}` }),
  })

// ---------------------------------------------------------------------------
// The provider
// ---------------------------------------------------------------------------

export const ReleaseProvider = () =>
  Provider.succeed(
    Release,
    Release.Provider.of({
      stables: ["releaseDir"],

      diff: ({ news, output }) =>
        Effect.sync(() => {
          // An env value still being created (the runtime token) is decided at apply.
          if (!isResolved(news) || output === undefined) return undefined
          const envHash = envHashOf(resolveEnv(news.env))
          if (news.sourceHash !== output.sourceHash || envHash !== output.envHash) {
            return { action: "update" } as const
          }
          // Same release: only point the host at it again if it never tried it.
          if (needsNudge(news.dropDir, output.version)) return { action: "update" } as const
          return { action: "noop" } as const
        }),

      read: ({ output }) =>
        Effect.sync(() => {
          if (output === undefined || !verifies(output.releaseDir, output.version)) return undefined
          return {
            ...output,
            install: reportFor(readStatus(join(output.releaseDir, "..")), output.version),
          }
        }),

      reconcile: Effect.fn(function* ({ news, session }) {
        const drop = news.dropDir
        const stage = join(homedir(), ".cache", "lasso-release", "src")
        const log = join(homedir(), ".cache", "lasso-release", "build.log")

        yield* session.note("snapshot of the source")
        yield* attempt("snapshot", () => snapshot(news.source, stage))
        const source = yield* attempt("hash", () => sourceHash(stage))
        if (source !== news.sourceHash) {
          return yield* new ReleaseError({
            message:
              "The source changed between plan and apply. Deploy again to build what is there now.",
          })
        }

        const env = yield* attempt("env", () => resolveEnv(news.env))
        const envHash = envHashOf(env)
        const version = versionOf(source, envHash)
        const releaseDir = join(drop, version)
        yield* attempt("drop folder", () => mkdirSync(drop, { recursive: true }))

        let builtAt = readManifest(releaseDir)?.builtAt
        if (!builtAt || !verifies(releaseDir, version)) {
          const reuse = builtFrom(drop, source)
          let binaries: string
          let mod: string
          if (reuse) {
            yield* session.note(`reusing the build of ${reuse}`)
            binaries = join(drop, reuse)
            mod = join(drop, reuse, "mod")
          } else {
            yield* attempt("build log", () => {
              mkdirSync(join(log, ".."), { recursive: true })
              writeFileSync(log, `build of ${version} at ${new Date().toISOString()}\n`)
            })
            yield* build(stage, log, (step) => session.note(step))
            binaries = join(stage, "dist")
            mod = join(stage, "mod")
          }
          yield* session.note(`writing ${version}`)
          const manifest = yield* attempt("assemble", () =>
            assemble({ drop, version, source, envHash, env, binaries, mod }),
          )
          builtAt = manifest.builtAt
        }

        yield* attempt("pointer", () => writePointer(drop, version))
        yield* session.note(`current -> ${version}`)
        const removed = yield* attempt("prune", () => prune(drop, news.keep ?? 3, version))
        if (removed.length > 0) yield* session.note(`pruned ${removed.join(", ")}`)

        const seconds = news.awaitInstallSeconds ?? 90
        if (seconds > 0) yield* session.note(`waiting up to ${seconds}s for the host to install it`)
        const install = yield* awaitInstall(drop, version, seconds)
        yield* session.note(
          `host: ${install.state}${install.installed ? ` (running ${install.installed})` : ""}`,
        )
        if (install.state === "failed") {
          return yield* new ReleaseError({
            message: `The host failed to install ${version}; it still runs ${install.installed ?? "the previous release"}.\n${install.journal.join("\n")}`,
          })
        }

        return { version, sourceHash: source, envHash, releaseDir, builtAt, install }
      }),

      // Never removes the running service or a release on the host.
      delete: () => Effect.void,
      list: () => Effect.succeed([]),
    }),
  )

/** The collection Lasso's resources register in (src/providers.ts). */
export class Providers extends Provider.ProviderCollection<Providers>()("Lasso") {}
