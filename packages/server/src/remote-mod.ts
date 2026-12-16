import { createHash } from "node:crypto"
import { readdir, readFile, stat } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import { gzipSync } from "node:zlib"
import type { Call } from "./folder.ts"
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

// Check on the target, in the same login environment as Claude Code. Only
// a path or a cache miss crosses back. Any uncertain plugin state (including
// unreadable JSON) skips the flag. A project install may apply here too.
const remote = `
import json, os, sys
from pathlib import Path

def read(path):
    try:
        return json.loads(path.read_bytes())
    except FileNotFoundError:
        return {}

home = Path.home()
config = Path(os.environ.get('CLAUDE_CONFIG_DIR') or home / '.claude')
plugins = config / 'plugins'
keys = {k for k in read(plugins / 'installed_plugins.json').get('plugins', {}) if k.startswith('lasso@')}
try:
    accounts = os.listdir(plugins / 'synced')
except FileNotFoundError:
    accounts = []
for account in accounts:
    manifest = read(plugins / 'synced' / account / 'manifest.json')
    if any(p['name'] == 'lasso' for p in manifest.get('plugins', [])):
        keys.add('lasso@synced')
enabled = read(config / 'settings.json').get('enabledPlugins', {})
if any(enabled.get(k) is not False for k in keys) or any(k.startswith('lasso@') and v for k,v in enabled.items()):
    sys.exit(0)

digest = sys.argv[1]
target = home / '.lasso' / 'mod' / digest
manifest = '.claude-plugin/plugin.json'
if not (target / manifest).is_file():
    if sys.argv[2] == 'probe':
        print('missing')
        sys.exit(0)
    import base64, gzip, hashlib, tempfile
    data = gzip.decompress(sys.stdin.buffer.read())
    if hashlib.sha256(data).hexdigest() != digest:
        sys.exit(1)
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        for name, executable, content in json.loads(data):
            path = Path(tmp) / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(base64.b64decode(content))
            path.chmod(0o700 if executable else 0o600)
        if not (Path(tmp) / manifest).is_file():
            sys.exit(1)
        try:
            os.rename(tmp, target)
        except OSError:
            if not (target / manifest).is_file():
                raise
print(target)
`

export function remoteMod(call: Call) {
  let cached: { root: string; pack: Awaited<ReturnType<typeof bundle>> } | undefined
  return async (machine: string, root: string): Promise<string | null> => {
    try {
      if (cached?.root !== root || process.env.LASSO_DEV_MOD_DIR)
        cached = { root, pack: await bundle(root) }
      const { digest, input } = cached.pack
      const run = async (mode: "probe" | "install") => {
        const result = await call<{ code: number | null; stdout?: string }>("machine.exec", {
          on: machine,
          argv: fromLoginShell(["python3", "-I", "-c", remote, digest, mode]),
          timeout: mode === "probe" ? 3 : 20,
          ...(mode === "install" ? { input } : {}),
        })
        return result.code === 0
          ? Buffer.from(result.stdout ?? "", "base64")
              .toString()
              .trim()
          : ""
      }
      const found = await run("probe")
      const path = found === "missing" ? await run("install") : found
      return isAbsolute(path) && !path.includes("\n") && path.endsWith(`/.lasso/mod/${digest}`)
        ? path
        : null
    } catch {
      return null
    }
  }
}
