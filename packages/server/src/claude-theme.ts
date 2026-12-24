// Claude Code's theme, following throne's. Claude Code has no theme that reads
// the terminal's ground, so throne picks one: an ANSI theme, which paints with
// the terminal's own colours (the throne theme's), on the scheme throne shows.
//
// Two ways, chosen in Settings › Appearance (`appearance.claude`):
// Claude Code's own colours (its prompt, permission and plan-mode marks,
// success, error) come from the throne theme in use on that scheme: its roles,
// mapped by @throne/protocol's claudeColoursOf, then the theme's own overrides.
//
// - follow (the default): throne keeps one theme file, ~/.claude/themes/throne.json,
//   on light-ansi or dark-ansi as the scheme on screen changes, and sets the
//   person's global theme to it. Claude Code repaints a running session when
//   that file changes, so every session follows, however it was started. One
//   scheme for every screen: the last one a screen reported.
// - launch: each session gets its theme as it starts (--settings), agents as
//   throne starts them and `claude` typed in a terminal throne started (a bash
//   function handed in its environment). The global setting is left as it was.
import type { Db } from "@throne/chat-server/pg"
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
import { builtInThemeFiles, claudeColoursOf, formerName, type ThemeFile } from "@throne/protocol"
import { promptBorders } from "./harness.ts"
import type { OmpTheme } from "./omp-theme.ts"

export type Scheme = "light" | "dark"
export type ClaudeThemeChoice = "follow" | "launch"

export const throneThemeName = "throne"
/** Claude Code's name for throne's theme file in ~/.claude/themes. */
export const throneThemeSetting = `custom:${throneThemeName}`

/**
 * Throne's theme on one scheme: the ANSI base, then Claude Code's colours from
 * the throne theme in use on that scheme (protocol's claudeColoursOf: its roles,
 * then its own overrides). A theme that leaves Claude Code to the ANSI colours,
 * or none at all, gets throne's prompt border alone.
 */
export const throneTheme = (scheme: Scheme, theme?: ThemeFile): string => {
  const colours = theme ? claudeColoursOf(theme) : {}
  return JSON.stringify({
    name: "Throne",
    base: `${scheme}-ansi`,
    overrides: Object.keys(colours).length > 0 ? colours : { ...promptBorders[scheme] },
  })
}

/** The --settings a session started in follow mode gets: throne's theme, whatever the global one. */
export const followArgs: ReadonlyArray<string> = [
  "--settings",
  JSON.stringify({ theme: throneThemeSetting }),
]

const schemeKey = "claude_scheme"
/** The global theme before throne set its own, restored when the person picks launch. */
const beforeKey = "claude_theme_before"
/** No theme was set: a value no Claude Code theme takes (Postgres text holds no NUL). */
const absent = "lasso:absent"

export interface ClaudeThemeDeps {
  readonly store: Db
  /** ~/.claude on this machine: settings.json and themes/ live there. */
  readonly home: string
  /** Writes throne's theme file on another machine; rejects when it cannot. */
  readonly writeOn: (machine: string, body: string) => Promise<void>
  /** The person's own themes by id (themes.ts); the built-ins need none. */
  readonly themes?: { readonly get: (id: string) => ThemeFile | undefined }
  /** omp uses both palettes, independently of the last reporting screen. */
  readonly omp?: OmpTheme | undefined
  /** Repaints live omp agents pinned to the previous palette (all on a fixed switch, else one screen's). */
  readonly syncOmpLive?: ((scheme: Scheme, screen?: string) => Promise<void>) | undefined
  readonly log?: (line: string) => void
}

const shellQuote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`

export class ClaudeTheme {
  /** Machines throne wrote its theme on, rewritten when the scheme changes. */
  private readonly machines = new Set<string>()

  constructor(private readonly deps: ClaudeThemeDeps) {}

  private pending: Promise<unknown> = Promise.resolve()

  /** Runs theme work one at a time, so a quick second switch cannot be overwritten by a slower first one. */
  private ordered<T>(task: () => Promise<T>): Promise<T> {
    const next = this.pending.then(task, task)
    this.pending = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private async kv(key: string): Promise<string | undefined> {
    return (await this.deps.store.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", key))
      ?.value
  }

  private async setKv(key: string, value: string | undefined): Promise<void> {
    if (value === undefined) {
      await this.deps.store.run("DELETE FROM kv WHERE key = ?", key)
      return
    }
    await this.deps.store.run(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      value,
    )
  }

  private async appearance(): Promise<{
    mode?: unknown
    claude?: unknown
    light?: unknown
    dark?: unknown
  }> {
    try {
      const row = await this.kv("appearance")
      const parsed = row ? (JSON.parse(row) as { appearance?: unknown }) : {}
      const appearance = parsed.appearance
      return typeof appearance === "object" && appearance !== null ? appearance : {}
    } catch {
      return {}
    }
  }

  async choice(): Promise<ClaudeThemeChoice> {
    return (await this.appearance()).claude === "launch" ? "launch" : "follow"
  }

  /** The scheme on screen: the mode when it is fixed, else the one a screen reported last. */
  async scheme(): Promise<Scheme> {
    const mode = (await this.appearance()).mode
    if (mode === "light" || mode === "dark") return mode
    return (await this.kv(schemeKey)) === "light" ? "light" : "dark"
  }

  /** A screen shows this scheme now. */
  async report(scheme: Scheme): Promise<void> {
    if ((await this.kv(schemeKey)) === scheme) return
    await this.setKv(schemeKey, scheme)
    await this.syncClaude()
  }

  /** A screen with this id reports its scheme in system mode: only its own live omp agents repaint. */
  async reportScreen(screen: string, scheme: Scheme): Promise<void> {
    return this.ordered(async () => {
      const mode = (await this.appearance()).mode
      if (mode === "light" || mode === "dark") return
      try {
        await this.deps.syncOmpLive?.(scheme, screen)
      } catch (error) {
        this.deps.log?.(
          `omp live theme: ${error instanceof Error ? error.message : "could not be written"}`,
        )
      }
    })
  }

  /** Brings this machine (and every machine written on) in line with the choice and scheme. */
  async sync(): Promise<void> {
    return this.ordered(() => this.syncNow())
  }

  private async syncNow(): Promise<void> {
    try {
      await this.deps.omp?.sync(await this.themeOn("dark"), await this.themeOn("light"))
    } catch (error) {
      this.deps.log?.(
        `omp theme: ${error instanceof Error ? error.message : "could not be written"}`,
      )
    }
    const mode = (await this.appearance()).mode
    if (mode === "light" || mode === "dark") {
      try {
        await this.deps.syncOmpLive?.(mode)
      } catch (error) {
        this.deps.log?.(
          `omp live theme: ${error instanceof Error ? error.message : "could not be written"}`,
        )
      }
    }
    await this.syncClaude()
  }

  private async syncClaude(): Promise<void> {
    try {
      if ((await this.choice()) === "follow") {
        await this.writeLocal()
        await this.setGlobal(true)
        const body = await this.body()
        await Promise.all(
          [...this.machines].map((machine) =>
            this.deps.writeOn(machine, body).catch(() => this.machines.delete(machine)),
          ),
        )
      } else {
        await this.setGlobal(false)
      }
    } catch (error) {
      this.deps.log?.(
        `claude theme: ${error instanceof Error ? error.message : "could not be written"}`,
      )
    }
  }

  /**
   * In follow mode, the arguments that put a session on throne's theme, with
   * the file written on its machine; undefined in launch mode, or when the
   * file could not be written there (the caller falls back to launch's).
   */
  async argsFor(machine: string | null): Promise<ReadonlyArray<string> | undefined> {
    if ((await this.choice()) !== "follow") return undefined
    try {
      if (machine === null) await this.writeLocal()
      else {
        await this.deps.writeOn(machine, await this.body())
        this.machines.add(machine)
      }
      return followArgs
    } catch {
      return undefined
    }
  }

  /**
   * In launch mode, the environment of a shell throne starts: a `claude`
   * function that starts every session typed there on these arguments
   * (bash reads exported functions from its environment, ahead of PATH and
   * of the login profile's PATH). Empty in follow mode, which needs none.
   */
  async shellEnv(args: ReadonlyArray<string>): Promise<Record<string, string>> {
    if ((await this.choice()) !== "launch" || args.length === 0) return {}
    return {
      "BASH_FUNC_claude%%": `() { command claude ${args.map(shellQuote).join(" ")} "$@"; }`,
    }
  }

  /** The throne theme in use on a scheme, as Settings › Appearance picked it. */
  private async themeOn(scheme: Scheme): Promise<ThemeFile | undefined> {
    const picked = (await this.appearance())[scheme]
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

  /** Throne's theme file as it stands: the scheme's, coloured by the throne theme on it. */
  async body(): Promise<string> {
    const scheme = await this.scheme()
    return throneTheme(scheme, await this.themeOn(scheme))
  }

  private async writeLocal(): Promise<void> {
    const dir = join(this.deps.home, "themes")
    mkdirSync(dir, { recursive: true })
    const body = await this.body()
    this.writeTheme(join(dir, `${throneThemeName}.json`), body)
    // Sessions started before throne had its name follow the file by the former one.
    const former = join(dir, `${formerName(throneThemeName)}.json`)
    if (existsSync(former)) this.writeTheme(former, body)
  }

  private writeTheme(file: string, body: string): void {
    if (existsSync(file) && readFileSync(file, "utf8") === body) return
    // Whole or not at all: a running session rereads it as it changes.
    writeFileSync(`${file}.${process.pid}`, body)
    renameSync(`${file}.${process.pid}`, file)
  }

  /** Points the person's global theme at throne's (on), or back to what it was (off). */
  private async setGlobal(on: boolean): Promise<void> {
    const path = join(this.deps.home, "settings.json")
    if (!existsSync(path)) {
      if (!on) return
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, `${JSON.stringify({ theme: throneThemeSetting }, null, 2)}\n`)
      await this.setKv(beforeKey, absent)
      return
    }
    // A settings file that is a link (dotfiles) stays one: its target is rewritten.
    const real = realpathSync(path)
    const settings = JSON.parse(readFileSync(real, "utf8")) as Record<string, unknown>
    if (typeof settings !== "object" || settings === null || Array.isArray(settings)) return
    const current = settings.theme
    if (on) {
      if (current === throneThemeSetting) return
      // Its own under the former name is not what the person had: that is kept already.
      if (current !== formerName(throneThemeSetting))
        await this.setKv(beforeKey, typeof current === "string" ? current : absent)
      settings.theme = throneThemeSetting
    } else {
      if (current !== throneThemeSetting && current !== formerName(throneThemeSetting)) return
      const before = await this.kv(beforeKey)
      if (before === undefined || before === absent) delete settings.theme
      else settings.theme = before
      await this.setKv(beforeKey, undefined)
    }
    writeFileSync(`${real}.throne`, `${JSON.stringify(settings, null, 2)}\n`)
    chmodSync(`${real}.throne`, statSync(real).mode & 0o7777)
    renameSync(`${real}.throne`, real)
  }
}
