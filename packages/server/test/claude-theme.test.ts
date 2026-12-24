import { afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import { mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync, chmodSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { exampleTheme, ocaiTheme, type ThemeFile } from "@throne/protocol"
import { ClaudeTheme, followArgs, throneTheme } from "../src/claude-theme.ts"
import { memoryStore } from "../src/store.ts"

const opened: Array<Db> = []
afterEach(async () => {
  await Promise.all(opened.splice(0).map((db) => db.close()))
})

const setup = async (
  appearance: Record<string, unknown> = { mode: "system" },
  settings?: unknown,
  own: ReadonlyArray<ThemeFile> = [],
) => {
  const store = await memoryStore()
  opened.push(store)
  const keep = async (next: Record<string, unknown>) => {
    await store.run(
      "INSERT INTO kv (key, value) VALUES ('appearance', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      JSON.stringify({ appearance: next }),
    )
  }
  await keep(appearance)
  const home = mkdtempSync(join(tmpdir(), "throne-claude-home-"))
  if (settings !== undefined) writeFileSync(join(home, "settings.json"), JSON.stringify(settings))
  const written: Array<{ machine: string; body: string }> = []
  const theme = new ClaudeTheme({
    store,
    home,
    writeOn: async (machine, body) => {
      written.push({ machine, body })
    },
    themes: { get: (id) => own.find((one) => one.id === id) },
  })
  const settingsNow = () =>
    JSON.parse(readFileSync(join(home, "settings.json"), "utf8")) as Record<string, unknown>
  const themeNow = () => JSON.parse(readFileSync(join(home, "themes", "throne.json"), "utf8"))
  return { theme, home, written, keep, settingsNow, themeNow }
}

test("follow: throne's theme file follows the reported scheme, and the global theme points at it", async () => {
  const { theme, settingsNow, themeNow } = await setup(
    { mode: "system" },
    { theme: "custom:herdr", env: { A: "1" } },
  )
  await theme.sync()
  expect(themeNow().base).toBe("dark-ansi")
  expect(settingsNow()).toEqual({ theme: "custom:throne", env: { A: "1" } })
  await theme.report("light")
  expect(themeNow()).toEqual(JSON.parse(throneTheme("light", ocaiTheme)))
  expect(themeNow().overrides.promptBorder).toBe(ocaiTheme.ui.accent)
  await theme.report("dark")
  expect(themeNow().base).toBe("dark-ansi")
})

test("a fixed mode wins over what a screen reports", async () => {
  const { theme, themeNow } = await setup({ mode: "light" }, {})
  await theme.report("dark")
  expect(await theme.scheme()).toBe("light")
  expect(themeNow().base).toBe("light-ansi")
})

test("launch puts the person's own theme back, or none when they had none", async () => {
  const mine = await setup({ mode: "system" }, { theme: "custom:herdr" })
  await mine.theme.sync()
  await mine.keep({ mode: "system", claude: "launch" })
  await mine.theme.sync()
  expect(mine.settingsNow()).toEqual({ theme: "custom:herdr" })

  const none = await setup({ mode: "system" }, { model: "opus" })
  await none.theme.sync()
  expect(none.settingsNow().theme).toBe("custom:throne")
  await none.keep({ mode: "system", claude: "launch" })
  await none.theme.sync()
  expect(none.settingsNow()).toEqual({ model: "opus" })
})

test("launch leaves a theme the person changed by hand alone", async () => {
  const { theme, keep, home, settingsNow } = await setup({ mode: "system" }, { theme: "dark" })
  await theme.sync()
  writeFileSync(join(home, "settings.json"), JSON.stringify({ theme: "light" }))
  await keep({ mode: "system", claude: "launch" })
  await theme.sync()
  expect(settingsNow()).toEqual({ theme: "light" })
})

test("a linked settings file stays a link, its target rewritten with its mode", async () => {
  const { theme, home } = await setup({ mode: "system" })
  const target = join(home, "dotfiles-settings.json")
  writeFileSync(target, JSON.stringify({ theme: "dark" }))
  chmodSync(target, 0o664)
  symlinkSync(target, join(home, "settings.json"))
  await theme.sync()
  expect(statSync(join(home, "settings.json")).isFile()).toBe(true)
  expect(JSON.parse(readFileSync(target, "utf8")).theme).toBe("custom:throne")
  expect(statSync(target).mode & 0o777).toBe(0o664)
})

test("an unreadable settings file is left alone", async () => {
  const { theme, home } = await setup({ mode: "system" })
  writeFileSync(join(home, "settings.json"), "{ not json")
  await theme.sync()
  expect(readFileSync(join(home, "settings.json"), "utf8")).toBe("{ not json")
})

test("follow: a session on another machine gets the file written there, rewritten as the scheme changes", async () => {
  const { theme, written } = await setup({ mode: "system" }, {})
  expect(await theme.argsFor("minime")).toEqual(followArgs)
  expect(written).toEqual([{ machine: "minime", body: throneTheme("dark", exampleTheme) }])
  await theme.report("light")
  expect(written.at(-1)).toEqual({ machine: "minime", body: throneTheme("light", ocaiTheme) })
  expect(await theme.shellEnv(followArgs)).toEqual({})
})

test("launch: no follow arguments, and a shell gets a claude function with the launch arguments", async () => {
  const { theme } = await setup({ mode: "system", claude: "launch" }, {})
  expect(await theme.argsFor(null)).toBeUndefined()
  const env = await theme.shellEnv(["--settings", '{"theme":"dark-ansi"}'])
  expect(env["BASH_FUNC_claude%%"]).toBe(
    `() { command claude '--settings' '{"theme":"dark-ansi"}' "$@"; }`,
  )
  expect(await theme.shellEnv([])).toEqual({})
})

test("follow colours Claude Code from the throne theme in use, never from the theme it replaced", async () => {
  const harbor: ThemeFile = {
    ...exampleTheme,
    id: "harbor",
    name: "Harbor",
    ui: { ...exampleTheme.ui, accent: "#3399ff", mauve: "#aa66cc" },
    claude: { overrides: { error: "#ff0000" } },
  }
  const { theme, home, themeNow } = await setup(
    { mode: "dark", dark: "harbor" },
    { theme: "custom:herdr" },
    [harbor],
  )
  const { mkdirSync } = await import("node:fs")
  mkdirSync(join(home, "themes"), { recursive: true })
  writeFileSync(
    join(home, "themes", "herdr.json"),
    JSON.stringify({ name: "herdr", base: "light", overrides: { text: "#172d3c" } }),
  )
  await theme.sync()
  const now = themeNow()
  expect(now.base).toBe("dark-ansi")
  expect(now.overrides.text).toBe(exampleTheme.ui.text)
  expect(now.overrides.permission).toBe("#3399ff")
  expect(now.overrides.promptBorder).toBe("#3399ff")
  expect(now.overrides.planMode).toBe("#aa66cc")
  expect(now.overrides.error).toBe("#ff0000")
  expect(now.overrides.userMessageBackground).toBeUndefined()
})

test("a theme that leaves Claude Code to the ANSI colours gets throne's prompt border alone", async () => {
  const plain: ThemeFile = {
    ...exampleTheme,
    id: "plain",
    name: "Plain",
    claude: { colors: "ansi" },
  }
  const { theme, themeNow } = await setup({ mode: "dark", dark: "plain" }, {}, [plain])
  await theme.sync()
  expect(themeNow().overrides).toEqual({ promptBorder: "#a23516", promptBorderShimmer: "#dc481f" })
})

test("a theme that is gone falls back to throne's prompt border", async () => {
  const { theme, themeNow } = await setup({ mode: "dark", dark: "gone" }, {})
  await theme.sync()
  expect(themeNow().overrides.promptBorder).toBe("#a23516")
})
