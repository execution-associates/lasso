import { Project } from "@throne/protocol"

export { Project }

/**
 * The projects a typed filter leaves, best first. A typed absolute path is a
 * choice of its own, ahead of the list, unless a project already has it.
 */
export const projectChoices = (
  projects: ReadonlyArray<Project>,
  filter: string,
): ReadonlyArray<Project> => {
  const text = filter.trim()
  const needle = text.toLowerCase()
  const matches = projects.filter(
    (project) =>
      needle === "" ||
      project.name.toLowerCase().includes(needle) ||
      project.path.toLowerCase().includes(needle),
  )
  const byName = [
    ...matches.filter((project) => project.name.toLowerCase().startsWith(needle)),
    ...matches.filter((project) => !project.name.toLowerCase().startsWith(needle)),
  ]
  const typed = text.replace(/\/+$/, "")
  return text.startsWith("/") && typed !== "" && !projects.some((one) => one.path === typed)
    ? [{ name: typed, path: typed }, ...byName]
    : byName
}

/** What the picker shows for a chosen folder: the project's name, else the path. */
export const projectLabel = (projects: ReadonlyArray<Project>, path: string): string =>
  projects.find((project) => project.path === path)?.name ?? path
