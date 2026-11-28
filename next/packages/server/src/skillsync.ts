// Claude Code does not ask an MCP server for its skills, so the skills gate
// grants a bot are written where Claude Code does look: the bot folder's
// `.claude/skills/`. Lasso owns only what it wrote there, recorded in a
// manifest beside the skills; a skill the person put there is never touched.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { dirname, join, resolve, sep } from "node:path"

interface ExportedFile {
  readonly path: string
  readonly content_base64: string
}
interface ExportedSkill {
  readonly name: string
  readonly files?: ReadonlyArray<ExportedFile>
  readonly error?: string
}
interface Export {
  readonly unchanged?: boolean
  readonly digest: string
  readonly skills?: ReadonlyArray<ExportedSkill>
}

interface Manifest {
  digest: string
  /** The skill folders lasso wrote. */
  names: Array<string>
}

/** Asks gate for an agent's granted skills; undefined when the agent is unknown. */
export type FetchExport = (agent: string, ifNoneMatch: string | null) => Promise<Export | undefined>

const manifestName = ".lasso-gate.json"
const skillName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

const readManifest = async (dir: string): Promise<Manifest> => {
  try {
    const value = JSON.parse(await readFile(join(dir, manifestName), "utf8")) as Partial<Manifest>
    return {
      digest: typeof value.digest === "string" ? value.digest : "",
      names: Array.isArray(value.names) ? value.names.filter((name) => skillName.test(name)) : [],
    }
  } catch {
    return { digest: "", names: [] }
  }
}

/** The path of `file` inside `root`, or undefined when it would leave it. */
const inside = (root: string, file: string): string | undefined => {
  const target = resolve(root, file)
  return target.startsWith(resolve(root) + sep) ? target : undefined
}

export interface SyncResult {
  readonly changed: boolean
  readonly written: ReadonlyArray<string>
  readonly removed: ReadonlyArray<string>
  readonly skipped: ReadonlyArray<string>
}

/**
 * Makes a bot folder's granted skills match gate. A skill gate no longer
 * grants is removed only when lasso wrote it; a skill of the same name that
 * the person put there is left alone and reported as skipped.
 */
export async function syncSkills(
  folder: string,
  agent: string,
  fetchExport: FetchExport,
): Promise<SyncResult> {
  const dir = join(folder, ".claude", "skills")
  const manifest = await readManifest(dir)
  const exported = await fetchExport(agent, manifest.digest === "" ? null : manifest.digest)
  const nothing: SyncResult = { changed: false, written: [], removed: [], skipped: [] }
  if (!exported || exported.unchanged) return nothing

  const written: Array<string> = []
  const skipped: Array<string> = []
  const ours = new Set(manifest.names)
  for (const skill of exported.skills ?? []) {
    if (!skillName.test(skill.name) || skill.error || !skill.files) {
      skipped.push(skill.name)
      continue
    }
    const target = join(dir, skill.name)
    if (!ours.has(skill.name) && (await Bun.file(join(target, "SKILL.md")).exists())) {
      // The person's own skill of that name: not lasso's to replace.
      skipped.push(skill.name)
      continue
    }
    await rm(target, { recursive: true, force: true })
    for (const file of skill.files) {
      const path = inside(target, file.path)
      if (!path) continue
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, Buffer.from(file.content_base64, "base64"))
    }
    written.push(skill.name)
  }
  const removed = manifest.names.filter((name) => !written.includes(name))
  for (const name of removed) await rm(join(dir, name), { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, manifestName),
    `${JSON.stringify({ digest: exported.digest, names: written } satisfies Manifest, null, 2)}\n`,
  )
  return { changed: true, written, removed, skipped }
}
