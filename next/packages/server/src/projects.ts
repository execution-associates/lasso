// The folders an agent can be started in: every repository found under the
// folders the person names (the roots), one or two levels down. The roots are
// the whole of the configuration, as in today's lasso.
import type { Database } from "bun:sqlite"
import { readdir, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import type { Project } from "@lasso/protocol"

/** The roots a lasso that was never told starts with: LASSO_PROJECT_ROOTS, else ~/projects. */
export const defaultRoots = (): ReadonlyArray<string> =>
  (process.env.LASSO_PROJECT_ROOTS ?? join(homedir(), "projects"))
    .split(":")
    .map((root) => root.trim())
    .filter((root) => root !== "")

const isRepository = async (folder: string): Promise<boolean> => {
  for (const marker of [".git", ".jj"]) {
    try {
      await stat(join(folder, marker))
      return true
    } catch {
      // Not this marker.
    }
  }
  return false
}

const folders = async (parent: string): Promise<ReadonlyArray<string>> => {
  try {
    const entries = await readdir(parent, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => join(parent, entry.name))
  } catch {
    return []
  }
}

let cache: { at: number; key: string; projects: ReadonlyArray<Project> } | undefined

export async function listProjects(
  roots: ReadonlyArray<string>,
  now = Date.now(),
): Promise<ReadonlyArray<Project>> {
  const key = roots.join("\0")
  if (cache && cache.key === key && now - cache.at < 30_000) return cache.projects
  const found: Array<Project> = []
  for (const root of roots) {
    for (const folder of await folders(root)) {
      if (await isRepository(folder)) {
        found.push({ name: basename(folder), path: folder })
        continue
      }
      // A folder of repositories, such as an organisation's.
      for (const inner of await folders(folder)) {
        if (await isRepository(inner)) {
          found.push({ name: `${basename(folder)}/${basename(inner)}`, path: inner })
        }
      }
    }
  }
  found.sort((a, b) => a.name.localeCompare(b.name))
  cache = { at: now, key, projects: found }
  return found
}

/** The roots, kept in the store's `kv` so every browser sees one list, and the repositories under them. */
export class Projects {
  constructor(
    private readonly db: Database,
    private readonly scan: (
      roots: ReadonlyArray<string>,
    ) => Promise<ReadonlyArray<Project>> = listProjects,
  ) {}

  roots(): ReadonlyArray<string> {
    const row = this.db
      .query<{ value: string }, [string]>("SELECT value FROM kv WHERE key = ?")
      .get("project_roots")
    if (!row) return defaultRoots()
    try {
      const parsed: unknown = JSON.parse(row.value)
      return Array.isArray(parsed)
        ? parsed.filter((one): one is string => typeof one === "string")
        : defaultRoots()
    } catch {
      return defaultRoots()
    }
  }

  private put(roots: ReadonlyArray<string>): ReadonlyArray<string> {
    const unique = [...new Set(roots)]
    this.db
      .query(
        "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run("project_roots", JSON.stringify(unique))
    return unique
  }

  list(): Promise<ReadonlyArray<Project>> {
    return this.scan(this.roots())
  }

  /** Adds a folder on this machine to look in; it must exist. */
  async addRoot(path: string): Promise<ReadonlyArray<string>> {
    const folder = path.trim().replace(/\/+$/, "")
    if (!folder.startsWith("/") || folder.split("/").includes("..")) {
      throw new ProjectError("a folder to look in is an absolute path")
    }
    const info = await stat(folder).catch(() => undefined)
    if (!info?.isDirectory()) throw new ProjectError(`${folder} is not a folder here`)
    return this.put([...this.roots(), folder])
  }

  /** Stops looking in a folder; the folder itself is left alone. */
  removeRoot(path: string): ReadonlyArray<string> {
    const folder = path.trim().replace(/\/+$/, "")
    return this.put(this.roots().filter((one) => one !== folder))
  }
}

export class ProjectError extends Error {}
