import { expect, test } from "bun:test"
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { localFolder } from "../src/folder.ts"
import {
  bech32,
  BotEnvironment,
  BotKeys,
  FnoxError,
  hostPlace,
  newAgeKey,
  remotePlace,
} from "../src/fnox.ts"

const fnox = Bun.which("fnox")

test("bech32 matches BIP 173's own vector", () => {
  // BIP 173: an empty payload under hrp "a" encodes as "a12uel5l".
  expect(bech32("a", new Uint8Array())).toBe("a12uel5l")
})

test("a bot's key is made once, readable by its owner only", async () => {
  const dir = join(await mkdtemp(join(tmpdir(), "throne-keys-")), "bot-keys")
  const keys = new BotKeys(dir)
  const first = await keys.ensure("jess")
  expect(first.identity).toMatch(/^AGE-SECRET-KEY-1[0-9A-Z]{58}$/)
  expect(first.recipient).toMatch(/^age1[0-9a-z]{58}$/)
  expect((await stat(first.path)).mode & 0o777).toBe(0o600)
  expect((await stat(dir)).mode & 0o777).toBe(0o700)
  expect(await keys.ensure("jess")).toEqual(first)
  expect((await keys.ensure("other")).recipient).not.toBe(first.recipient)
})

async function store() {
  const root = await mkdtemp(join(tmpdir(), "throne-fnox-"))
  const folder = join(root, "bot")
  await Bun.$`mkdir -p ${folder}`.quiet()
  const keys = new BotKeys(join(root, "keys"))
  const key = await keys.ensure("jess")
  const env = new BotEnvironment(
    hostPlace({ folder, keyFile: key.path, configDir: join(root, "fnox-config") }),
    async () => key.recipient,
  )
  return { root, folder, env, key }
}

test.skipIf(!fnox)(
  "a store throne makes keeps secrets encrypted to the bot's own key",
  async () => {
    const { folder, env, key } = await store()
    expect(await env.list()).toEqual([])
    expect(await env.exists()).toBe(false)
    // The value goes in on stdin, never in an argument; fnox trims surrounding whitespace.
    await env.set("ISB_TOKEN", "  s3cret value\n")
    await env.set("MODE", "quiet", false)
    const file = await readFile(join(folder, "fnox.toml"), "utf8")
    expect(file).toContain(key.recipient)
    expect(file).not.toContain("s3cret")
    expect(file).toContain('value = "quiet"')
    expect((await stat(join(folder, "fnox.toml"))).mode & 0o777).toBe(0o600)
    expect(await env.list()).toEqual([
      { name: "ISB_TOKEN", secret: true, provider: "throne" },
      // A plain value is shown; a secret never is.
      { name: "MODE", secret: false, provider: "plain", value: "quiet" },
    ])
    expect(await env.get("ISB_TOKEN")).toBe("s3cret value")
    // A value that was plain becomes a secret when it is set again as one.
    await env.set("MODE", "loud")
    expect((await env.list()).find((one) => one.name === "MODE")?.secret).toBe(true)
    await env.remove("MODE")
    expect((await env.list()).map((one) => one.name)).toEqual(["ISB_TOKEN"])
    await expect(env.get("MODE")).rejects.toMatchObject({ status: 404 })
    await expect(env.set("BAD NAME", "x")).rejects.toMatchObject({ status: 400 })
  },
)

test.skipIf(!fnox)(
  "the session runs under fnox exec with the bot's own key, whatever the login shell sets",
  async () => {
    const { folder, env } = await store()
    await env.set("ISB_TOKEN", "tok")
    const launch = await env.launch()
    // fnox's settings ride on the command line, after any login shell's own.
    expect(launch?.argv[0]).toBe("env")
    expect(launch?.argv.slice(-5)).toEqual(["fnox", "-c", join(folder, "fnox.toml"), "exec", "--"])
    expect(launch?.env).toEqual({})
    // A profile that sets FNOX_AGE_KEY_FILE to some other key does not win.
    const child = Bun.spawn([...(launch?.argv ?? []), "sh", "-c", 'echo "$ISB_TOKEN"'], {
      cwd: folder,
      env: { ...process.env, FNOX_AGE_KEY_FILE: "/nonexistent/key" },
      stdout: "pipe",
      stderr: "pipe",
    })
    expect((await new Response(child.stdout).text()).trim()).toBe("tok")
  },
)

test.skipIf(!fnox)(
  "a store of someone else's is driven as it is, and a secret is never kept in plain text",
  async () => {
    const { folder, env } = await store()
    const other = newAgeKey()
    await writeFile(
      join(folder, "fnox.toml"),
      `root = true\n[providers]\nage = { type = "age", recipients = ["${other.recipient}"], key_file = "/elsewhere/age.txt" }\n`,
    )
    // No default provider: fnox would keep a secret in plain text, so throne refuses.
    await expect(env.set("A", "x")).rejects.toMatchObject({ status: 409 })
    await expect(env.set("A", "x")).rejects.toBeInstanceOf(FnoxError)
  },
)

test.skipIf(!fnox)("a bot with no store starts with no environment", async () => {
  const { env } = await store()
  expect(await env.launch()).toBeUndefined()
})

test.skipIf(!fnox)(
  "on another machine the store is driven there: fnox found on its PATH, the bot's key installed once as fnox's default",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "throne-fnox-remote-"))
    const folder = join(root, "bot")
    const home = join(root, "home")
    await Bun.$`mkdir -p ${folder} ${home}`.quiet()
    const key = await new BotKeys(join(root, "keys")).ensure("jess")
    // "Another machine" here: a folder whose programs run with a home of their own.
    const local = localFolder(folder)
    const there = {
      ...local,
      machine: "box",
      exec: (
        argv: ReadonlyArray<string>,
        stdin?: string | Uint8Array,
        env?: Record<string, string>,
      ) => local.exec(argv, stdin, { ...env, HOME: home, XDG_CONFIG_HOME: join(home, ".config") }),
    }
    const env = new BotEnvironment(
      remotePlace(there, async () => key.identity),
      async () => key.recipient,
    )
    await env.set("ISB_TOKEN", "tok")
    expect(await readFile(join(home, ".config", "fnox", "age.txt"), "utf8")).toContain(key.identity)
    expect((await stat(join(home, ".config", "fnox", "age.txt"))).mode & 0o777).toBe(0o600)
    expect(await env.get("ISB_TOKEN")).toBe("tok")
    const launch = await env.launch()
    expect(launch?.argv.slice(-4)).toEqual(["-c", join(folder, "fnox.toml"), "exec", "--"])
  },
)
