// A bot's skills: the folders under its own `.claude/skills/`, each with a
// SKILL.md whose frontmatter names and describes it. Read only; a skill is
// made or changed by writing its folder.
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

export interface Skill {
  readonly name: string
  readonly description: string
}

const unquote = (value: string): string => {
  const text = value.trim()
  if (text.length >= 2 && (text[0] === '"' || text[0] === "'") && text.at(-1) === text[0]) {
    const inner = text.slice(1, -1)
    return text[0] === '"'
      ? inner.replace(/\\"/g, '"').replace(/\\n/g, "\n")
      : inner.replace(/''/g, "'")
  }
  return text
}

/**
 * The `name` and `description` of a SKILL.md's YAML frontmatter: plain,
 * quoted, or a folded (`>`) or literal (`|`) block. Nothing else of YAML.
 */
export function frontmatter(text: string): Record<string, string> {
  const lines = text.replace(/\r\n/g, "\n").split("\n")
  if (lines[0]?.trim() !== "---") return {}
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---")
  if (end < 0) return {}
  const out: Record<string, string> = {}
  for (let index = 1; index < end; index++) {
    const match = /^([A-Za-z_][\w-]*):\s?(.*)$/.exec(lines[index] ?? "")
    if (!match?.[1]) continue
    const key = match[1]
    const value = match[2] ?? ""
    if (/^[>|][+-]?\s*$/.test(value)) {
      const block: Array<string> = []
      while (index + 1 < end && /^(\s+|$)/.test(lines[index + 1] ?? "")) {
        block.push((lines[index + 1] ?? "").trim())
        index++
      }
      out[key] = value.startsWith(">")
        ? block.filter((one) => one !== "").join(" ")
        : block.join("\n").trim()
    } else {
      out[key] = unquote(value)
    }
  }
  return out
}

/** The skills in a folder's `.claude/skills/`, by name. */
export async function listSkills(folder: string): Promise<ReadonlyArray<Skill>> {
  const root = join(folder, ".claude", "skills")
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  const skills: Array<Skill> = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue
    const text = await readFile(join(root, entry.name, "SKILL.md"), "utf8").catch(() => undefined)
    if (text === undefined) continue
    const meta = frontmatter(text.slice(0, 64 * 1024))
    skills.push({ name: meta.name || entry.name, description: meta.description ?? "" })
  }
  return skills.toSorted((a, b) => a.name.localeCompare(b.name))
}
