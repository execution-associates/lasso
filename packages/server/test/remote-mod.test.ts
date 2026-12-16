import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Call } from "../src/folder.ts"
import { remoteMod } from "../src/remote-mod.ts"

const root = join(import.meta.dir, "../../../mod")

// Run the target program with an isolated home, without sourcing real login files.
function target(home: string) {
  const calls: string[] = []
  const call: Call = async <T>(method: string, params: Record<string, unknown>) => {
    expect(method).toBe("machine.exec")
    expect(params.on).toBe("mini")
    calls.push(params.input ? "install" : "probe")
    const argv = params.argv as string[]
    const proc = Bun.spawn(argv.slice(argv.indexOf("python3")), {
      env: { HOME: home, CLAUDE_CONFIG_DIR: join(home, "config"), PATH: "/usr/bin:/bin" },
      stdin: params.input ? Buffer.from(String(params.input), "base64") : "ignore",
      stdout: "pipe",
      stderr: "ignore",
    })
    return {
      code: await proc.exited,
      stdout: Buffer.from(await new Response(proc.stdout).text()).toString("base64"),
    } as T
  }
  return { calls, install: remoteMod(call) }
}

test("concurrent starts publish one complete mod and a warm start only probes", async () => {
  const home = await mkdtemp(join(tmpdir(), "mod home "))
  try {
    const { calls, install } = target(home)
    const [a, b] = await Promise.all([install("mini", root), install("mini", root)])
    expect(a).toBeTruthy()
    expect(a).toBe(b)
    expect(await readdir(join(home, ".lasso/mod"))).toHaveLength(1)
    expect(await readFile(join(a!, "hooks/register.ts"))).toEqual(
      await readFile(join(root, "hooks/register.ts")),
    )
    expect((await stat(join(a!, "skills/panes/pane"))).mode & 0o100).toBeTruthy()
    expect(await readdir(join(a!, "hooks"))).not.toContain("register.test.ts")
    expect(await readdir(join(a!, "skills/panes"))).not.toContain("test")
    expect(await readdir(join(a!, ".claude-plugin"))).not.toContain("types")
    calls.length = 0
    expect(await install("mini", root)).toBe(a)
    expect(calls).toEqual(["probe"])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test("an enabled plugin on the target wins even on cache hits, and ambiguous reads skip the flag", async () => {
  const home = await mkdtemp(join(tmpdir(), "mod-config-"))
  try {
    const { calls, install } = target(home)
    const config = join(home, "config")
    const plugins = join(config, "plugins")
    await mkdir(join(plugins, "synced/account"), { recursive: true })
    await writeFile(
      join(plugins, "installed_plugins.json"),
      JSON.stringify({ plugins: { "lasso@x": [{ scope: "user" }] } }),
    )
    expect(await install("mini", root)).toBeNull()
    expect(calls).toEqual(["probe"])
    await writeFile(
      join(config, "settings.json"),
      JSON.stringify({ enabledPlugins: { "lasso@x": false } }),
    )
    expect(await install("mini", root)).toBeTruthy()
    await writeFile(
      join(plugins, "synced/account/manifest.json"),
      JSON.stringify({ plugins: [{ name: "lasso" }] }),
    )
    expect(await install("mini", root)).toBeNull()
    await writeFile(join(config, "settings.json"), "{")
    expect(await install("mini", root)).toBeNull()
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test("a failed upload leaves the session free to start without a mod", async () => {
  const install = remoteMod(async <T>(_: string, params: Record<string, unknown>) => {
    if (params.input) throw new Error("offline")
    return { code: 0, stdout: Buffer.from("missing").toString("base64") } as T
  })
  expect(await install("mini", root)).toBeNull()
})
