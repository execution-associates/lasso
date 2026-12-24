import { createHash } from "node:crypto"
import { readdir, readFile, stat } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import { gzipSync } from "node:zlib"
import type { Call } from "./folder.ts"
import { FORMER_NAME } from "@throne/protocol"
import { adoptFolderPython } from "./former-name.ts"
import { fromLoginShell } from "./launch.ts"

// Hash paths, executable bits and bytes in a stable order. Reinstalling the
// same release changes timestamps but should not cost another transfer.
async function bundle(root: string) {
  const files: Array<[string, boolean, string]> = []
  async function visit(dir: string) {
    for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
      const name = join(dir, entry.name)
      if (
        (entry.name.startsWith(".") && name !== ".claude-plugin") ||
        entry.name === "node_modules" ||
        entry.name === "test" ||
        name === ".claude-plugin/types" ||
        name.endsWith(".test.ts")
      )
        continue
      if (entry.isDirectory()) await visit(name)
      else if (entry.isFile()) {
        const path = join(root, name)
        files.push([name, Boolean((await stat(path)).mode & 0o111), await readFile(path, "base64")])
      }
    }
  }
  await visit("")
  const data = JSON.stringify(files.toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  return {
    digest: createHash("sha256").update(data).digest("hex"),
    input: gzipSync(data).toString("base64"),
  }
}

// A login profile may set CLAUDE_CONFIG_DIR and print a greeting. Only the
// last marked line belongs to the probe, even if the greeting has no newline.
const marker = "throne-mod-result:"
const remote = String.raw`
import json, os, sys
from pathlib import Path

def result(value):
    print('\n${marker}' + json.dumps(value))
    sys.exit(0)

def read(path):
    try:
        if path.is_file():
            data = json.loads(path.read_bytes())
            if isinstance(data, dict):
                return data
    except (OSError, ValueError, RecursionError):
        pass
    return {}

def applies(entry):
    if not isinstance(entry, dict):
        return False
    if entry.get("scope") == "user":
        return True
    project = entry.get("projectPath")
    if entry.get("scope") not in ("project", "local") or not isinstance(project, str) or not os.path.isabs(project) or "\x00" in project:
        return False
    cwd = Path.cwd()
    folder = Path(os.path.realpath(project))
    return folder == cwd or folder in cwd.parents

def installed(config):
    plugins = config / 'plugins'
    entries = read(plugins / 'installed_plugins.json').get('plugins')
    if isinstance(entries, dict):
        for key, installs in entries.items():
            if key.startswith(('throne@', '${FORMER_NAME}@')) and isinstance(installs, list) and any(applies(i) for i in installs):
                yield key
    try:
        accounts = list((plugins / 'synced').iterdir())
    except OSError:
        return
    for account in accounts:
        entries = read(account / 'manifest.json').get('plugins')
        for name in ('throne', '${FORMER_NAME}'):
            if isinstance(entries, list) and any(isinstance(p, dict) and p.get('name') == name for p in entries):
                yield name + '@synced'

home = Path.home()
${adoptFolderPython}config = Path(os.environ.get('THRONE_SESSION_CONFIG', os.environ.get('CLAUDE_CONFIG_DIR')) or home / '.claude')
keys = [] if sys.argv[3] == 'dev' else list(installed(config))
if keys:
    try:
        enabled = json.loads((config / 'settings.json').read_bytes()).get('enabledPlugins', {})
    except FileNotFoundError:
        enabled = {}
    for key in keys:
        if enabled.get(key) is not False:
            result({"plugin": key})

digest = sys.argv[1]
target = home / '.throne' / 'mod' / digest
manifest = '.claude-plugin/plugin.json'
os.umask(0o077)
if target.parent.is_dir():
    import time
    cutoff = time.time() - 86400
    for entry in target.parent.iterdir():
        if entry.name.startswith('.stage-') or (entry.name.startswith('tmp') and len(entry.name) == 11):
            try:
                if not entry.is_symlink() and entry.is_dir() and entry.stat().st_mtime < cutoff:
                    import shutil
                    shutil.rmtree(entry)
            except OSError:
                pass
if not (target / manifest).is_file():
    if sys.argv[2] == 'probe':
        result('missing')
    import base64, fcntl, gzip, hashlib, tempfile
    data = gzip.decompress(sys.stdin.buffer.read())
    if hashlib.sha256(data).hexdigest() != digest:
        sys.exit(1)
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.stage-', dir=target.parent) as tmp:
        ready = Path(tmp) / 'ready'
        for name, executable, content in json.loads(data):
            path = ready / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(base64.b64decode(content))
            path.chmod(0o700 if executable else 0o600)
        if not (ready / manifest).is_file():
            sys.exit(1)
        # Serialize the recheck and replacement so a late writer cannot
        # move a concurrent winner's complete directory out of the way.
        lock = os.open(target.parent / '.install.lock', os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not (target / manifest).is_file():
            if os.path.lexists(target):
                os.rename(target, Path(tmp) / 'incomplete')
            os.rename(ready, target)
result({"home": str(home), "path": str(target)})
`

export function remoteMod(
  call: Call,
  log: (message: string) => void = console.warn,
  now: () => number = Date.now,
) {
  const failed = new Map<string, { retryAt: number; reason: string }>()
  const suppressed = new Set<string>()
  let cached: { root: string; pack: Awaited<ReturnType<typeof bundle>> } | undefined
  return async (
    machine: string,
    root: string,
    {
      cwd,
      configDir,
      fnoxDir,
      dev = false,
    }: {
      cwd?: string
      configDir?: string | undefined
      fnoxDir?: string | undefined
      dev?: boolean
    } = {},
  ): Promise<string | null> => {
    const previous = failed.get(machine)
    if (previous && previous.retryAt > now()) return null
    let reason = "could not package mod"
    try {
      if (cached?.root !== root || dev) cached = { root, pack: await bundle(root) }
      const { digest, input } = cached.pack
      const run = async (mode: "probe" | "install") => {
        reason = `${mode} failed`
        const result = await call<{ code: number | null; stdout?: string }>("machine.exec", {
          on: machine,
          argv: fromLoginShell([
            "python3",
            "-I",
            "-c",
            remote,
            digest,
            mode,
            dev ? "dev" : "release",
          ]),
          ...(cwd ? { cwd } : {}),
          // Terminal env precedes login exports. fnox exec runs after them.
          env: {
            ...(configDir !== undefined ? { CLAUDE_CONFIG_DIR: configDir } : {}),
            ...(fnoxDir !== undefined ? { THRONE_SESSION_CONFIG: fnoxDir } : {}),
          },
          timeout: mode === "probe" ? 15 : 20,
          ...(mode === "install" ? { input } : {}),
        })
        if (result.code !== 0) {
          reason = result.code === null ? `${mode} timed out` : `${mode} exited ${result.code}`
          throw new Error(reason)
        }
        reason = `invalid ${mode} response`
        const line = Buffer.from(result.stdout ?? "", "base64")
          .toString()
          .split(/\r?\n/)
          .findLast((line) => line.startsWith(marker))
          ?.slice(marker.length)
        if (!line) throw new Error(reason)
        return JSON.parse(line) as "missing" | { plugin?: unknown; home?: unknown; path?: unknown }
      }
      const found = await run("probe")
      const reply = found === "missing" ? await run("install") : found
      if (reply === "missing") throw new Error(reason)
      if (typeof reply.plugin === "string") {
        failed.delete(machine)
        const key = reply.plugin
        if (!suppressed.has(machine)) {
          suppressed.add(machine)
          log(
            `throne mod on ${machine}: enabled ${/^throne@[\w.-]+$/.test(key) ? key : "throne plugin"} takes precedence`,
          )
        }
        return null
      }
      const { home, path } = reply
      if (
        typeof home !== "string" ||
        !isAbsolute(home) ||
        /\p{Cc}/u.test(home) ||
        join(home, ".") !== home ||
        path !== join(home, ".throne", "mod", digest)
      )
        throw new Error(reason)
      failed.delete(machine)
      return path
    } catch {
      if (failed.get(machine)?.reason !== reason) {
        log(`throne mod on ${machine}: ${reason}`)
      }
      failed.set(machine, { retryAt: now() + 3 * 60_000, reason })
      return null
    }
  }
}
