// omp's (Oh My Pi's) theme, following lasso's. omp picks between two named
// themes (config.yml's theme.dark and theme.light) by the terminal's ground,
// and repaints a running session when the file of the theme it shows changes.
// So lasso keeps one file, ~/.omp/agent/themes/lasso.json, coloured by the
// lasso theme in use on the scheme on screen (claude-theme.ts decides both),
// and names it in both slots: in config.yml, for an omp typed in a terminal,
// and in the overlay of every omp agent lasso starts, which omp cannot rewrite.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { builtInThemeFiles, mixHex, type ThemeFile } from "@lasso/protocol"
import type { Scheme } from "./claude-theme.ts"

export const ompThemeName = "lasso"

/** Both of omp's slots on lasso's theme, as config keys. */
export const ompThemePin = { theme: { dark: ompThemeName, light: ompThemeName } } as const

const themeSchema =
  "https://raw.githubusercontent.com/can1357/oh-my-pi/main/packages/coding-agent/theme-schema.json"

/**
 * A lasso theme as an omp theme file: every token omp requires, each from the
 * interface role that plays the same part in lasso (accent for borders that
 * need the person, mauve for headings, the diff inks for diffs). Tool frames
 * are the panel washed a tenth toward their outcome's hue.
 */
export const ompTheme = (scheme: Scheme, picked?: ThemeFile): string => {
  // The picked theme is gone: lasso's built-in one for the scheme.
  const u = (
    picked ??
    builtInThemeFiles.find((one) => one.scheme === scheme) ??
    builtInThemeFiles[0]!
  ).ui
  const added = u.diffAdded ?? u.green
  const removed = u.diffRemoved ?? u.red
  const colors = {
    accent: u.accent,
    border: u.surface1,
    borderAccent: u.accent,
    borderMuted: u.surface0,
    success: u.teal,
    error: u.red,
    warning: u.yellow,
    muted: u.subtext0,
    dim: u.overlay0,
    text: u.text,
    thinkingText: u.subtext0,

    selectedBg: u.surface0,
    userMessageBg: u.surfaceDim,
    userMessageText: u.text,
    customMessageBg: u.surface0,
    customMessageText: u.text,
    customMessageLabel: u.mauve,
    toolPendingBg: u.surfaceDim,
    toolSuccessBg: mixHex(u.panelBg, u.green, 0.1),
    toolErrorBg: mixHex(u.panelBg, u.red, 0.1),
    toolTitle: u.text,
    toolOutput: u.subtext0,

    mdHeading: u.mauve,
    mdLink: u.blue,
    mdLinkUrl: u.subtext0,
    mdCode: u.green,
    mdCodeBlock: u.text,
    mdCodeBlockBorder: u.surface1,
    mdQuote: u.yellow,
    mdQuoteBorder: u.surface1,
    mdHr: u.overlay0,
    mdListBullet: u.blue,

    toolDiffAdded: added,
    toolDiffRemoved: removed,
    toolDiffContext: u.subtext0,
    syntaxComment: u.subtext0,
    syntaxKeyword: u.mauve,
    syntaxFunction: u.blue,
    syntaxVariable: u.red,
    syntaxString: u.green,
    syntaxNumber: u.peach,
    syntaxType: u.yellow,
    syntaxOperator: u.teal,
    syntaxPunctuation: u.text,

    // The editor's border climbs the palette with the thinking level.
    thinkingOff: u.overlay0,
    thinkingMinimal: u.overlay1,
    thinkingLow: u.blue,
    thinkingMedium: u.teal,
    thinkingHigh: u.mauve,
    thinkingXhigh: u.peach,
    thinkingMax: u.red,
    bashMode: u.teal,
    pythonMode: u.yellow,
    btwMode: u.accent,

    statusLineBg: u.surface0,
    statusLineSep: u.overlay0,
    statusLineModel: u.mauve,
    statusLinePath: u.blue,
    statusLineGitClean: u.green,
    statusLineGitDirty: u.yellow,
    statusLineContext: u.teal,
    statusLineSpend: u.peach,
    statusLineStaged: u.green,
    statusLineDirty: u.yellow,
    statusLineUntracked: u.red,
    statusLineOutput: u.text,
    statusLineCost: u.peach,
    statusLineSubagents: u.accent,
  }
  return JSON.stringify(
    {
      $schema: themeSchema,
      name: ompThemeName,
      colors,
      export: { pageBg: u.panelBg, cardBg: u.surface0, infoBg: u.surfaceDim },
    },
    null,
    2,
  )
}

/** config.yml with both slots naming lasso's theme: its theme block replaced, the rest as it was. */
export const pinnedConfig = (text: string): string => {
  const block = `theme:\n  dark: ${ompThemeName}\n  light: ${ompThemeName}\n`
  const at = /^theme:.*\n(?:[ \t]+.*\n|[ \t]*\n)*/m
  if (at.test(text)) return text.replace(at, block)
  return `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${block}`
}

const pinned = (text: string): boolean => {
  try {
    const theme = (Bun.YAML.parse(text) as { theme?: { dark?: unknown; light?: unknown } } | null)
      ?.theme
    return theme?.dark === ompThemeName && theme?.light === ompThemeName
  } catch {
    return false
  }
}

export interface OmpThemeDeps {
  /** ~/.omp/agent on this machine: config.yml and themes/ live there. */
  readonly home: string
  /** Writes lasso's omp theme file on another machine; rejects when it cannot. */
  readonly writeOn: (machine: string, body: string) => Promise<void>
}

export class OmpTheme {
  /** Machines an omp agent was started on, rewritten when the theme changes. */
  private readonly machines = new Set<string>()
  private body: string | undefined

  constructor(private readonly deps: OmpThemeDeps) {}

  /** Brings this machine (when omp is set up here) and every machine written on to this theme. */
  async sync(scheme: Scheme, picked?: ThemeFile): Promise<void> {
    const body = ompTheme(scheme, picked)
    this.body = body
    if (existsSync(this.deps.home)) {
      this.writeLocal(body)
      this.pin()
    }
    await Promise.all(
      [...this.machines].map((machine) =>
        this.deps.writeOn(machine, body).catch(() => this.machines.delete(machine)),
      ),
    )
  }

  /** Before an omp agent starts on `machine` (this one when null): lasso's theme file there. */
  async prepare(machine: string | null): Promise<void> {
    if (this.body === undefined) throw new Error("omp's theme is not known yet")
    if (machine === null) this.writeLocal(this.body)
    else {
      await this.deps.writeOn(machine, this.body)
      this.machines.add(machine)
    }
  }

  private writeLocal(body: string): void {
    const dir = join(this.deps.home, "themes")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${ompThemeName}.json`)
    if (existsSync(file) && readFileSync(file, "utf8") === body) return
    // Whole or not at all: a running omp rereads it as it changes.
    writeFileSync(`${file}.${process.pid}`, body)
    renameSync(`${file}.${process.pid}`, file)
  }

  private pin(): void {
    const path = join(this.deps.home, "config.yml")
    const text = existsSync(path) ? readFileSync(path, "utf8") : ""
    if (pinned(text)) return
    writeFileSync(`${path}.lasso`, pinnedConfig(text))
    renameSync(`${path}.lasso`, path)
  }
}
