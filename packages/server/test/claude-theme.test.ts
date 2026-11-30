import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync, chmodSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ClaudeTheme, followArgs, lassoTheme } from "../src/claude-theme.ts"

const setup = (appearance: Record<string, unknown> = { mode: "system" }, settings?: unknown) => {
  const store = new Database(":memory:")
  store.run("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
  const keep = (next: Record<string, unknown>) =>
    store.run(
      "INSERT INTO kv VALUES ('appearance', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [JSON.stringify({ appearance: next })],
    )
  keep(appearance)
  const home = mkdtempSync(join(tmpdir(), "lasso-claude-home-"))
  if (settings !== undefined) writeFileSync(join(home, "settings.json"), JSON.stringify(settings))
  const written: Array<{ machine: string; body: string }> = []
  const theme = new ClaudeTheme({
    store,
    home,
    writeOn: async (machine, body) => {
      written.push({ machine, body })
    },
  })
  const settingsNow = () =>
    JSON.parse(readFileSync(join(home, "settings.json"), "utf8")) as Record<string, unknown>
  const themeNow = () => JSON.parse(readFileSync(join(home, "themes", "lasso.json"), "utf8"))
  return { theme, home, written, keep, settingsNow, themeNow }
}

test("follow: lasso's theme file follows the reported scheme, and the global theme points at it", async () => {
  const { theme, settingsNow, themeNow } = setup(
    { mode: "system" },
    { theme: "custom:herdr", env: { A: "1" } },
  )
  await theme.sync()
  expect(themeNow().base).toBe("dark-ansi")
  expect(settingsNow()).toEqual({ theme: "custom:lasso", env: { A: "1" } })
  await theme.report("light")
  expect(themeNow()).toEqual(JSON.parse(lassoTheme("light")))
  expect(themeNow().overrides.promptBorder).toBe("ansi:red")
  await theme.report("dark")
  expect(themeNow().base).toBe("dark-ansi")
})

test("a fixed mode wins over what a screen reports", async () => {
  const { theme, themeNow } = setup({ mode: "light" }, {})
  await theme.report("dark")
  expect(theme.scheme()).toBe("light")
  expect(themeNow().base).toBe("light-ansi")
})

test("launch puts the person's own theme back, or none when they had none", async () => {
  const mine = setup({ mode: "system" }, { theme: "custom:herdr" })
  await mine.theme.sync()
  mine.keep({ mode: "system", claude: "launch" })
  await mine.theme.sync()
  expect(mine.settingsNow()).toEqual({ theme: "custom:herdr" })

  const none = setup({ mode: "system" }, { model: "opus" })
  await none.theme.sync()
  expect(none.settingsNow().theme).toBe("custom:lasso")
  none.keep({ mode: "system", claude: "launch" })
  await none.theme.sync()
  expect(none.settingsNow()).toEqual({ model: "opus" })
})

test("launch leaves a theme the person changed by hand alone", async () => {
  const { theme, keep, home, settingsNow } = setup({ mode: "system" }, { theme: "dark" })
  await theme.sync()
  writeFileSync(join(home, "settings.json"), JSON.stringify({ theme: "light" }))
  keep({ mode: "system", claude: "launch" })
  await theme.sync()
  expect(settingsNow()).toEqual({ theme: "light" })
})

test("a linked settings file stays a link, its target rewritten with its mode", async () => {
  const { theme, home } = setup({ mode: "system" })
  const target = join(home, "dotfiles-settings.json")
  writeFileSync(target, JSON.stringify({ theme: "dark" }))
  chmodSync(target, 0o664)
  symlinkSync(target, join(home, "settings.json"))
  await theme.sync()
  expect(statSync(join(home, "settings.json")).isFile()).toBe(true)
  expect(JSON.parse(readFileSync(target, "utf8")).theme).toBe("custom:lasso")
  expect(statSync(target).mode & 0o777).toBe(0o664)
})

test("an unreadable settings file is left alone", async () => {
  const { theme, home } = setup({ mode: "system" })
  writeFileSync(join(home, "settings.json"), "{ not json")
  await theme.sync()
  expect(readFileSync(join(home, "settings.json"), "utf8")).toBe("{ not json")
})

test("follow: a session on another machine gets the file written there, rewritten as the scheme changes", async () => {
  const { theme, written } = setup({ mode: "system" }, {})
  expect(await theme.argsFor("minime")).toEqual(followArgs)
  expect(written).toEqual([{ machine: "minime", body: lassoTheme("dark") }])
  await theme.report("light")
  expect(written.at(-1)).toEqual({ machine: "minime", body: lassoTheme("light") })
  expect(theme.shellEnv(followArgs)).toEqual({})
})

test("launch: no follow arguments, and a shell gets a claude function with the launch arguments", async () => {
  const { theme } = setup({ mode: "system", claude: "launch" }, {})
  expect(await theme.argsFor(null)).toBeUndefined()
  const env = theme.shellEnv(["--settings", '{"theme":"dark-ansi"}'])
  expect(env["BASH_FUNC_claude%%"]).toBe(
    `() { command claude '--settings' '{"theme":"dark-ansi"}' "$@"; }`,
  )
  expect(theme.shellEnv([])).toEqual({})
})

test("follow keeps the person's own theme's colours, all but its fills, and keeps them after replacing it", async () => {
  const { theme, home, themeNow } = setup({ mode: "system" }, { theme: "custom:herdr" })
  const { mkdirSync } = await import("node:fs")
  mkdirSync(join(home, "themes"), { recursive: true })
  writeFileSync(
    join(home, "themes", "herdr.json"),
    JSON.stringify({
      name: "herdr",
      base: "light",
      overrides: {
        promptBorder: "#a23516",
        thinking: "#50193c",
        userMessageBackground: "#e2c08c",
        diffAdded: "#d0bf9d",
      },
    }),
  )
  await theme.sync()
  expect(themeNow()).toEqual({
    name: "Lasso",
    base: "dark-ansi",
    overrides: { promptBorder: "#a23516", promptBorderShimmer: "#dc481f", thinking: "#50193c" },
  })
  // The global theme is lasso's now; its colours still come from the one it replaced.
  await theme.report("light")
  expect(themeNow().base).toBe("light-ansi")
  expect(themeNow().overrides.thinking).toBe("#50193c")
  expect(themeNow().overrides.userMessageBackground).toBeUndefined()
})
