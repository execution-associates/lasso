import { createHash } from "node:crypto"
import { constants, type Dirent } from "node:fs"
import { mkdir, open, readdir } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"
import { parse } from "yaml"
import type { GatewaySkill, GatewaySkills } from "@throne/protocol"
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
async function withDirectory<T>(path: string, fn: (path: string, stamp: string) => Promise<T>) {
  const fd = await open(
    path,
    constants.O_DIRECTORY | constants.O_NOFOLLOW | (process.platform === "darwin" ? 0x20000000 : 0),
  )
  try {
    const stat = await fd.stat()
    return await fn(
      process.platform === "linux" ? `/proc/self/fd/${fd.fd}` : path,
      `${stat.dev}:${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`,
    )
  } finally {
    await fd.close()
  }
}
interface Index {
  dirs: Map<string, { stamp: string; entries: Dirent[] }>
  files: Map<string, { stamp: string; content: Fields; resource: Fields; binary: boolean }>
}
const newIndex = (): Index => ({ dirs: new Map(), files: new Map() })
async function scan(
  root: string,
  name: string,
  previous: Index,
  next: Index,
  link: boolean,
): Promise<Local | undefined> {
  const dir = join(root, name),
    base = `skill://${name}`
  const files = new Map<string, Fields>(),
    directories = new Map<string, Fields[]>(),
    resources: Fields[] = []
  let bytes = 0,
    description = "",
    problem = "",
    metadata: Fields | undefined
  async function visit(path: string, uri: string): Promise<boolean> {
    return withDirectory(path, async (parent, stamp) => {
      const children: Fields[] = []
      directories.set(uri, children)
      const key = join(root, uri),
        cached = previous.dirs.get(key)
      const entries =
        cached?.stamp === stamp
          ? cached.entries
          : (await readdir(parent, { withFileTypes: true })).toSorted((a, b) =>
              a.name.localeCompare(b.name),
            )
      next.dirs.set(key, { stamp, entries })
      if (uri === base && !entries.some((e) => e.name === "SKILL.md")) return false
      for (const entry of entries) {
        const file = join(parent, entry.name),
          child = uri + "/" + encodeURIComponent(entry.name)
        if (entry.isDirectory()) {
          if (directories.size >= 1024) throw new Error("Too many directories")
          await visit(file, child)
          children.push({ name: entry.name, uri: child, mimeType: "inode/directory" })
          continue
        }
        if (!entry.isFile()) throw new Error("Symlinks and special files are not supported")
        if (files.size >= 512) throw new Error("Exceeds 512 files")
        const fd = await open(
          file,
          constants.O_NOFOLLOW |
            constants.O_NONBLOCK |
            (process.platform === "darwin" ? 0x20000000 : 0),
        )
        let size = 0
        const pathKey = join(root, child)
        let item = previous.files.get(pathKey)
        try {
          const stat = await fd.stat()
          size = stat.size
          if (!stat.isFile() || bytes + size > maxBytes)
            throw new Error("Invalid file or exceeds 16 MiB")
          const stamp = `${stat.dev}:${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${size}`
          if (item?.stamp !== stamp) {
            const data = Buffer.alloc(size)
            let offset = 0
            while (offset < size) {
              const { bytesRead } = await fd.read(data, offset, size - offset, null)
              if (!bytesRead) throw new Error("File changed while reading")
              offset += bytesRead
            }
            const after = await fd.stat()
            if (after.size !== size || after.ctimeMs !== stat.ctimeMs)
              throw new Error("File changed while reading")
            const text = data.toString("utf8"),
              binary = data.includes(0) || !Buffer.from(text).equals(data)
            const mimeType = entry.name.endsWith(".md")
              ? "text/markdown"
              : binary
                ? "application/octet-stream"
                : "text/plain"
            const content = {
              uri: child,
              mimeType,
              ...(binary ? { blob: data.toString("base64") } : { text }),
            }
            item = { stamp, content, resource: digest(child, data), binary }
          }
        } finally {
          await fd.close()
        }
        next.files.set(pathKey, item)
        const { content, resource, binary } = item,
          { mimeType } = content
        bytes += size
        if (child === base + "/SKILL.md") {
          if (binary) throw new Error("SKILL.md must be UTF-8 text")
          metadata = frontmatter(String(content.text), name)
          description = String(metadata.description)
        }
        if (binary) problem = "Claude Code supports text files only"
        else if (size > 100_000) problem = "Claude Code file limit is 100 KB"
        files.set(child, content)
        resources.push(resource)
        children.push({
          uri: child,
          mimeType,
          size,
          ...(child === base + "/SKILL.md" ? { name, description } : { name: entry.name }),
        })
      }
      return true
    })
  }
  try {
    if (link) throw new Error("Symlinked skill directories are not supported")
    if (!(await visit(dir, base))) return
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
  private index = newIndex()
  private pending: Promise<GatewaySkills> | undefined
  constructor(private registry: Registry) {}
  async setRoots(input: readonly string[]) {
    const roots = input.map((value) => {
      const path = value.startsWith("~/") ? join(homedir(), value.slice(2)) : value
      if (!isAbsolute(path) || path.includes("\0"))
        throw new ActionError("Expected an absolute skill root or ~/ path")
      return resolve(path)
    })
    await this.registry.storeSetting("roots", [...new Set(roots)])
    delete this.cache
    this.pending = undefined
    this.index = newIndex()
    return this.list()
  }
  private async snapshot(previous: Index, next: Index) {
    const defaultRoot = resolve(this.registry.options.stateDir ?? stateDir(), "gateway-skills")
    const roots = this.registry.setting("roots", [defaultRoot]),
      rows: Local[] = [],
      seen = new Set<string>()
    for (const root of roots) {
      try {
        if (root === defaultRoot) await mkdir(root, { recursive: true, mode: 0o700 })
        for (const item of (await readdir(root, { withFileTypes: true })).toSorted((a, b) =>
          a.name.localeCompare(b.name),
        )) {
          if (!item.isDirectory() && !item.isSymbolicLink()) continue
          const row = await scan(root, item.name, previous, next, item.isSymbolicLink())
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
    return { roots, rows, until: Date.now() + 30000 }
  }
  get ready() {
    return this.cache !== undefined
  }
  async warm(timeoutMs = 3000) {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        this.list().catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }
  async list(force = false): Promise<GatewaySkills> {
    if (!force && this.cache && this.cache.until > Date.now())
      return { roots: this.cache.roots, skills: this.cache.rows.map((r) => r.view) }
    if (this.pending) return this.pending
    const next = newIndex()
    const pending = this.snapshot(this.index, next)
      .then((snapshot) => {
        if (this.pending === pending) {
          this.index = next
          this.cache = snapshot
        }
        return { roots: snapshot.roots, skills: snapshot.rows.map((r) => r.view) }
      })
      .finally(() => {
        if (this.pending === pending) this.pending = undefined
      })
    this.pending = pending
    return pending
  }
  visible(principal: string | undefined) {
    const allowed = this.registry.permissions(
      principal === undefined ? owner : { ...owner, principal },
      "skill",
    )
    return (this.cache?.rows ?? []).filter((row) => row.entry && allowed(row.view.name))
  }
  granted(principal: string | undefined): { name: string; description: string; dir: string }[] {
    return this.visible(principal)
      .filter((r) => !r.view.problem)
      .map(({ dir, view }) => ({ dir, name: view.name, description: view.description }))
  }
}
