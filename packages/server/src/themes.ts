// The person's own themes, as files: one ThemeFile (@throne/protocol, the JSON
// Schema at /api/theme/schema.json) per `*.json` in ~/.config/throne/themes
// ($XDG_CONFIG_HOME/throne/themes; THRONE_THEMES_DIR names another). Throne's own
// two themes ship in the UI; every other theme is a file a person or an agent
// can write, read again on every listing, so one dropped in shows up without a
// restart. A file that is not a theme is reported with what is wrong with it,
// never fatal.
//
// Settings saves the whole appearance at once, every theme with it. A theme is
// written only when the page changed it: a copy the store served before is the
// page's unchanged copy, and writing it back would undo an agent's newer edit.
// Nothing is deleted but through `remove`.
import {
  type FSWatcher,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  watch,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import {
  canonicalThemeFile,
  type ThemeFile,
  themeFileOfUi,
  themeFileProblems,
} from "@throne/protocol"

/** The themes that ship in the UI; a file may not take their ids. */
export const builtInThemeIds = ["execution-associates", "ocai"] as const

const idPattern = /^[a-z0-9][a-z0-9-]{1,40}$/
const fileLimit = 256 * 1024
const filesLimit = 200

export const themesDir = (env: NodeJS.ProcessEnv = process.env): string =>
  env.THRONE_THEMES_DIR ||
  join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "throne", "themes")

/** How the folder is named to a person: under ~ when it is. */
export const shownDir = (dir: string): string => {
  const home = homedir()
  return dir === home || dir.startsWith(`${home}/`) ? `~${dir.slice(home.length)}` : dir
}

export interface ThemeProblem {
  readonly file: string
  readonly problems: ReadonlyArray<string>
}

export interface ThemeListing {
  readonly dir: string
  readonly themes: ReadonlyArray<ThemeFile & { readonly file: string }>
  readonly problems: ReadonlyArray<ThemeProblem>
}

const canonical = (theme: unknown): string => JSON.stringify(canonicalThemeFile(theme))

export class ThemeStore {
  /** Every canonical copy each id was served as: the page's unchanged copies. */
  private readonly served = new Map<string, Set<string>>()

  constructor(readonly dir: string = themesDir()) {}

  private readonly listeners = new Set<(listing: ThemeListing) => void>()
  private watcher: FSWatcher | undefined
  private settle: ReturnType<typeof setTimeout> | undefined

  /**
   * Calls `listener` with the folder's themes whenever a file in it changes,
   * whoever changed it: Settings, an agent writing a file, a person's editor.
   * Changes a moment apart (a write and its rename) come as one. Answers how
   * to stop.
   */
  watch(listener: (listing: ThemeListing) => void): () => void {
    this.listeners.add(listener)
    if (!this.watcher) {
      try {
        mkdirSync(this.dir, { recursive: true, mode: 0o755 })
        this.watcher = watch(this.dir, (_event, name) => {
          if (name !== null && (!name.endsWith(".json") || name.startsWith("."))) return
          clearTimeout(this.settle)
          this.settle = setTimeout(() => {
            const listing = this.list()
            for (const one of this.listeners) one(listing)
          }, 120)
        })
        this.watcher.on("error", () => {
          this.watcher?.close()
          this.watcher = undefined
        })
      } catch {
        this.watcher = undefined
      }
    }
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) {
        this.watcher?.close()
        this.watcher = undefined
        clearTimeout(this.settle)
      }
    }
  }

  private files(): ReadonlyArray<string> {
    try {
      return readdirSync(this.dir)
        .filter((name) => name.endsWith(".json") && !name.startsWith("."))
        .sort()
    } catch {
      return []
    }
  }

  /** Every theme in the folder, and what is wrong with the files that are not. */
  list(): ThemeListing {
    const themes: Array<ThemeFile & { readonly file: string }> = []
    const problems: Array<ThemeProblem> = []
    const seen = new Set<string>()
    const names = this.files()
    for (const file of names.slice(0, filesLimit)) {
      const path = join(this.dir, file)
      let raw: unknown
      try {
        if (statSync(path).size > fileLimit) {
          problems.push({ file, problems: ["It is larger than 256 KB."] })
          continue
        }
        raw = JSON.parse(readFileSync(path, "utf8"))
      } catch (cause) {
        problems.push({
          file,
          problems: [
            cause instanceof SyntaxError
              ? `It is not JSON: ${cause.message}`
              : "It could not be read.",
          ],
        })
        continue
      }
      const wrong = themeFileProblems(raw)
      if (wrong.length > 0) {
        problems.push({ file, problems: wrong })
        continue
      }
      const theme = canonicalThemeFile(raw)
      if ((builtInThemeIds as ReadonlyArray<string>).includes(theme.id)) {
        problems.push({
          file,
          problems: [`"${theme.id}" is a built-in theme's id; give it another.`],
        })
        continue
      }
      if (seen.has(theme.id)) {
        problems.push({ file, problems: [`Another file already has the id "${theme.id}".`] })
        continue
      }
      seen.add(theme.id)
      const copies = this.served.get(theme.id) ?? new Set<string>()
      if (copies.size < 64) copies.add(JSON.stringify(theme))
      this.served.set(theme.id, copies)
      themes.push({ ...theme, file })
    }
    if (names.length > filesLimit)
      problems.push({ file: "", problems: [`Only the first ${filesLimit} files are read.`] })
    return { dir: this.dir, themes, problems }
  }

  /** The file holding a theme, by its id. */
  private fileOf(id: string): string | undefined {
    return this.list().themes.find((theme) => theme.id === id)?.file
  }

  get(id: string): ThemeFile | undefined {
    const found = this.list().themes.find((theme) => theme.id === id)
    if (!found) return undefined
    const { file: _file, ...theme } = found
    return theme
  }

  /** Writes a theme file (as the schema has it); its problems when it is not one. */
  save(
    value: unknown,
  ):
    | { readonly ok: true; readonly theme: ThemeFile }
    | { readonly ok: false; readonly problems: ReadonlyArray<string> } {
    const wrong = themeFileProblems(value)
    if (wrong.length > 0) return { ok: false, problems: wrong }
    const theme = canonicalThemeFile(value)
    if (!idPattern.test(theme.id)) return { ok: false, problems: ["The id is not a theme id."] }
    if ((builtInThemeIds as ReadonlyArray<string>).includes(theme.id))
      return { ok: false, problems: [`"${theme.id}" is a built-in theme's id.`] }
    const text = `${JSON.stringify(theme, null, 2)}\n`
    if (text.length > fileLimit) return { ok: false, problems: ["It is larger than 256 KB."] }
    // The file an id already lives in keeps it; a new one is named for its id,
    // never for anything the request says.
    const file = this.fileOf(theme.id) ?? `${theme.id}.json`
    mkdirSync(this.dir, { recursive: true, mode: 0o755 })
    const path = join(this.dir, file)
    const tmp = join(this.dir, `.${theme.id}.${process.pid}.tmp`)
    writeFileSync(tmp, text, { mode: 0o644 })
    renameSync(tmp, path)
    return { ok: true, theme }
  }

  /** Deletes a theme's file; false when there is none. */
  remove(id: string): boolean {
    if (!idPattern.test(id)) return false
    const file = this.fileOf(id)
    if (!file) return false
    unlinkSync(join(this.dir, file))
    this.served.delete(id)
    return true
  }

  /**
   * The page's themes, as Settings saves them: each one the page changed is
   * written; a copy this store served is left alone. Answers what it could
   * not write.
   */
  saveFromPage(themes: ReadonlyArray<Record<string, unknown>>): ReadonlyArray<string> {
    const refused: Array<string> = []
    for (const one of themes) {
      const file = themeFileOfUi(one)
      const copy = canonical(file)
      if (this.served.get(file.id)?.has(copy)) continue
      const current = this.get(file.id)
      if (current && canonical(current) === copy) continue
      const saved = this.save(file)
      if (!saved.ok) refused.push(`${String(one.name ?? one.id)}: ${saved.problems.join("; ")}`)
      else {
        const copies = this.served.get(file.id) ?? new Set<string>()
        copies.add(copy)
        this.served.set(file.id, copies)
      }
    }
    return refused
  }
}
