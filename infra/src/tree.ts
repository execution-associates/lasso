// The source a release is built from: which files, their content hash, and a
// snapshot copy to build in. One list says what a release depends on, so the
// hash at plan time and the copy at apply time see the same files.
import { createHash } from "node:crypto"
import {
  cpSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
} from "node:fs"
import { join, relative, sep } from "node:path"

/** What a release is built from, relative to the repository root. */
export const SOURCE_ROOTS = [
  "package.json",
  "bun.lock",
  "tsconfig.base.json",
  "packages",
  "relay",
  "mod",
  "scripts/embed-ui.ts",
  "scripts/compile-server.sh",
  "scripts/sandbox-postgres.sh",
  // The server's tests run them.
  "scripts/lasso-ask",
  "scripts/lasso-ask-wait",
] as const

/** Never part of the source, wherever they appear under a root. */
const SKIP_NAMES = new Set(["node_modules", "dist", ".git", ".DS_Store"])
const skipped = (rel: string): boolean => {
  const parts = rel.split(sep)
  if (parts.some((part) => SKIP_NAMES.has(part))) return true
  if (rel.endsWith(".tsbuildinfo")) return true
  // The Claude Code plugin's generated types are never shipped (deploy.sh excludes them too).
  if (rel.startsWith(join("mod", ".claude-plugin", "types"))) return true
  return false
}

const walk = (root: string, rel: string, out: string[]): void => {
  if (skipped(rel)) return
  const stat = lstatSync(join(root, rel), { throwIfNoEntry: false })
  if (!stat) return
  if (stat.isDirectory()) {
    for (const name of readdirSync(join(root, rel)).toSorted()) walk(root, join(rel, name), out)
  } else if (stat.isFile() || stat.isSymbolicLink()) {
    out.push(rel)
  }
}

/** Every source file under `dir`, sorted, as paths relative to it. */
export const sourceFiles = (dir: string): string[] => {
  const out: string[] = []
  for (const root of SOURCE_ROOTS) walk(dir, root, out)
  return out.toSorted()
}

/**
 * The content hash of the source: each file's path, whether it is executable
 * or a link, and its bytes. Two trees with the same hash build the same release.
 */
export const sourceHash = (dir: string): string => {
  const hash = createHash("sha256")
  for (const rel of sourceFiles(dir)) {
    const path = join(dir, rel)
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) {
      hash.update(`L ${rel}\0${readlinkSync(path)}\0`)
      continue
    }
    const exec = (stat.mode & 0o111) !== 0 ? "x" : "-"
    const content = createHash("sha256").update(readFileSync(path)).digest("hex")
    hash.update(`F ${exec} ${rel}\0${content}\0`)
  }
  return hash.digest("hex")
}

/** Copies the source into `into` (emptied first), so a build never sees edits made meanwhile. */
export const snapshot = (dir: string, into: string): void => {
  rmSync(into, { recursive: true, force: true })
  mkdirSync(into, { recursive: true })
  for (const root of SOURCE_ROOTS) {
    cpSync(join(dir, root), join(into, root), {
      recursive: true,
      verbatimSymlinks: true,
      filter: (src) => !skipped(relative(dir, src)),
    })
  }
}
