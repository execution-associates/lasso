// The folders an agent can be started in: every repository found under the
// project roots, one or two levels down.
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
