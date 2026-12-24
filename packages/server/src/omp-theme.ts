// omp's (Oh My Pi's) theme, following throne's. omp picks between two named
// themes (config.yml's theme.dark and theme.light) by the terminal's ground,
// and repaints a running session when the file of the theme it shows changes.
// Keep the palettes separate: another screen reporting its scheme must not
// change the colours of a terminal that's already open; a fixed appearance
// scheme change instead rewrites the live agents' overlays (api.ts).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { builtInThemeFiles, mixHex, type ThemeFile } from "@throne/protocol"
import type { Scheme } from "./claude-theme.ts"

const names = { dark: "throne-dark", light: "throne-light" } as const
export const ompThemePin = { theme: names }

/** Terminal labels holding the overlay paths of a live omp agent and its stay shell. */
export const ompOverlayLabels = {
  agent: "throne.ompConfig",
  shell: "throne.ompShellConfig",
} as const

/**
 * Rewrites an overlay's pinned palette, leaving every other key (plan mode,
 * for example) as it was. Undefined when the file is not a config mapping.
 */
export const repinOmpOverlay = (text: string, scheme: Scheme): string | undefined => {
  let parsed: unknown
  try {
    parsed = Bun.YAML.parse(text)
  } catch {
    return undefined
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
  const name = names[scheme]
  const next = { ...(parsed as Record<string, unknown>), theme: { dark: name, light: name } }
  const comment = text.startsWith("#") ? text.slice(0, Math.max(0, text.indexOf("\n") + 1)) : ""
  return `${comment}${JSON.stringify(next, null, 2)}\n`
}

/** The environment variable pointing a standalone `omp` at the overlay for its terminal's screen. */
export const ompConfigEnv = "THRONE_OMP_CONFIG"

/**
 * A PATH shim for `omp` in a shell throne leaves behind: it adds the
 * terminal's pinned theme overlay to every run. herdr-core answers the OSC 11
 * query with its own dark default whatever throne shows, so an `omp` started
 * without an overlay picks the wrong palette; this shim makes it moot, also
 * behind the person's own omp function (which ends in `command omp`).
 */
export const ompShim = `#!/bin/sh
# throne's omp: pins the palette of the screen this terminal began on.
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
IFS=:
for d in $PATH; do
  [ -n "$d" ] || continue
  same=$(CDPATH= cd -- "$d" 2>/dev/null && pwd) || continue
  [ "$same" != "$dir" ] || continue
  [ -f "$d/omp" ] && [ -x "$d/omp" ] || continue
  if [ -n "\${THRONE_OMP_CONFIG:-}" ] && [ -r "$THRONE_OMP_CONFIG" ]; then
    exec "$d/omp" --config "$THRONE_OMP_CONFIG" "$@"
  fi
  exec "$d/omp" "$@"
done
printf 'omp: not found on PATH\\n' >&2
exit 127
`

/**
 * The rcfile of the shell throne leaves after an omp agent exits: the login
 * profile and the person's own rc as a login bash reads them, then throne's omp
 * shim first on PATH (a login profile resets PATH, so the shim has to go on
 * after the rc, not before the shell starts).
 */
export const ompBashrc = `# throne's shell after an omp agent exits.
if [ -f /etc/profile ]; then . /etc/profile; fi
if [ -f "$HOME/.bash_profile" ]; then . "$HOME/.bash_profile"
elif [ -f "$HOME/.bash_login" ]; then . "$HOME/.bash_login"
elif [ -f "$HOME/.profile" ]; then . "$HOME/.profile"
fi
if [ -d "$HOME/.throne/omp/bin" ]; then export PATH="$HOME/.throne/omp/bin:$PATH"; fi
`

const themeSchema =
  "https://raw.githubusercontent.com/can1357/oh-my-pi/main/packages/coding-agent/theme-schema.json"

/**
 * A throne theme as an omp theme file: every token omp requires, each from the
 * interface role that plays the same part in throne (accent for borders that
 * need the person, mauve for headings, the diff inks for diffs). Tool frames
 * are the panel washed a tenth toward their outcome's hue.
 */
export const ompTheme = (scheme: Scheme, picked?: ThemeFile): string => {
  // The picked theme is gone: throne's built-in one for the scheme.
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
      name: names[scheme],
      colors,
      export: { pageBg: u.panelBg, cardBg: u.surface0, infoBg: u.surfaceDim },
    },
    null,
    2,
  )
}

/** Replace only the theme block, leaving the rest of config.yml as it was. */
export const pinnedConfig = (text: string): string => {
  const block = `theme:\n  dark: ${names.dark}\n  light: ${names.light}\n`
  const config = text === "" || text.endsWith("\n") ? text : `${text}\n`
  const at = /^theme:[^\n]*\n(?:[ \t]+[^\n]*\n|\r?\n)*/m
  return at.test(config) ? config.replace(at, block) : config + block
}

const pinned = (text: string): boolean => {
  try {
    const theme = (Bun.YAML.parse(text) as { theme?: { dark?: unknown; light?: unknown } } | null)
      ?.theme
    return theme?.dark === names.dark && theme?.light === names.light
  } catch {
    return false
  }
}

export interface OmpThemeDeps {
  /** ~/.omp/agent on this machine: config.yml and themes/ live there. */
  readonly home: string
  /** Writes throne's omp theme file on another machine; rejects when it cannot. */
  readonly writeOn: (machine: string, file: string, body: string) => Promise<void>
}

export class OmpTheme {
  /** Machines an omp agent was started on, rewritten when the theme changes. */
  private readonly machines = new Set<string>()
  private files: ReadonlyMap<string, string> | undefined

  constructor(private readonly deps: OmpThemeDeps) {}

  async sync(dark: ThemeFile | undefined, light: ThemeFile | undefined): Promise<void> {
    const files = new Map([
      [`${names.dark}.json`, ompTheme("dark", dark)],
      [`${names.light}.json`, ompTheme("light", light)],
    ])
    this.files = files
    if (existsSync(this.deps.home)) {
      await this.prepare(null)
      this.pin()
    }
    await Promise.all(
      [...this.machines].map((machine) =>
        this.prepare(machine).catch(() => this.machines.delete(machine)),
      ),
    )
  }

  /** Install both files before an agent's overlay refers to them. */
  async prepare(machine: string | null): Promise<void> {
    if (!this.files) throw new Error("omp's themes are not known yet")
    if (machine === null) {
      const dir = join(this.deps.home, "themes")
      mkdirSync(dir, { recursive: true })
      for (const [name, body] of this.files) this.writeLocal(join(dir, name), body)
    } else {
      for (const [name, body] of this.files) await this.deps.writeOn(machine, name, body)
      this.machines.add(machine)
    }
  }

  private writeLocal(file: string, body: string): void {
    if (existsSync(file) && readFileSync(file, "utf8") === body) return
    // Whole or not at all: a running omp rereads it as it changes.
    writeFileSync(`${file}.${process.pid}`, body)
    renameSync(`${file}.${process.pid}`, file)
  }

  private pin(): void {
    const path = join(this.deps.home, "config.yml")
    const text = existsSync(path) ? readFileSync(path, "utf8") : ""
    if (pinned(text)) return
    writeFileSync(`${path}.throne`, pinnedConfig(text))
    renameSync(`${path}.throne`, path)
  }
}
