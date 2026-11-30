// Claude Code's theme, following lasso's. Claude Code has no theme that reads
// the terminal's ground, so lasso picks one: an ANSI theme, which paints with
// the terminal's own colours (the lasso theme's), on the scheme lasso shows.
//
// Two ways, chosen in Settings › Appearance (`appearance.claude`):
// - follow (the default): lasso keeps one theme file, ~/.claude/themes/lasso.json,
//   on light-ansi or dark-ansi as the scheme on screen changes, and sets the
//   person's global theme to it. Claude Code repaints a running session when
//   that file changes, so every session follows, however it was started. One
//   scheme for every screen: the last one a screen reported.
// - launch: each session gets its theme as it starts (--settings), agents as
//   lasso starts them and `claude` typed in a terminal lasso started (a bash
//   function handed in its environment). The global setting is left as it was.
import type { Database } from "bun:sqlite"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import { promptBorders } from "./harness.ts"

export type Scheme = "light" | "dark"
export type ClaudeThemeChoice = "follow" | "launch"

export const lassoThemeName = "lasso"
/** Claude Code's name for lasso's theme file in ~/.claude/themes. */
export const lassoThemeSetting = `custom:${lassoThemeName}`

/**
 * Claude Code's colours that are a fill behind text. A theme made for one
 * scheme has fills for that ground, and a terminal lifts text's contrast but
 * never a fill's: a light theme's prompt band stays a pale block on a dark
 * ground. Lasso's theme leaves these to the ANSI base, which paints them from
 * the lasso theme's own palette.
 */
export const fillColours: ReadonlySet<string> = new Set([
  "background",
  "userMessageBackground",
  "userMessageBackgroundHover",
  "bashMessageBackgroundColor",
  "memoryBackgroundColor",
  "composerSidebarBackground",
  "selectionBg",
  "inverseText",
  "diffAdded",
  "diffAddedDimmed",
  "diffAddedWord",
  "diffRemoved",
  "diffRemovedDimmed",
  "diffRemovedWord",
])

/**
 * Lasso's theme on one scheme: the ANSI base, the prompt's border as
 * harness.ts draws it, and the person's own theme's colours (`own`, its
 * overrides) over both, all but its fills.
 */
export const lassoTheme = (scheme: Scheme, own: Readonly<Record<string, unknown>> = {}): string =>
  JSON.stringify({
    name: "Lasso",
    base: `${scheme}-ansi`,
    overrides: {
      ...promptBorders[scheme],
      ...Object.fromEntries(
        Object.entries(own).filter(
          ([key, value]) => !fillColours.has(key) && typeof value === "string",
        ),
      ),
    },
  })

/** The --settings a session started in follow mode gets: lasso's theme, whatever the global one. */
export const followArgs: ReadonlyArray<string> = [
  "--settings",
  JSON.stringify({ theme: lassoThemeSetting }),
]

const schemeKey = "claude_scheme"
/** The global theme before lasso set its own, restored when the person picks launch. */
const beforeKey = "claude_theme_before"
const absent = "\u0000absent"

export interface ClaudeThemeDeps {
  readonly store: Database
  /** ~/.claude on this machine: settings.json and themes/ live there. */
  readonly home: string
  /** Writes lasso's theme file on another machine; rejects when it cannot. */
  readonly writeOn: (machine: string, body: string) => Promise<void>
  readonly log?: (line: string) => void
}

const shellQuote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`

export class ClaudeTheme {
  /** Machines lasso wrote its theme on, rewritten when the scheme changes. */
  private readonly machines = new Set<string>()

  constructor(private readonly deps: ClaudeThemeDeps) {}

  private kv(key: string): string | undefined {
    return (
      this.deps.store
        .query<{ value: string }, [string]>("SELECT value FROM kv WHERE key = ?")
        .get(key)?.value ?? undefined
    )
  }

  private setKv(key: string, value: string | undefined): void {
    if (value === undefined) {
      this.deps.store.query("DELETE FROM kv WHERE key = ?").run(key)
      return
    }
    this.deps.store
      .query(
        "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value)
  }

  private appearance(): { mode?: unknown; claude?: unknown } {
    try {
      const row = this.kv("appearance")
      const parsed = row ? (JSON.parse(row) as { appearance?: unknown }) : {}
      const appearance = parsed.appearance
      return typeof appearance === "object" && appearance !== null ? appearance : {}
    } catch {
      return {}
    }
  }

  choice(): ClaudeThemeChoice {
    return this.appearance().claude === "launch" ? "launch" : "follow"
  }

  /** The scheme on screen: the mode when it is fixed, else the one a screen reported last. */
  scheme(): Scheme {
    const mode = this.appearance().mode
    if (mode === "light" || mode === "dark") return mode
    return this.kv(schemeKey) === "light" ? "light" : "dark"
  }

  /** A screen shows this scheme now. */
  async report(scheme: Scheme): Promise<void> {
    if (this.kv(schemeKey) === scheme) return
    this.setKv(schemeKey, scheme)
    await this.sync()
  }

  /** Brings this machine (and every machine written on) in line with the choice and scheme. */
  async sync(): Promise<void> {
    try {
      if (this.choice() === "follow") {
        this.writeLocal()
        this.setGlobal(true)
        const body = this.body()
        await Promise.all(
          [...this.machines].map((machine) =>
            this.deps.writeOn(machine, body).catch(() => this.machines.delete(machine)),
          ),
        )
      } else {
        this.setGlobal(false)
      }
    } catch (error) {
      this.deps.log?.(
        `claude theme: ${error instanceof Error ? error.message : "could not be written"}`,
      )
    }
  }

  /**
   * In follow mode, the arguments that put a session on lasso's theme, with
   * the file written on its machine; undefined in launch mode, or when the
   * file could not be written there (the caller falls back to launch's).
   */
  async argsFor(machine: string | null): Promise<ReadonlyArray<string> | undefined> {
    if (this.choice() !== "follow") return undefined
    try {
      if (machine === null) this.writeLocal()
      else {
        await this.deps.writeOn(machine, this.body())
        this.machines.add(machine)
      }
      return followArgs
    } catch {
      return undefined
    }
  }

  /**
   * In launch mode, the environment of a shell lasso starts: a `claude`
   * function that starts every session typed there on these arguments
   * (bash reads exported functions from its environment, ahead of PATH and
   * of the login profile's PATH). Empty in follow mode, which needs none.
   */
  shellEnv(args: ReadonlyArray<string>): Record<string, string> {
    if (this.choice() !== "launch" || args.length === 0) return {}
    return {
      "BASH_FUNC_claude%%": `() { command claude ${args.map(shellQuote).join(" ")} "$@"; }`,
    }
  }

  /**
   * The person's own theme's overrides: the global theme lasso replaced (or
   * the one set now, in launch mode), when it is one of their files in
   * ~/.claude/themes. A plugin's theme or a built-in one has none to keep.
   */
  private own(): Record<string, unknown> {
    let name: string | undefined
    try {
      const settings = JSON.parse(
        readFileSync(realpathSync(join(this.deps.home, "settings.json")), "utf8"),
      ) as { theme?: unknown }
      name = typeof settings.theme === "string" ? settings.theme : undefined
    } catch {
      name = undefined
    }
    if (name === lassoThemeSetting) name = this.kv(beforeKey)
    const file = name?.match(/^custom:([A-Za-z0-9_.-]+)$/)?.[1]
    if (!file || file === lassoThemeName) return {}
    try {
      const theme = JSON.parse(readFileSync(join(this.deps.home, "themes", `${file}.json`), "utf8"))
      const overrides = (theme as { overrides?: unknown }).overrides
      return typeof overrides === "object" && overrides !== null && !Array.isArray(overrides)
        ? (overrides as Record<string, unknown>)
        : {}
    } catch {
      return {}
    }
  }

  /** Lasso's theme file as it stands: the scheme's, with the person's own colours. */
  body(): string {
    return lassoTheme(this.scheme(), this.own())
  }

  private writeLocal(): void {
    const dir = join(this.deps.home, "themes")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${lassoThemeName}.json`)
    const body = this.body()
    if (existsSync(file) && readFileSync(file, "utf8") === body) return
    // Whole or not at all: a running session rereads it as it changes.
    writeFileSync(`${file}.${process.pid}`, body)
    renameSync(`${file}.${process.pid}`, file)
  }

  /** Points the person's global theme at lasso's (on), or back to what it was (off). */
  private setGlobal(on: boolean): void {
    const path = join(this.deps.home, "settings.json")
    if (!existsSync(path)) {
      if (!on) return
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, `${JSON.stringify({ theme: lassoThemeSetting }, null, 2)}\n`)
      this.setKv(beforeKey, absent)
      return
    }
    // A settings file that is a link (dotfiles) stays one: its target is rewritten.
    const real = realpathSync(path)
    const settings = JSON.parse(readFileSync(real, "utf8")) as Record<string, unknown>
    if (typeof settings !== "object" || settings === null || Array.isArray(settings)) return
    const current = settings.theme
    if (on) {
      if (current === lassoThemeSetting) return
      this.setKv(beforeKey, typeof current === "string" ? current : absent)
      settings.theme = lassoThemeSetting
    } else {
      if (current !== lassoThemeSetting) return
      const before = this.kv(beforeKey)
      if (before === undefined || before === absent) delete settings.theme
      else settings.theme = before
      this.setKv(beforeKey, undefined)
    }
    writeFileSync(`${real}.lasso`, `${JSON.stringify(settings, null, 2)}\n`)
    chmodSync(`${real}.lasso`, statSync(real).mode & 0o7777)
    renameSync(`${real}.lasso`, real)
  }
}
