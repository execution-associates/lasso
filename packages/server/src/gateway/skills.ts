import { createHash } from "node:crypto"
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
} from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"
import { parse } from "yaml"
import type { GatewaySkill, GatewaySkills } from "@lasso/protocol"
import { ActionError } from "../actions.ts"
import { stateDir } from "../store.ts"
import { type Registry, owner, validSkillName } from "./registry.ts"
import { type Fields, object, RpcError } from "./protocol.ts"

export const skillExtension = "io.modelcontextprotocol/skills"
export const complete = { resultType: "complete", ttlMs: 0, cacheScope: "private" }
export const invalid = () => new RpcError(-32602, "Unknown skill, file or directory")
export const digest = (uri: string, bytes: Buffer) => ({
  uri,
  digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
  size: bytes.length,
})
export const maxBytes = 16 * 1024 * 1024
export function page(key: string, items: Fields[], cursor: unknown) {
  const start =
    cursor === undefined
      ? 0
      : typeof cursor === "string" && /^\d+$/.test(cursor)
        ? Number(cursor)
        : -1
  if (start < 0 || (cursor !== undefined && start >= items.length))
    throw new RpcError(-32602, "Invalid cursor")
  const end = start + 25
  return {
    ...complete,
    [key]: items.slice(start, end),
    ...(end < items.length ? { nextCursor: String(end) } : {}),
  }
}
interface Local {
  view: GatewaySkill
  dir: string
  entry?: Fields
  files: Map<string, Fields>
  directories: Map<string, Fields[]>
}
function frontmatter(text: string, name: string) {
  const yaml = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[1]
  if (!yaml) throw new Error("Missing YAML frontmatter")
  let data: Fields
  try {
    data = object(parse(yaml, { maxAliasCount: 0, stringKeys: true }))
  } catch {
    throw new Error("Invalid YAML frontmatter")
  }
  if (data.name !== name || !validSkillName(name))
    throw new Error("Invalid skill name or directory name mismatch")
  const { description, compatibility, metadata, license } = data
  if (typeof description !== "string" || !description.trim() || [...description].length > 1024)
    throw new Error("Expected a description of 1–1024 characters")
  if (
    (compatibility !== undefined &&
      (typeof compatibility !== "string" || [...compatibility].length > 500)) ||
    (license !== undefined && typeof license !== "string") ||
    (data["allowed-tools"] !== undefined && typeof data["allowed-tools"] !== "string") ||
    (metadata !== undefined &&
      (metadata !== object(metadata) ||
        Object.values(object(metadata)).some((v) => typeof v !== "string")))
  )
    throw new Error("Invalid optional skill metadata")
  JSON.stringify(data, (_, value) => {
    if (typeof value === "number" && !Number.isFinite(value))
      throw new Error("Expected JSON-compatible metadata")
    return value
  })
  return data
}
// Keep parent directories open while traversing on Linux. Replacing a name with a
// link cannot redirect the next open. On Darwin O_NOFOLLOW_ANY checks all components.
function withDirectory<T>(path: string, fn: (path: string) => T) {
  const fd = openSync(
    path,
    constants.O_DIRECTORY | constants.O_NOFOLLOW | (process.platform === "darwin" ? 0x20000000 : 0),
  )
  try {
    return fn(process.platform === "linux" ? `/proc/self/fd/${fd}` : path)
  } finally {
    closeSync(fd)
  }
}
function scan(root: string, name: string): Local | undefined {
  const dir = join(root, name),
    base = `skill://${name}`
  const files = new Map<string, Fields>(),
    directories = new Map<string, Fields[]>(),
    resources: Fields[] = []
  let bytes = 0,
    description = "",
    problem = "",
    metadata: Fields | undefined
  function visit(path: string, uri: string): boolean {
    return withDirectory(path, (parent) => {
      const children: Fields[] = []
      directories.set(uri, children)
      const entries = readdirSync(parent, { withFileTypes: true }).toSorted((a, b) =>
        a.name.localeCompare(b.name),
      )
      if (uri === base && !entries.some((e) => e.name === "SKILL.md")) return false
      for (const entry of entries) {
        const file = join(parent, entry.name),
          child = uri + "/" + encodeURIComponent(entry.name)
        if (entry.isDirectory()) {
          if (directories.size >= 1024) throw new Error("Too many directories")
          visit(file, child)
          children.push({ name: entry.name, uri: child, mimeType: "inode/directory" })
          continue
        }
        if (!entry.isFile()) throw new Error("Symlinks and special files are not supported")
        if (files.size >= 512) throw new Error("Exceeds 512 files")
        const fd = openSync(
          file,
          constants.O_NOFOLLOW |
            constants.O_NONBLOCK |
            (process.platform === "darwin" ? 0x20000000 : 0),
        )
        let data: Buffer
        try {
          const stat = fstatSync(fd)
          if (!stat.isFile() || bytes + stat.size > maxBytes)
            throw new Error("Invalid file or exceeds 16 MiB")
          data = Buffer.alloc(stat.size)
          let offset = 0
          while (offset < data.length) {
            const n = readSync(fd, data, offset, data.length - offset, null)
            if (!n) throw new Error("File changed while reading")
            offset += n
          }
          if (fstatSync(fd).size !== stat.size) throw new Error("File changed while reading")
        } finally {
          closeSync(fd)
        }
        bytes += data.length
        if (bytes > maxBytes) throw new Error("Exceeds 16 MiB")
        const text = data.toString("utf8"),
          binary = data.includes(0) || !Buffer.from(text).equals(data)
        if (child === base + "/SKILL.md") {
          if (binary) throw new Error("SKILL.md must be UTF-8 text")
          metadata = frontmatter(text, name)
          description = String(metadata.description)
        }
        if (binary) problem = "Claude Code supports text files only"
        else if (data.length > 100_000) problem = "Claude Code file limit is 100 KB"
        const mimeType = entry.name.endsWith(".md")
          ? "text/markdown"
          : binary
            ? "application/octet-stream"
            : "text/plain"
        files.set(child, {
          uri: child,
          mimeType,
          ...(binary ? { blob: data.toString("base64") } : { text }),
        })
        resources.push(digest(child, data))
        children.push({
          uri: child,
          mimeType,
          size: data.length,
          ...(child === base + "/SKILL.md" ? { name, description } : { name: entry.name }),
        })
      }
      return true
    })
  }
  try {
    if (!visit(dir, base)) return
    if (!metadata) throw new Error("Missing SKILL.md")
    if (bytes > 400_000) problem = "Claude Code skill limit is 400 KB"
    return {
      dir,
      view: { root, name, description, bytes, files: files.size, problem },
      files,
      directories,
      entry: { uri: base + "/SKILL.md", frontmatter: metadata, resources },
    }
  } catch (error) {
    problem =
      error instanceof Error && !("code" in error) ? error.message : "Cannot read skill directory"
    return {
      dir,
      view: { root, name, description, bytes, files: files.size, problem },
      files: new Map(),
      directories: new Map(),
    }
  }
}
export class Skills {
  private cache?: { roots: string[]; until: number; rows: Local[] }
  constructor(private registry: Registry) {}
  setRoots(input: readonly string[]) {
    const roots = input.map((value) => {
      const path = value.startsWith("~/") ? join(homedir(), value.slice(2)) : value
      if (!isAbsolute(path) || path.includes("\0"))
        throw new ActionError("Expected an absolute skill root or ~/ path")
      return resolve(path)
    })
    this.registry.storeSetting("roots", [...new Set(roots)])
    delete this.cache
    return this.list()
  }
  private snapshot() {
    if (this.cache && Date.now() < this.cache.until) return this.cache
    const defaultRoot = resolve(this.registry.options.stateDir ?? stateDir(), "gateway-skills")
    const roots = this.registry.setting("roots", [defaultRoot]),
      rows: Local[] = [],
      seen = new Set<string>()
    for (const root of roots) {
      try {
        if (root === defaultRoot) mkdirSync(root, { recursive: true, mode: 0o700 })
        for (const item of readdirSync(root, { withFileTypes: true }).toSorted((a, b) =>
          a.name.localeCompare(b.name),
        )) {
          if (!item.isDirectory()) continue
          const row = scan(root, item.name)
          if (!row) continue
          if (seen.has(item.name)) {
            row.view = { ...row.view, problem: "Shadowed by an earlier root" }
            delete row.entry
          } else if (row.entry) {
            if (seen.size >= 100)
              row.view = {
                ...row.view,
                problem: [row.view.problem, "Claude Code server limit is 100 skills"]
                  .filter(Boolean)
                  .join(". "),
              }
            seen.add(item.name)
          }
          rows.push(row)
        }
      } catch {
        rows.push({
          dir: root,
          view: {
            name: "",
            description: "",
            root,
            files: 0,
            bytes: 0,
            problem: "Cannot read skill root",
          },
          files: new Map(),
          directories: new Map(),
        })
      }
    }
    return (this.cache = { roots, rows, until: Date.now() + 2000 })
  }
  list(): GatewaySkills {
    const { roots, rows } = this.snapshot()
    return { roots, skills: rows.map((r) => r.view) }
  }
  visible(principal: string | undefined) {
    const allowed = this.registry.permissions(
      principal === undefined ? owner : { ...owner, principal },
      "skill",
    )
    return this.snapshot().rows.filter((row) => row.entry && allowed(row.view.name))
  }
  granted(principal: string | undefined): { name: string; description: string; dir: string }[] {
    return this.visible(principal)
      .filter((r) => !r.view.problem)
      .map(({ dir, view }) => ({ dir, name: view.name, description: view.description }))
  }
}
