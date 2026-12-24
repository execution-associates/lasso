import { makeSessionMod } from "../src/session-mod.ts"
import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Call } from "../src/folder.ts"
import { remoteMod } from "../src/remote-mod.ts"

const root = join(import.meta.dir, "../../../mod")

// Run the target program with an isolated home, without sourcing real login files.
function target(home: string) {
  const calls: string[] = []
  const logs: string[] = []
  const call: Call = async <T>(method: string, params: Record<string, unknown>) => {
    expect(method).toBe("machine.exec")
    expect(params.on).toBe("mini")
    calls.push(params.input ? "install" : "probe")
    const argv = params.argv as string[]
    const proc = Bun.spawn(argv, {
      cwd: String(params.cwd ?? home),
      env: {
        HOME: home,
        CLAUDE_CONFIG_DIR: join(home, "config"),
        PATH: "/usr/bin:/bin",
        ...(params.env as Record<string, string>),
      },
      stdin: params.input ? Buffer.from(String(params.input), "base64") : "ignore",
      stdout: "pipe",
      stderr: "ignore",
    })
    return {
      code: await proc.exited,
      stdout: Buffer.from(await new Response(proc.stdout).text()).toString("base64"),
    } as T
  }
  return { call, calls, logs, install: remoteMod(call, (line) => logs.push(line)) }
}

test("concurrent starts publish one complete mod and a warm start only probes", async () => {
  const home = await mkdtemp(join(tmpdir(), "mod home "))
  try {
    const { calls, install } = target(home)
    const [a, b] = await Promise.all([install("mini", root), install("mini", root)])
    expect(a).toBeTruthy()
    expect(a).toBe(b)
    expect(await readdir(join(home, ".throne/mod"))).toHaveLength(2)
    expect((await stat(join(home, ".throne/mod/.install.lock"))).mode & 0o777).toBe(0o600)
    expect(await readFile(join(a!, "hooks/register.ts"))).toEqual(
      await readFile(join(root, "hooks/register.ts")),
    )
    // The panes skill's canvas runs from here where throne is not installed (bun or node).
    expect(await readFile(join(a!, "skills/panes/src/main.ts"))).toEqual(
      await readFile(join(root, "skills/panes/src/main.ts")),
    )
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
      JSON.stringify({ plugins: { "throne@x": [{ scope: "user" }] } }),
    )
    expect(await install("mini", root)).toBeNull()
    expect(calls).toEqual(["probe"])
    await writeFile(
      join(config, "settings.json"),
      JSON.stringify({ enabledPlugins: { "throne@x": false } }),
    )
    expect(await install("mini", root)).toBeTruthy()
    await writeFile(
      join(plugins, "synced/account/manifest.json"),
      JSON.stringify({ plugins: [{ name: "throne" }] }),
    )
    expect(await install("mini", root)).toBeNull()
    await writeFile(join(config, "settings.json"), "{")
    expect(await install("mini", root)).toBeNull()
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test("a failed upload leaves the session free to start without a mod", async () => {
  const logs: string[] = []
  let attempts = 0
  const install = remoteMod(
    async <T>(_: string, params: Record<string, unknown>) => {
      attempts++
      if (params.input) throw new Error("offline")
      return { code: 0, stdout: Buffer.from('throne-mod-result:"missing"').toString("base64") } as T
    },
    (line) => logs.push(line),
  )
  expect(await install("mini", root)).toBeNull()
  expect(await install("mini", root)).toBeNull()
  expect(attempts).toBe(2)
  expect(logs).toEqual(["throne mod on mini: install failed"])
})

test("profile noise, bucket files, odd manifests and stale settings do not hide the bundle", async () => {
  const home = await mkdtemp(join(tmpdir(), "mod-profile-"))
  try {
    const { install, logs } = target(home)
    await writeFile(
      join(home, ".bash_profile"),
      `printf 'throne-mod-result:plugin throne@noise\nhello'\nexport CLAUDE_CONFIG_DIR="$HOME/profile"\n`,
    )
    const config = join(home, "profile")
    const plugins = join(config, "plugins")
    await mkdir(join(plugins, "synced/account"), { recursive: true })
    await mkdir(join(plugins, "synced/bad/manifest.json"), { recursive: true })
    await writeFile(join(plugins, "synced/.bucket-account"), "bucket")
    await writeFile(
      join(plugins, "synced/account/manifest.json"),
      JSON.stringify({ plugins: [null, { name: "other" }] }),
    )
    await writeFile(
      join(plugins, "installed_plugins.json"),
      JSON.stringify({ plugins: { "throne@empty": [] } }),
    )
    await writeFile(
      join(config, "settings.json"),
      JSON.stringify({ enabledPlugins: { "throne@stale": true } }),
    )
    expect(await install("mini", root)).toBeTruthy()
    expect(logs).toEqual([])
    await writeFile(
      join(plugins, "synced/account/manifest.json"),
      JSON.stringify({ plugins: [{ name: "throne" }] }),
    )
    expect(await install("mini", root)).toBeNull()
    expect(await install("mini", root)).toBeNull()
    expect(logs).toEqual(["throne mod on mini: enabled throne@synced takes precedence"])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test("staging is private, repairs partial targets and only expires abandoned temporary directories", async () => {
  const home = await mkdtemp(join(tmpdir(), "mod-stage-"))
  try {
    const { install } = target(home)
    const dir = (await install("mini", root))!
    const parent = join(home, ".throne/mod")
    expect((await stat(parent)).mode & 0o777).toBe(0o700)
    await rm(join(dir, ".claude-plugin/plugin.json"))
    await writeFile(join(dir, "junk"), "incomplete")
    for (const name of [".stage-old", "tmp12345678", ".stage-live", "a".repeat(64)]) {
      const path = join(parent, name)
      await mkdir(path)
      if (name !== ".stage-live") await utimes(path, 1, 1)
    }
    expect(await install("mini", root)).toBe(dir)
    expect(await readdir(dir)).not.toContain("junk")
    expect(await readdir(join(dir, ".claude-plugin"))).toContain("plugin.json")
    expect(await readdir(parent)).toHaveLength(4)
    expect(await readdir(parent)).toContain(".stage-live")
    expect(await readdir(parent)).toContain("a".repeat(64))
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test("sessionMod applies terminal env, login exports and fnox in launch order before a dev override", async () => {
  const home = await mkdtemp(join(tmpdir(), "mod-session-"))
  try {
    const { call, logs } = target(home)
    const env: Record<string, string> = { THRONE_MOD_DIR: root }
    const sessionMod = makeSessionMod(call, env, (line) => logs.push(line))
    const dir = join(home, "bot config")
    await mkdir(join(dir, "plugins"), { recursive: true })
    await writeFile(
      join(dir, "plugins/installed_plugins.json"),
      JSON.stringify({ plugins: { "throne@project": [{ scope: "project", projectPath: home }] } }),
    )
    const session = { cwd: home, configDir: dir }
    const path = await sessionMod("mini", { cwd: home })
    expect(path).toBeTruthy()
    expect(await sessionMod("mini", session)).toBeNull()
    await writeFile(join(home, ".bash_profile"), 'export CLAUDE_CONFIG_DIR="$HOME/profile"\n')
    expect(await sessionMod("mini", session)).toBe(path)
    const bot = { ...session, fnoxConfig: async () => dir }
    expect(await sessionMod("mini", bot)).toBeNull()
    expect(logs).toEqual(["throne mod on mini: enabled throne@project takes precedence"])
    env.THRONE_DEV_MOD_DIR = root
    expect(await sessionMod("mini", bot)).toBe(path)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test("failures back off per machine, report changed reasons and reset on success", async () => {
  let clock = 0
  let calls = 0
  let code: number | null = null
  const logs: string[] = []
  const install = remoteMod(
    async <T>(_: string, params: Record<string, unknown>) => {
      calls++
      const digest = (params.argv as string[]).at(-3)
      return {
        code,
        stdout: Buffer.from(
          `throne-mod-result:{"home":"/remote","path":"/remote/.throne/mod/${digest}"}`,
        ).toString("base64"),
      } as T
    },
    (line) => logs.push(line),
    () => clock,
  )
  expect(await install("mini", root)).toBeNull()
  clock += 60_000
  expect(await install("mini", root)).toBeNull()
  expect(calls).toBe(1)
  code = 0
  expect(await install("other", root)).toBeTruthy()
  clock += 120_000
  code = 1
  expect(await install("mini", root)).toBeNull()
  expect(logs).toEqual([
    "throne mod on mini: probe timed out",
    "throne mod on mini: probe exited 1",
  ])
  clock += 180_000
  expect(await install("mini", root)).toBeNull()
  expect(logs).toHaveLength(2)
  clock += 180_000
  code = 0
  expect(await install("mini", root)).toBeTruthy()
  code = 1
  expect(await install("mini", root)).toBeNull()
  expect(logs).toHaveLength(3)
  expect(calls).toBe(6)
})

test("a plugin key cannot inject a second result line and the response must match the reported home", async () => {
  const home = await mkdtemp(join(tmpdir(), "mod-result-"))
  try {
    const { install, logs } = target(home)
    const path = await install("mini", root)
    expect(path).toBeTruthy()
    const key = `throne@odd\nthrone-mod-result:${JSON.stringify({ home, path })}`
    await mkdir(join(home, "config/plugins"), { recursive: true })
    await writeFile(
      join(home, "config/plugins/installed_plugins.json"),
      JSON.stringify({ plugins: { [key]: [{ scope: "user" }] } }),
    )
    expect(await install("mini", root)).toBeNull()
    expect(logs).toEqual(["throne mod on mini: enabled throne plugin takes precedence"])
    const invalid = remoteMod(
      async <T>() =>
        ({
          code: 0,
          stdout: Buffer.from(
            `throne-mod-result:${JSON.stringify({ home: "/other", path })}`,
          ).toString("base64"),
        }) as T,
      (line) => logs.push(line),
    )
    expect(await invalid("mini", root)).toBeNull()
    expect(logs.at(-1)).toBe("throne mod on mini: invalid probe response")
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test("remote local and project installs are limited to the launch directory and its ancestors", async () => {
  const home = await mkdtemp(join(tmpdir(), "mod-scope-"))
  try {
    const { install } = target(home)
    const projectPath = join(home, "repo")
    const child = join(projectPath, "child")
    const other = join(home, "repo-other")
    await mkdir(child, { recursive: true })
    await mkdir(other)
    await mkdir(join(home, "config/plugins"), { recursive: true })
    for (const scope of ["local", "project"]) {
      await writeFile(
        join(home, "config/plugins/installed_plugins.json"),
        JSON.stringify({ plugins: { "throne@mine": [{ scope, projectPath }] } }),
      )
      expect(await install("mini", root, { cwd: projectPath })).toBeNull()
      expect(await install("mini", root, { cwd: child })).toBeNull()
      expect(await install("mini", root, { cwd: other })).toBeTruthy()
      expect(await install("mini", root, { cwd: home })).toBeTruthy()
    }
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
