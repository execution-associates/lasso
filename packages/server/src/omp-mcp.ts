// omp prefixes plugin servers with the plugin name. Its native project
// files preserve the upstream id. The hidden file follows mcp.json in
// discovery order, so a server in the person's mcp.json wins too.
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import type { Database } from "bun:sqlite"
import { dirname, join } from "node:path"
import { ActionError } from "./actions.ts"
import { entries as gatewayEntries } from "./gateway-handoff.ts"

interface File {
  mcpServers?: Record<string, unknown>
  lassoGateway?: Record<string, string>
  lassoCreated?: boolean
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
  if (!existsSync(path)) file.lassoCreated = true
  if (
    !Object.keys(servers).length &&
    file.lassoCreated === true &&
    Object.keys(file).length === 2
  ) {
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

// A project config is shared by all omp processes in this folder. Persist the
// launch snapshots so an exit while lasso is down can be reconciled too.
export class OmpProjects {
  private readonly pending = new Set<string>()
  constructor(
    private readonly db: Database,
    private readonly base: () => string,
    private readonly home?: string,
  ) {
    db.run(
      "CREATE TABLE IF NOT EXISTS omp_projects(address TEXT PRIMARY KEY, cwd TEXT NOT NULL, servers TEXT NOT NULL)",
    )
  }

  private sync(cwd: string) {
    const names = new Set<string>()
    for (const row of this.db
      .query<{ servers: string }, [string]>("SELECT servers FROM omp_projects WHERE cwd=?")
      .all(cwd)) {
      for (const id of JSON.parse(row.servers) as string[]) names.add(id)
    }
    writeOmpMcp(
      cwd,
      gatewayEntries({ servers: [...names].toSorted(), hasSkills: false }, this.base()),
      this.home,
    )
  }

  async launch(cwd: string, servers: string[], run: () => Promise<{ address?: string }>) {
    if (!servers.length && !existsSync(join(cwd, ".omp"))) return run()
    const folder = realpathSync(cwd)
    const key = crypto.randomUUID()
    this.pending.add(key)
    try {
      this.db.transaction(() => {
        this.db
          .query("INSERT INTO omp_projects VALUES (?,?,?)")
          .run(key, folder, JSON.stringify(servers))
        this.sync(folder)
      })()
      const ran = await run()
      if (ran.address) {
        this.release(ran.address)
        this.db.query("UPDATE omp_projects SET address=? WHERE address=?").run(ran.address, key)
      }
      return ran
    } finally {
      this.pending.delete(key)
      this.release(key)
    }
  }

  release(address: string) {
    try {
      this.db.transaction(() => {
        const row = this.db
          .query<{ cwd: string }, [string]>(
            "DELETE FROM omp_projects WHERE address=? RETURNING cwd",
          )
          .get(address)
        if (row) this.sync(row.cwd)
      })()
    } catch {
      console.warn("Could not clean up omp MCP config. Will retry on the next fleet refresh.")
    }
  }

  reconcile(live: ReadonlySet<string>) {
    for (const { address } of this.db
      .query<{ address: string }, []>("SELECT address FROM omp_projects")
      .all()) {
      if (!live.has(address) && !this.pending.has(address)) this.release(address)
    }
  }
}
