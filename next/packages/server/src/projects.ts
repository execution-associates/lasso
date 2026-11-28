// The folders an agent can be started in: every repository found under the
// project roots, one or two levels down.
import type { Database } from "bun:sqlite"
import { readdir, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import type { Project } from "@lasso/protocol"

const roots = (): ReadonlyArray<string> =>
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

let cache: { at: number; projects: ReadonlyArray<Project> } | undefined

export async function listProjects(now = Date.now()): Promise<ReadonlyArray<Project>> {
  if (cache && now - cache.at < 30_000) return cache.projects
  const found: Array<Project> = []
  for (const root of roots()) {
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
  cache = { at: now, projects: found }
  return found
}

/**
 * The launcher's list: the repositories found under the roots, less the ones
 * the person removed, plus the folders they added. Both lists are kept in
 * the store's `kv`, so every browser sees one list.
 */
export class Projects {
  constructor(
    private readonly db: Database,
    private readonly scan: () => Promise<ReadonlyArray<Project>> = () => listProjects(),
  ) {}

  private get(key: string): Array<string> {
    const row = this.db
      .query<{ value: string }, [string]>("SELECT value FROM kv WHERE key = ?")
      .get(key)
    try {
      const parsed: unknown = row ? JSON.parse(row.value) : []
      return Array.isArray(parsed)
        ? parsed.filter((one): one is string => typeof one === "string")
        : []
    } catch {
      return []
    }
  }

  private put(key: string, value: ReadonlyArray<string>): void {
    this.db
      .query(
        "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, JSON.stringify([...new Set(value)]))
  }

  async list(): Promise<ReadonlyArray<Project>> {
    const removed = new Set(this.get("projects_removed"))
    const found = (await this.scan()).filter((one) => !removed.has(one.path))
    const have = new Set(found.map((one) => one.path))
    const added = this.get("projects_added")
      .filter((path) => !have.has(path) && !removed.has(path))
      .map((path) => ({ name: basename(path), path }))
    return [...found, ...added].toSorted((a, b) => a.name.localeCompare(b.name))
  }

  /** Adds a folder on this machine; it must exist. */
  async add(path: string): Promise<ReadonlyArray<Project>> {
    const folder = path.replace(/\/+$/, "")
    if (!folder.startsWith("/") || folder.split("/").includes("..")) {
      throw new ProjectError("a project is an absolute folder")
    }
    const info = await stat(folder).catch(() => undefined)
    if (!info?.isDirectory()) throw new ProjectError(`${folder} is not a folder here`)
    this.put(
      "projects_removed",
      this.get("projects_removed").filter((one) => one !== folder),
    )
    this.put("projects_added", [...this.get("projects_added"), folder])
    return this.list()
  }

  /** Takes a folder off the list; the folder itself is left alone. */
  async remove(path: string): Promise<ReadonlyArray<Project>> {
    const folder = path.replace(/\/+$/, "")
    this.put(
      "projects_added",
      this.get("projects_added").filter((one) => one !== folder),
    )
    if ((await this.scan()).some((one) => one.path === folder)) {
      this.put("projects_removed", [...this.get("projects_removed"), folder])
    }
    return this.list()
  }
}

export class ProjectError extends Error {}
