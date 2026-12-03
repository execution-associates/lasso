import { afterEach, expect, test } from "bun:test"
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { exampleTheme } from "@lasso/protocol"
import { serveAction } from "../src/actions.ts"
import { settingsActions } from "../src/api-settings.ts"
import { Access } from "../src/cloudflare.ts"
import { Projects } from "../src/projects.ts"
import { openStore } from "../src/store.ts"
import { ThemeStore, themesDir } from "../src/themes.ts"
import { Usage } from "../src/usage.ts"

const dirs: Array<string> = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "lasso-themes-"))
  dirs.push(dir)
  return dir
}

const harbor = { ...exampleTheme, id: "harbor-night", name: "Harbor Night" }

/** The theme as the UI holds it: its faces filled in, a built-in's wallpapers listed. */
const asUi = (theme: Record<string, unknown>) => ({
  ...theme,
  fonts: {
    sans: '"Space Grotesk", "Geist", system-ui, sans-serif',
    mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
    label: '"Space Mono", "JetBrains Mono", ui-monospace, monospace',
    display: '"Space Grotesk", system-ui, sans-serif',
  },
  // The UI holds a theme's grain as the file says, lasso's subtle where it says none.
  texture: theme.texture ?? "subtle",
  backdrop: "none",
  dim: 0.7,
  wallpapers: [],
  builtIn: false,
})

test("the folder is $XDG_CONFIG_HOME/lasso/themes, LASSO_THEMES_DIR overriding", () => {
  expect(themesDir({ XDG_CONFIG_HOME: "/c" })).toBe("/c/lasso/themes")
  expect(themesDir({ LASSO_THEMES_DIR: "/t", XDG_CONFIG_HOME: "/c" })).toBe("/t")
})

test("lists each theme file, and names what is wrong with every file that is not one", () => {
  const dir = temp()
  writeFileSync(join(dir, "harbor-night.json"), JSON.stringify(harbor))
  writeFileSync(join(dir, "broken.json"), "{ not json")
  writeFileSync(
    join(dir, "half.json"),
    JSON.stringify({ id: "half", name: "Half", scheme: "dark" }),
  )
  writeFileSync(join(dir, "mine.json"), JSON.stringify({ ...exampleTheme, name: "Mine" }))
  writeFileSync(join(dir, "zz-again.json"), JSON.stringify({ ...harbor, name: "Again" }))
  writeFileSync(join(dir, "notes.txt"), "not a theme file")
  const listing = new ThemeStore(dir).list()
  expect(listing.themes.map((t) => [t.id, t.file])).toEqual([["harbor-night", "harbor-night.json"]])
  const why = Object.fromEntries(listing.problems.map((p) => [p.file, p.problems.join(" ")]))
  expect(why["broken.json"]).toContain("not JSON")
  expect(why["half.json"]).toContain("missing")
  expect(why["mine.json"]).toContain("built-in")
  expect(why["zz-again.json"]).toContain("Another file")
  expect(why["notes.txt"]).toBeUndefined()
})

test("a file dropped in shows up on the next listing, no restart", () => {
  const dir = temp()
  const store = new ThemeStore(dir)
  expect(store.list().themes).toEqual([])
  writeFileSync(join(dir, "harbor-night.json"), JSON.stringify(harbor))
  expect(store.list().themes.map((t) => t.id)).toEqual(["harbor-night"])
})

test("saves a theme as <id>.json (0644, folder 0755), refuses a non-theme, deletes by id", () => {
  const dir = join(temp(), "made", "themes")
  const store = new ThemeStore(dir)
  expect(store.save(harbor).ok).toBe(true)
  expect(statSync(dir).mode & 0o777).toBe(0o755)
  expect(statSync(join(dir, "harbor-night.json")).mode & 0o777).toBe(0o644)
  expect(JSON.parse(readFileSync(join(dir, "harbor-night.json"), "utf8")).name).toBe("Harbor Night")
  const refused = store.save({ id: "x1", name: "X" })
  expect(refused.ok).toBe(false)
  expect(store.save({ ...exampleTheme }).ok).toBe(false)
  expect(store.remove("harbor-night")).toBe(true)
  expect(existsSync(join(dir, "harbor-night.json"))).toBe(false)
  expect(store.remove("harbor-night")).toBe(false)
})

test("a file's name comes from the theme's id, never from the request", () => {
  const dir = temp()
  const store = new ThemeStore(dir)
  expect(store.save({ ...harbor, id: "../escape" }).ok).toBe(false)
  expect(store.remove("../../etc/passwd")).toBe(false)
  expect(readdirSync(dir)).toEqual([])
})

test("the page's save writes only what it changed: an agent's newer edit survives a stale copy", () => {
  const dir = temp()
  const store = new ThemeStore(dir)
  writeFileSync(join(dir, "harbor-night.json"), JSON.stringify(harbor))
  const served = store.list().themes[0]!
  // An agent rewrites the file after the page read it.
  writeFileSync(
    join(dir, "harbor-night.json"),
    JSON.stringify({ ...harbor, name: "Harbor, by an agent" }),
  )
  expect(store.saveFromPage([asUi(served)])).toEqual([])
  expect(store.get("harbor-night")?.name).toBe("Harbor, by an agent")
  // An edit made in the page is written.
  expect(store.saveFromPage([asUi({ ...served, name: "Harbor, renamed" })])).toEqual([])
  expect(store.get("harbor-night")?.name).toBe("Harbor, renamed")
})

test("a copy of a built-in keeps its backdrops by name", () => {
  const store = new ThemeStore(temp())
  const copy = asUi({ ...exampleTheme, id: "ea-copy", name: "EA copy" })
  store.saveFromPage([
    {
      ...copy,
      wallpapers: [
        { id: "01", label: "x", image: "/wallpapers/execution-associates/01.webp", thumb: "" },
      ],
    },
  ])
  expect(store.get("ea-copy")?.wallpapersFrom).toBe("execution-associates")
})

test("the appearance: themes move from lasso.db to files once, then are served from the folder", async () => {
  const state = temp()
  const db = openStore(join(state, "lasso.db"))
  const appearance = { mode: "dark", light: "ocai", dark: "harbor-night", prefs: {} }
  db.query("INSERT INTO kv (key, value) VALUES ('appearance', ?)").run(
    JSON.stringify({ appearance, themes: [asUi(harbor)] }),
  )
  const dir = join(state, "themes")
  const actions = settingsActions({
    store: db,
    usage: new Usage({ credentials: async () => undefined }),
    projectList: new Projects(db, async () => []),
    access: new Access(
      db,
      { token: undefined, account: undefined, hostname: "", envAdmins: [] },
      () => [],
    ),
    themes: new ThemeStore(dir),
  })
  const http = async (method: string, path: string, body?: unknown) => {
    const url = new URL(`http://lasso.test/api/${path}`)
    const answer = await serveAction(
      new Request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      url,
      url.pathname.slice(5).split("/").filter(Boolean).map(decodeURIComponent),
      actions,
    )
    return { status: answer?.status ?? 404, body: JSON.parse((await answer?.text()) || "{}") }
  }
  const read = await http("GET", "appearance")
  expect(read.body.appearance).toEqual(appearance)
  expect(read.body.themes.map((t: { id: string }) => t.id)).toEqual(["harbor-night"])
  expect(existsSync(join(dir, "harbor-night.json"))).toBe(true)
  const row = db
    .query<{ value: string }, []>("SELECT value FROM kv WHERE key = 'appearance'")
    .get()!
  expect(JSON.parse(row.value).themes).toBeUndefined()
  // The tools: list, get, save, delete.
  expect((await http("GET", "themes")).body.themes).toHaveLength(1)
  expect((await http("GET", "themes/harbor-night")).body.theme.name).toBe("Harbor Night")
  // The theme editor's agent reads its brief: the file it edits, and to talk in its chat.
  const brief = (await http("GET", "themes/harbor-night/brief")).body.brief as string
  expect(brief).toContain(join(dir, "harbor-night.json"))
  expect(brief).toContain("Do not use ask_user")
  expect((await http("GET", "themes/nope/brief")).status).not.toBe(200)
  const other = { ...harbor, id: "dawn", name: "Dawn" }
  expect((await http("PUT", "themes/dawn", { theme: other })).status).toBe(200)
  expect((await http("PUT", "themes/dawn", { theme: { ...other, ui: {} } })).status).not.toBe(200)
  expect((await http("DELETE", "themes/dawn")).status).toBe(200)
  expect(existsSync(join(dir, "dawn.json"))).toBe(false)
  db.close()
})

test("a file written into the folder reaches every watcher as the whole listing, once it settles", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lasso-themes-watch-"))
  const store = new ThemeStore(dir)
  const seen: Array<ReadonlyArray<string>> = []
  const stop = store.watch((listing) => seen.push(listing.themes.map((one) => one.id)))
  try {
    writeFileSync(join(dir, "harbor.json"), JSON.stringify({ ...exampleTheme, id: "harbor" }))
    for (let i = 0; i < 40 && seen.length === 0; i++) await Bun.sleep(25)
    expect(seen.at(-1)).toEqual(["harbor"])
  } finally {
    stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
