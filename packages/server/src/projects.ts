// The folders an agent can be started in: every repository found under the
// folders the person names (the roots), one or two levels down. The roots are
// the whole of the configuration, as in today's throne.
import type { Db } from "@throne/chat-server/pg"
import { readdir, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import type { Project } from "@throne/protocol"

/** The roots a throne that was never told starts with: THRONE_PROJECT_ROOTS, else ~/projects. */
export const defaultRoots = (): ReadonlyArray<string> =>
  (process.env.THRONE_PROJECT_ROOTS ?? join(homedir(), "projects"))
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
    private readonly db: Db,
    private readonly scan: (
      roots: ReadonlyArray<string>,
    ) => Promise<ReadonlyArray<Project>> = listProjects,
  ) {}

  async roots(): Promise<ReadonlyArray<string>> {
    const row = await this.db.get<{ value: string }>(
      "SELECT value FROM kv WHERE key = ?",
      "project_roots",
    )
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

  private async put(roots: ReadonlyArray<string>): Promise<ReadonlyArray<string>> {
    const unique = [...new Set(roots)]
    await this.db.run(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      "project_roots",
      JSON.stringify(unique),
    )
    return unique
  }

  async list(): Promise<ReadonlyArray<Project>> {
    return this.scan(await this.roots())
  }

  /**
   * Replaces the folders to look in, as the person wrote them, one a line: `~`
   * is the home folder, each must then be an absolute path, and repeats and
   * blank lines drop. The folders themselves are not touched or required.
   */
  async setRoots(paths: ReadonlyArray<string>): Promise<ReadonlyArray<string>> {
    const folders = paths
      .map((one) => one.trim())
      .filter((one) => one !== "")
      .map((one) =>
        one === "~" ? homedir() : one.startsWith("~/") ? join(homedir(), one.slice(2)) : one,
      )
      .map((one) => (one === "/" ? one : one.replace(/\/+$/, "")))
    for (const folder of folders) {
      if (!folder.startsWith("/") || folder.split("/").includes("..")) {
        throw new ProjectError(`${folder} is not an absolute path (or one under ~)`)
      }
    }
    return this.put(folders)
  }
}

export class ProjectError extends Error {}
