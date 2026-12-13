// omp prefixes plugin servers with the plugin name. Its native project
// files preserve the upstream id. The hidden file follows mcp.json in
// discovery order, so a server in the person's mcp.json wins too.
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import { ActionError } from "./actions.ts"
import type { entries as gatewayEntries } from "./gateway-handoff.ts"

interface File {
  mcpServers?: Record<string, unknown>
  lassoGateway?: Record<string, string>
}

const object = (x: unknown) => x && typeof x === "object" && !Array.isArray(x)

function read(path: string): File {
  if (!existsSync(path)) return {}
  if (!lstatSync(path).isFile()) throw new ActionError(`Expected a regular file at ${path}`)
  try {
    const file: File = JSON.parse(readFileSync(path, "utf8"))
    if (object(file) && (file.mcpServers === undefined || object(file.mcpServers))) return file
  } catch {}
  throw new ActionError(`Cannot merge MCP servers into ${path}`)
}

export function writeOmpMcp(
  cwd: string,
  entries: ReturnType<typeof gatewayEntries>,
  home?: string,
) {
  const dir = join(cwd, ".omp")
  const names = [".omp/.mcp.json", ".omp/mcp.json"]
  const adding = Object.keys(entries).length > 0
  if (!adding && !names.some((n) => existsSync(join(cwd, n)))) return
  if (existsSync(dir) && !lstatSync(dir).isDirectory())
    throw new ActionError(`Expected a directory at ${dir}`)
  const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd, stderr: "ignore" })
  const repo = git(
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "info/exclude",
    "--show-prefix",
  )
  const tracked = repo.success
    ? git("ls-files", "--", ...names)
        .stdout.toString()
        .split("\n")
    : []
  const name = names.find((n) => !tracked.includes(n))
  if (!name) {
    if (adding)
      throw new ActionError(
        "Both omp MCP files are tracked. Leave one untracked for gateway servers.",
      )
    return
  }
  const path = join(cwd, name)
  let file: File
  try {
    file = read(path)
  } catch (error) {
    if (!adding) return
    throw error
  }
  if (!adding && !file.lassoGateway) return
  const before = JSON.stringify(file)
  const servers = { ...file.mcpServers }
  // Remember just the URLs. A person editing a generated entry takes it over.
  for (const [id, url] of Object.entries(file.lassoGateway ?? {})) {
    if (
      typeof url === "string" &&
      url.startsWith("http://127.0.0.1:") &&
      Bun.deepEquals(servers[id], {
        type: "http",
        url,
        headers: { "X-Lasso-Terminal": "${HC_TERMINAL_ID}" },
      })
    )
      delete servers[id]
  }
  delete file.lassoGateway
  const managed: Record<string, string> = {}
  const alternate = names.find((n) => n !== name)!
  const own = new Set(Object.keys(servers))
  if (adding) {
    const files = [join(cwd, alternate)]
    if (home) files.push(join(home, "mcp.json"), join(home, ".mcp.json"))
    for (const file of files) {
      // Discovery is first-wins. Avoid shadowing even user-level entries.
      try {
        for (const id of Object.keys(read(file).mcpServers ?? {})) own.add(id)
      } catch {
        // Leave symlinks and non-JSON configurations to omp itself.
      }
    }
  }
  for (const [id, entry] of Object.entries(entries)) {
    if (own.has(id)) continue
    servers[id] = entry
    managed[id] = entry.url
  }
  if (Object.keys(managed).length) file.lassoGateway = managed
  if (!Object.keys(servers).length && !file.mcpServers) return
  file.mcpServers = servers
  if (before === JSON.stringify(file)) return
  if (!Object.keys(servers).length && Object.keys(file).length === 1) {
    rmSync(path, { force: true })
    return
  }
  if (repo.success && !existsSync(path) && !git("check-ignore", "-q", "--", name).success) {
    const [exclude, prefix] = repo.stdout.toString().split("\n")
    if (!exclude || prefix === undefined) throw new ActionError("Cannot locate git info/exclude")
    mkdirSync(dirname(exclude), { recursive: true })
    appendFileSync(exclude, `\n/${prefix.replace(/[\\*?[\]]/g, "\\$&")}${name}\n`)
    if (!git("check-ignore", "-q", "--", name).success)
      throw new ActionError(`Git cannot ignore ${name}`)
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const temp = `${path}.${crypto.randomUUID()}`
  writeFileSync(temp, JSON.stringify(file, null, 2) + "\n", { mode: 0o600, flag: "wx" })
  renameSync(temp, path)
}
