// Claude Code's theme, following lasso's. Claude Code has no theme that reads
// the terminal's ground, so lasso picks one: an ANSI theme, which paints with
// the terminal's own colours (the lasso theme's), on the scheme lasso shows.
//
// Two ways, chosen in Settings › Appearance (`appearance.claude`):
// Claude Code's own colours (its prompt, permission and plan-mode marks,
// success, error) come from the lasso theme in use on that scheme: its roles,
// mapped by @lasso/protocol's claudeColoursOf, then the theme's own overrides.
//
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
import { builtInThemeFiles, claudeColoursOf, type ThemeFile } from "@lasso/protocol"
import { promptBorders } from "./harness.ts"
import type { OmpTheme } from "./omp-theme.ts"

export type Scheme = "light" | "dark"
export type ClaudeThemeChoice = "follow" | "launch"

export const lassoThemeName = "lasso"
/** Claude Code's name for lasso's theme file in ~/.claude/themes. */
export const lassoThemeSetting = `custom:${lassoThemeName}`

/**
 * Lasso's theme on one scheme: the ANSI base, then Claude Code's colours from
 * the lasso theme in use on that scheme (protocol's claudeColoursOf: its roles,
 * then its own overrides). A theme that leaves Claude Code to the ANSI colours,
 * or none at all, gets lasso's prompt border alone.
 */
export const lassoTheme = (scheme: Scheme, theme?: ThemeFile): string => {
  const colours = theme ? claudeColoursOf(theme) : {}
  return JSON.stringify({
    name: "Lasso",
    base: `${scheme}-ansi`,
    overrides: Object.keys(colours).length > 0 ? colours : { ...promptBorders[scheme] },
  })
}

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
  /** The person's own themes by id (themes.ts); the built-ins need none. */
  readonly themes?: { readonly get: (id: string) => ThemeFile | undefined }
  /** omp's theme, which follows the same scheme and lasso theme (omp-theme.ts). */
  readonly omp?: OmpTheme | undefined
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

  private appearance(): { mode?: unknown; claude?: unknown; light?: unknown; dark?: unknown } {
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
      const scheme = this.scheme()
      await this.deps.omp?.sync(scheme, this.themeOn(scheme))
    } catch (error) {
      this.deps.log?.(
        `omp theme: ${error instanceof Error ? error.message : "could not be written"}`,
      )
    }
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

  /** The lasso theme in use on a scheme, as Settings › Appearance picked it. */
  private themeOn(scheme: Scheme): ThemeFile | undefined {
    const picked = this.appearance()[scheme]
    const id =
      typeof picked === "string" ? picked : scheme === "light" ? "ocai" : "execution-associates"
    const builtIn = builtInThemeFiles.find((one) => one.id === id)
    if (builtIn) return builtIn
    try {
      return this.deps.themes?.get(id)
    } catch {
      return undefined
    }
  }

  /** Lasso's theme file as it stands: the scheme's, coloured by the lasso theme on it. */
  body(): string {
    const scheme = this.scheme()
    return lassoTheme(scheme, this.themeOn(scheme))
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
