// Themes as data. A theme is today's throne palette (src/theme.go: the ui
// roles and the 16 ANSI colours), the fonts throne loads, its texture and
// backdrop defaults, and its wallpapers. Everything the chrome paints comes
// from the CSS custom properties `themeVars` makes of one; nothing in a
// component names a colour.
import { type TextSettings, terminalTextOf } from "./text.ts"
import { Schema } from "effect"
import {
  canonicalThemeFile,
  claudeColoursOf,
  themeFileOfUi,
  type ClaudeColourKey,
  ThemeAnsi,
  ThemeClaude,
  themeFileProblems,
  ThemeShape,
  ThemeTerminal,
  ThemeUi,
} from "@throne/protocol"
import { thumbs } from "./thumbs.ts"

const Hex = Schema.String

/** The ui roles of src/theme.go's uiPalette, and the two diff inks a print theme sets. */
export const UiRoles = Schema.Struct({
  accent: Hex,
  panelBg: Hex,
  surface0: Hex,
  surface1: Hex,
  surfaceDim: Hex,
  overlay0: Hex,
  overlay1: Hex,
  text: Hex,
  subtext0: Hex,
  mauve: Hex,
  green: Hex,
  yellow: Hex,
  red: Hex,
  blue: Hex,
  teal: Hex,
  peach: Hex,
  diffAdded: Schema.optionalKey(Hex),
  diffRemoved: Schema.optionalKey(Hex),
})
export type UiRoles = typeof UiRoles.Type

export const Ansi = Schema.Struct({
  black: Hex,
  red: Hex,
  green: Hex,
  yellow: Hex,
  blue: Hex,
  magenta: Hex,
  cyan: Hex,
  white: Hex,
  brightBlack: Hex,
  brightRed: Hex,
  brightGreen: Hex,
  brightYellow: Hex,
  brightBlue: Hex,
  brightMagenta: Hex,
  brightCyan: Hex,
  brightWhite: Hex,
})
export type Ansi = typeof Ansi.Type

export const Texture = Schema.Literals(["off", "subtle", "full"])
export type Texture = typeof Texture.Type

export const Wallpaper = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  /** Relative to the page: the files ship beside it. */
  image: Schema.String,
  /** The same picture as a silent loop that starts and ends on it, where there is one. */
  video: Schema.optionalKey(Schema.String),
  /** A small data URI, inlined. */
  thumb: Schema.String,
})
export type Wallpaper = typeof Wallpaper.Type

export const ThemeDef = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  scheme: Schema.Literals(["light", "dark"]),
  ui: UiRoles,
  ansi: Ansi,
  fonts: Schema.Struct({
    sans: Schema.String,
    mono: Schema.String,
    label: Schema.String,
    display: Schema.String,
  }),
  /** The terminals' text, where the theme sets it; Settings › Appearance › Terminal text wins. */
  terminal: Schema.optionalKey(ThemeTerminal),
  /** A theme file's backdrops are a built-in theme's, named here. */
  wallpapersFrom: Schema.optionalKey(Schema.Literals(["execution-associates", "ocai"])),
  /** How Claude Code's own colours follow this theme; absent, from its roles. */
  claude: Schema.optionalKey(ThemeClaude),
  /** Corners, lines, shadows, focus ring and density; absent, throne's own. */
  shape: Schema.optionalKey(ThemeShape),
  /** Where a person's own theme lives: its file in the themes folder. */
  file: Schema.optionalKey(Schema.String),
  /** Defaults a person can change per theme in Settings > Appearance. */
  texture: Texture,
  backdrop: Schema.String,
  dim: Schema.Number,
  wallpapers: Schema.Array(Wallpaper),
  builtIn: Schema.Boolean,
})
export type ThemeDef = typeof ThemeDef.Type

/**
 * The built-ins' type: IBM Plex Sans for the interface and labels, Space
 * Grotesk for titles, JetBrains Mono for code, all loaded by throne.
 */
const builtInFonts = {
  sans: '"IBM Plex Sans", system-ui, sans-serif',
  mono: '"JetBrains Mono", monospace',
  label: '"IBM Plex Sans", system-ui, sans-serif',
  display: '"Space Grotesk", "IBM Plex Sans", system-ui, sans-serif',
}

/** The type of a theme that names none: Space Grotesk, Space Mono and JetBrains Mono. */
const throneFonts = {
  sans: '"Space Grotesk", "Geist", system-ui, sans-serif',
  mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
  label: '"Space Mono", "JetBrains Mono", ui-monospace, monospace',
  display: '"Space Grotesk", system-ui, sans-serif',
}

/** The backdrops with a loop beside their picture: `<file>.mp4`. */
const moving = new Set(["execution-associates/01-golden-hour", "ocai/06-laguna-cliffs"])

const wallpaper = (theme: string, file: string, label: string): Wallpaper => ({
  id: file,
  label,
  // Served by throne from the UI's own files, so the path is absolute: a page at /agent/x must not resolve it there.
  image: `/wallpapers/${theme}/${file}.webp`,
  ...(moving.has(`${theme}/${file}`) ? { video: `/wallpapers/${theme}/${file}.mp4` } : {}),
  thumb: thumbs[`${theme}-${file}`] ?? `/wallpapers/${theme}/${file}.webp`,
})

/**
 * Execution Associates: "one evening on the coast, golden hour to night."
 * Quiet, near-neutral grounds under its golden accent, with fine grain
 * and lifted surfaces. Its first palette is a theme file of its own, Execution
 * Associates (legacy), for anyone who wants it back.
 */
export const executionAssociates: ThemeDef = {
  id: "execution-associates",
  name: "Execution Associates",
  scheme: "dark",
  ui: {
    accent: "#febe75",
    panelBg: "#15101d",
    surface0: "#1e1828",
    surface1: "#2a2237",
    surfaceDim: "#100c16",
    overlay0: "#6c6180",
    overlay1: "#8d82a3",
    text: "#ede4eb",
    subtext0: "#c9bdc9",
    mauve: "#a77bd6",
    green: "#7fd1a8",
    yellow: "#febe75",
    red: "#f2607a",
    blue: "#8a8ff0",
    teal: "#6fc7d1",
    peach: "#f78478",
  },
  ansi: {
    black: "#2e1a45",
    red: "#f2607a",
    green: "#7fd1a8",
    yellow: "#febe75",
    blue: "#8a8ff0",
    magenta: "#dd519b",
    cyan: "#6fc7d1",
    white: "#ddd5dd",
    brightBlack: "#6b5a80",
    brightRed: "#f78478",
    brightGreen: "#a3e3c2",
    brightYellow: "#ffd49e",
    brightBlue: "#abaef7",
    brightMagenta: "#f099bf",
    brightCyan: "#9adbe2",
    brightWhite: "#fdf6fa",
  },
  fonts: builtInFonts,
  terminal: { lineHeight: 1.3, cursorStyle: "bar", selection: "#3a2e4a" },
  shape: {
    controls: 8,
    surfaces: 14,
    chips: "pill",
    lines: 0.6,
    shadow: "lifted",
    focusRing: 2,
    density: "regular",
  },
  texture: "subtle",
  backdrop: "01-golden-hour",
  dim: 0.7,
  wallpapers: [
    wallpaper("execution-associates", "01-golden-hour", "Golden Hour"),
    wallpaper("execution-associates", "02-night", "Night"),
  ],
  builtIn: true,
}

/**
 * Orange County AI: cream stock, navy and sun-ink, from src/theme.go. The
 * accent is sun-ink, the orange allowed for small text on paper; raw sun is
 * only for shapes. Diffs are a blue screen and a sun screen.
 */
export const orangeCountyAi: ThemeDef = {
  id: "ocai",
  name: "Orange County AI",
  scheme: "light",
  ui: {
    accent: "#a23516",
    panelBg: "#edd0a1",
    surface0: "#e2c08c",
    surface1: "#d3b07c",
    surfaceDim: "#e8c896",
    overlay0: "#46596a",
    overlay1: "#3d4f5c",
    text: "#172d3c",
    subtext0: "#2c414f",
    mauve: "#7a3f62",
    green: "#365f32",
    yellow: "#75510c",
    red: "#a8231a",
    blue: "#1f4e6b",
    teal: "#245e5e",
    peach: "#8a4429",
    diffAdded: "#2f6385",
    diffRemoved: "#dc481f",
  },
  ansi: {
    black: "#172d3c",
    red: "#a8231a",
    green: "#365f32",
    yellow: "#75510c",
    blue: "#1f4e6b",
    magenta: "#7a3f62",
    cyan: "#245e5e",
    // White is a light fill on a light ground, as light terminal themes have
    // it: Claude Code's light-ansi paints a sent prompt's band with it and its
    // hover with bright white. As text the terminal lifts it (TerminalPane).
    white: "#e2c08c",
    brightBlack: "#4f6573",
    brightRed: "#c23f1b",
    brightGreen: "#4f7d47",
    brightYellow: "#9a6c14",
    brightBlue: "#2f6385",
    brightMagenta: "#8e4d74",
    brightCyan: "#357a7a",
    brightWhite: "#d3b07c",
  },
  fonts: builtInFonts,
  terminal: { lineHeight: 1.3, cursorStyle: "bar", selection: "#dfb488" },
  shape: {
    controls: 8,
    surfaces: 14,
    chips: "pill",
    lines: 1,
    shadow: "lifted",
    focusRing: 2,
    density: "regular",
  },
  texture: "subtle",
  backdrop: "06-laguna-cliffs",
  dim: 0.8,
  wallpapers: [
    wallpaper("ocai", "06-laguna-cliffs", "Laguna Cliffs"),
    wallpaper("ocai", "01-pier", "Pier"),
    wallpaper("ocai", "02-lifeguard-tower", "Lifeguard Tower"),
    wallpaper("ocai", "07-pier-sunset", "Pier Sunset"),
    wallpaper("ocai", "03-workshop", "Workshop"),
    wallpaper("ocai", "04-community", "Community"),
    wallpaper("ocai", "05-seal", "Seal"),
  ],
  builtIn: true,
}

/** Throne's own themes, which ship with it; every other is a file in ~/.config/throne/themes. */
export const builtInThemes: ReadonlyArray<ThemeDef> = [executionAssociates, orangeCountyAi]

const hexRe = /^#[0-9a-f]{6}$/i

const rgb = (hex: string): [number, number, number] => {
  const n = Number.parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** Mixes two hex colours: `t` of the way from `a` to `b`. */
export const mix = (a: string, b: string, t: number): string => {
  if (!hexRe.test(a) || !hexRe.test(b)) return a
  const x = rgb(a)
  const y = rgb(b)
  return `#${x
    .map((v, i) =>
      Math.round(v + (y[i]! - v) * t)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`
}

/** WCAG relative luminance and contrast, for the checks the Settings page shows. */
const luminance = (hex: string) =>
  rgb(hex)
    .map((v) => v / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0)

export const contrast = (a: string, b: string): number => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number]
  return (x + 0.05) / (y + 0.05)
}

/**
 * The theme's muted text, moved toward its body text only as far as it takes
 * to read at 4.5:1 (with a margin) on every surface it is drawn on, the
 * selected row's tint included. Orange County AI's subtext0 needs a step on
 * paper; Execution Associates' is left as it is.
 */
export const legibleMuted = (theme: ThemeDef): string => {
  const u = theme.ui
  const surfaces = [u.panelBg, u.surface0, u.surfaceDim].flatMap((one) => [
    one,
    mix(one, u.text, 0.1),
  ])
  for (let t = 0; t <= 1; t += 0.05) {
    const muted = mix(u.subtext0, u.text, t)
    if (surfaces.every((one) => contrast(muted, one) >= 4.75)) return muted
  }
  return u.text
}

/**
 * The scrim with the backdrop across the whole window: the person's dim,
 * raised only as far as it takes for text set straight on the dimmed picture
 * (a terminal's, which has no surface of its own) to read at WCAG AA, body
 * 4.5:1 and muted 3:1, over the picture's black or white pixel. Surfaces over
 * it only add contrast, and the blur behind the rail and bars adds more than
 * this counts. The full 6.25:1 floor would need a scrim of 75-85%, which
 * hides the picture the setting is for.
 */
export const wholeDim = (theme: ThemeDef, dim: number): number => {
  const u = theme.ui
  const muted = legibleMuted(theme)
  const reads = (d: number) =>
    ["#000000", "#ffffff"].every((pixel) => {
      const under = mix(pixel, u.panelBg, d)
      return contrast(u.text, under) >= 4.5 && contrast(muted, under) >= 3
    })
  for (let d = Math.round(dim * 20) / 20; d < 0.95; d += 0.05) if (reads(d)) return d
  return 0.95
}

/**
 * The custom properties the chrome paints from, as throne maps a palette onto
 * its tokens (src/theme.go cssVars: bg, panel, border, fg, muted, accent,
 * good, warn, bad), plus the ANSI colours the terminals draw with.
 */
export const themeVars = (theme: ThemeDef): Record<string, string> => {
  const u = theme.ui
  const a = theme.ansi
  const light = theme.scheme === "light"
  return {
    "--ink": u.panelBg,
    "--ink-deep": u.surfaceDim,
    "--panel": u.surface0,
    "--stage": u.panelBg,
    "--white": u.text,
    "--fg": u.text,
    "--text": mix(u.text, u.panelBg, 0.08),
    "--muted": legibleMuted(theme),
    "--peach": u.accent,
    "--magenta": a.magenta,
    "--coral": u.red,
    "--good": u.teal,
    "--warn": u.yellow,
    "--diff-add": u.diffAdded ?? u.accent,
    "--diff-del": u.diffRemoved ?? u.red,
    "--fx-ink": mix(u.panelBg, "#000000", light ? 0.55 : 0.6),
    "--ansi-dim": a.brightBlack,
    "--ansi-green": a.green,
    "--ansi-red": a.red,
    "--ansi-magenta": a.magenta,
    "--ansi-yellow": a.yellow,
    "--ansi-blue": a.blue,
    "--sans": theme.fonts.sans,
    "--mono": theme.fonts.mono,
    "--label": theme.fonts.label,
    "--display": theme.fonts.display,
    ...shapeVars(theme),
  }
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

/**
 * A theme's shape as the custom properties app.css reads (with throne's own as
 * their fallbacks there): only what the theme sets, so a theme without one
 * paints exactly as throne always has.
 */
export const shapeVars = (theme: ThemeDef): Record<string, string> => {
  const s = theme.shape
  if (!s) return {}
  const vars: Record<string, string> = {}
  if (s.controls !== undefined) vars["--r-control"] = `${clamp(s.controls, 0, 16)}px`
  if (s.surfaces !== undefined) vars["--r-surface"] = `${clamp(s.surfaces, 0, 24)}px`
  if (s.chips !== undefined)
    vars["--r-chip"] = s.chips === "pill" ? "999px" : s.chips === "rounded" ? "4px" : "0px"
  if (s.lines !== undefined) vars["--lines"] = String(clamp(s.lines, 0.5, 2))
  if (s.focusRing !== undefined) vars["--ring"] = `${clamp(s.focusRing, 1, 4)}px`
  if (s.shadow === "none") {
    vars["--shadow"] = "none"
    vars["--lift"] = "none"
  }
  if (s.shadow === "lifted")
    vars["--lift"] = "0 8px 24px -12px color-mix(in srgb, var(--fx-ink) 70%, transparent)"
  if (s.density === "compact") {
    vars["--control-h"] = "24px"
    vars["--row-h"] = "26px"
  }
  if (s.density === "roomy") {
    vars["--control-h"] = "32px"
    vars["--row-h"] = "36px"
  }
  return vars
}

// The roles come from the theme file's own schema (@throne/protocol), the one
// the published JSON Schema is made from.
const uiKeys = Object.keys(ThemeUi.fields).filter(
  (key) => key !== "diffAdded" && key !== "diffRemoved",
)
const ansiKeys = Object.keys(ThemeAnsi.fields)

/**
 * Reads an imported theme: a ThemeFile, the shape /api/theme/schema.json
 * publishes. Says what is wrong in plain words, every problem at once.
 */
export const parseTheme = (
  text: string,
  taken: ReadonlyArray<string>,
):
  | { readonly ok: true; readonly theme: ThemeDef }
  | { readonly ok: false; readonly problems: ReadonlyArray<string> } => {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    return {
      ok: false,
      problems: [`This is not JSON: ${error instanceof Error ? error.message : String(error)}`],
    }
  }
  const problems = [...themeFileProblems(raw)]
  const o = (problems.length === 0 ? raw : {}) as Record<string, unknown>
  const id = typeof o.id === "string" ? o.id : ""
  if (problems.length === 0 && (o.name as string).trim() === "") problems.push("name: it is blank.")
  if (taken.includes(id)) problems.push(`A theme with the id "${id}" is already here.`)
  if (problems.length > 0) return { ok: false, problems }
  const ui = o.ui as Record<string, string>
  const ansi = o.ansi as Record<string, string>
  const fonts =
    typeof o.fonts === "object" && o.fonts !== null ? (o.fonts as Record<string, unknown>) : {}
  const font = (key: keyof typeof throneFonts) =>
    typeof fonts[key] === "string" ? (fonts[key] as string) : throneFonts[key]
  return {
    ok: true,
    theme: {
      id,
      name: (o.name as string).trim(),
      scheme: o.scheme as "light" | "dark",
      ui: Object.fromEntries(
        [...uiKeys, "diffAdded", "diffRemoved"]
          .filter((k) => typeof ui[k] === "string")
          .map((k) => [k, ui[k]!]),
      ) as UiRoles,
      ansi: Object.fromEntries(ansiKeys.map((k) => [k, ansi[k]!])) as Ansi,
      fonts: {
        sans: font("sans"),
        mono: font("mono"),
        label: font("label"),
        display: font("display"),
      },
      ...(typeof o.terminal === "object" && o.terminal !== null
        ? { terminal: o.terminal as ThemeDef["terminal"] & object }
        : {}),
      ...(canonicalThemeFile(o).claude ? { claude: canonicalThemeFile(o).claude! } : {}),
      ...(canonicalThemeFile(o).shape ? { shape: canonicalThemeFile(o).shape! } : {}),
      texture: (o.texture as Texture | undefined) ?? "subtle",
      backdrop: "none",
      dim: 0.7,
      ...(o.wallpapersFrom === "execution-associates" || o.wallpapersFrom === "ocai"
        ? { wallpapersFrom: o.wallpapersFrom }
        : {}),
      wallpapers: builtInThemes.find((one) => one.id === o.wallpapersFrom)?.wallpapers ?? [],
      builtIn: false,
    },
  }
}

/**
 * A theme as JSON to share or import again: a ThemeFile, the shape `parseTheme`
 * reads, without the inlined thumbs; `$schema` names the JSON Schema it meets.
 */
export const exportTheme = (theme: ThemeDef, schemaUrl?: string): string =>
  JSON.stringify(
    {
      ...(schemaUrl ? { $schema: schemaUrl } : {}),
      id: theme.id,
      name: theme.name,
      scheme: theme.scheme,
      ui: theme.ui,
      ansi: theme.ansi,
      fonts: theme.fonts,
      ...(theme.terminal ? { terminal: theme.terminal } : {}),
      ...(theme.wallpapersFrom ? { wallpapersFrom: theme.wallpapersFrom } : {}),
      texture: theme.texture,
      ...(theme.claude ? { claude: theme.claude } : {}),
      ...(theme.shape ? { shape: theme.shape } : {}),
    },
    null,
    2,
  )

/** One colour the editor shows, with what it paints and the contrast it must keep. */
export interface EditorRole {
  readonly key: keyof UiRoles
  readonly label: string
  /** The least contrast against the background it reads at; absent for fills. */
  readonly needs?: number
}

/** Every interface role, grouped as the editor lists them. */
export const uiRoleGroups: ReadonlyArray<{
  readonly title: string
  readonly roles: ReadonlyArray<EditorRole>
}> = [
  {
    title: "Surfaces",
    roles: [
      { key: "panelBg", label: "Background" },
      { key: "surfaceDim", label: "Rail and panels" },
      { key: "surface0", label: "Surface" },
      { key: "surface1", label: "Surface, strong" },
    ],
  },
  {
    title: "Ink",
    roles: [
      { key: "text", label: "Text", needs: 7 },
      { key: "subtext0", label: "Muted text", needs: 4.5 },
      { key: "overlay0", label: "Lines, faint" },
      { key: "overlay1", label: "Lines, strong" },
    ],
  },
  {
    title: "Accent and status",
    roles: [
      { key: "accent", label: "Accent: needs you, focus", needs: 4.5 },
      { key: "red", label: "Errors", needs: 4.5 },
      { key: "yellow", label: "Warnings", needs: 4.5 },
      { key: "teal", label: "Good", needs: 4.5 },
      { key: "green", label: "Added", needs: 3 },
      { key: "blue", label: "Info", needs: 3 },
      { key: "mauve", label: "Secondary", needs: 3 },
      { key: "peach", label: "Warm secondary", needs: 3 },
    ],
  },
]

/** The two diff inks: optional, each defaulting to another role. */
export const diffRoles: ReadonlyArray<{
  readonly key: "diffAdded" | "diffRemoved"
  readonly label: string
  readonly from: keyof UiRoles
}> = [
  { key: "diffAdded", label: "Added lines (diff)", from: "accent" },
  { key: "diffRemoved", label: "Removed lines (diff)", from: "red" },
]

/** The 16 ANSI colours, normal beside bright. */
export const ansiPairs: ReadonlyArray<{
  readonly label: string
  readonly normal: keyof Ansi
  readonly bright: keyof Ansi
}> = [
  { label: "Black", normal: "black", bright: "brightBlack" },
  { label: "Red", normal: "red", bright: "brightRed" },
  { label: "Green", normal: "green", bright: "brightGreen" },
  { label: "Yellow", normal: "yellow", bright: "brightYellow" },
  { label: "Blue", normal: "blue", bright: "brightBlue" },
  { label: "Magenta", normal: "magenta", bright: "brightMagenta" },
  { label: "Cyan", normal: "cyan", bright: "brightCyan" },
  { label: "White", normal: "white", bright: "brightWhite" },
]

/** What each Claude Code key colours, as the editor names it. */
export const claudeLabels: Readonly<Record<ClaudeColourKey, string>> = {
  text: "Text",
  subtle: "Subtle text",
  inactive: "Inactive",
  claude: "Claude (spinner, logo)",
  promptBorder: "Prompt border",
  promptBorderShimmer: "Prompt border shimmer",
  permission: "Permission asks",
  planMode: "Plan mode",
  autoAccept: "Accept edits",
  bashBorder: "Bash mode",
  success: "Success",
  error: "Errors",
  warning: "Warnings",
  thinking: "Thinking",
  suggestion: "Suggestions",
  remember: "Memory",
  ide: "IDE",
  merged: "Merged",
  secondaryBorder: "Secondary border",
}

/**
 * Claude Code's colours as the editor's sample draws them: the theme's, or,
 * for a theme that leaves them to the terminal, the ANSI colours Claude
 * Code's ANSI themes paint with (near enough to judge by).
 */
export const claudeSampleColours = (theme: ThemeDef): Record<ClaudeColourKey, string> => {
  const own = claudeColoursOf(theme)
  if (Object.keys(own).length > 0) return own as Record<ClaudeColourKey, string>
  const a = theme.ansi
  const border = theme.scheme === "light" ? a.red : "#a23516"
  return {
    text: theme.ui.text,
    subtle: a.brightBlack,
    inactive: a.brightBlack,
    claude: a.brightRed,
    promptBorder: border,
    promptBorderShimmer: theme.scheme === "light" ? a.brightRed : "#dc481f",
    permission: a.blue,
    planMode: a.cyan,
    autoAccept: a.magenta,
    bashBorder: a.magenta,
    success: a.green,
    error: a.red,
    warning: a.yellow,
    thinking: a.magenta,
    suggestion: a.blue,
    remember: a.blue,
    ide: a.blue,
    merged: a.magenta,
    secondaryBorder: a.brightBlack,
  }
}

/**
 * A colour moved toward black or white, whichever it reads better against,
 * only as far as it takes to reach `needs` contrast with `against`.
 */
export const fixContrast = (colour: string, against: string, needs: number): string => {
  if (!hexRe.test(colour) || !hexRe.test(against) || contrast(colour, against) >= needs)
    return colour
  const toward =
    contrast("#ffffff", against) >= contrast("#000000", against) ? "#ffffff" : "#000000"
  for (let t = 0.05; t <= 1; t += 0.05) {
    const moved = mix(colour, toward, t)
    if (contrast(moved, against) >= needs) return moved
  }
  return toward
}

/** Every role that misses its contrast on the background, with how far. */
export const contrastProblems = (
  theme: ThemeDef,
): ReadonlyArray<{
  readonly key: keyof UiRoles
  readonly label: string
  readonly value: number
  readonly needs: number
}> =>
  uiRoleGroups.flatMap((group) =>
    group.roles.flatMap((role) => {
      if (role.needs === undefined) return []
      const value = contrast(theme.ui[role.key] ?? theme.ui.text, theme.ui.panelBg)
      return value < role.needs
        ? [{ key: role.key, label: role.label, value, needs: role.needs }]
        : []
    }),
  )

const hsl = (h: number, s: number, l: number): string => {
  const sat = s / 100
  const light = l / 100
  const k = (n: number) => (n + h / 30) % 12
  const a = sat * Math.min(light, 1 - light)
  const f = (n: number) => light - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  return `#${[f(0), f(8), f(4)]
    .map((v) =>
      Math.round(v * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`
}

/** A colour's hue, 0 to 360. */
const hueOf = (hex: string): number => {
  const [r, g, b] = rgb(hex).map((v) => v / 255) as [number, number, number]
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  if (max === min) return 0
  const d = max - min
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return (h * 60 + 360) % 360
}

/**
 * A whole palette from a scheme and an accent: surfaces and ink tinted with
 * the accent's hue, status colours on fixed hues, the ANSI colours from both,
 * every ink checked for contrast on the background.
 */
export const paletteFrom = (
  scheme: "light" | "dark",
  accent: string,
): { readonly ui: UiRoles; readonly ansi: Ansi } => {
  const pick = hexRe.test(accent) ? accent.toLowerCase() : "#febe75"
  const h = hueOf(pick)
  const dark = scheme === "dark"
  const panelBg = dark ? hsl(h, 35, 9) : hsl(h, 40, 93)
  const hue = (at: number) => (dark ? hsl(at, 70, 68) : hsl(at, 60, 30))
  const brighter = (at: number) => (dark ? hsl(at, 75, 78) : hsl(at, 60, 40))
  const ink = (colour: string, needs: number) => fixContrast(colour, panelBg, needs)
  const ui: UiRoles = {
    accent: ink(pick, 4.5),
    panelBg,
    surface0: dark ? hsl(h, 35, 13) : hsl(h, 40, 88),
    surface1: dark ? hsl(h, 35, 19) : hsl(h, 35, 82),
    surfaceDim: dark ? hsl(h, 35, 6) : hsl(h, 40, 90),
    overlay0: dark ? hsl(h, 12, 70) : hsl(h, 15, 36),
    overlay1: dark ? hsl(h, 25, 62) : hsl(h, 20, 28),
    text: ink(dark ? hsl(h, 20, 92) : hsl(h, 35, 14), 7),
    subtext0: ink(dark ? hsl(h, 12, 78) : hsl(h, 18, 30), 4.75),
    mauve: ink(hue(275), 3),
    green: ink(hue(150), 3),
    yellow: ink(hue(40), 4.5),
    red: ink(hue(350), 4.5),
    blue: ink(hue(230), 3),
    teal: ink(hue(185), 4.5),
    peach: ink(hue(15), 3),
  }
  const ansi: Ansi = {
    black: dark ? hsl(h, 30, 18) : ui.text,
    red: ui.red,
    green: ui.green,
    yellow: ui.yellow,
    blue: ui.blue,
    magenta: ink(hue(320), 3),
    cyan: ui.teal,
    white: dark ? hsl(h, 10, 85) : ui.surface0,
    brightBlack: ink(dark ? hsl(h, 15, 50) : hsl(h, 15, 40), 3),
    brightRed: ink(brighter(350), 3),
    brightGreen: ink(brighter(150), 3),
    brightYellow: ink(brighter(40), 3),
    brightBlue: ink(brighter(230), 3),
    brightMagenta: ink(brighter(320), 3),
    brightCyan: ink(brighter(185), 3),
    brightWhite: dark ? hsl(h, 10, 97) : ui.surface1,
  }
  return { ui, ansi }
}

/**
 * The terminal's colours from the interface's: each hue from its role, the
 * brights a step toward the text; black and white kept as they are.
 */
export const ansiFromUi = (theme: ThemeDef): Ansi => {
  const u = theme.ui
  const step = (colour: string) => mix(colour, u.text, 0.25)
  return {
    ...theme.ansi,
    red: u.red,
    green: u.green,
    yellow: u.yellow,
    blue: u.blue,
    magenta: u.mauve,
    cyan: u.teal,
    brightRed: step(u.red),
    brightGreen: step(u.green),
    brightYellow: step(u.yellow),
    brightBlue: step(u.blue),
    brightMagenta: step(u.mauve),
    brightCyan: step(u.teal),
  }
}

/**
 * How the terminals paint a theme: its ANSI colours over its panel, in its
 * mono face, as the JSON TerminalPane's `painting` takes.
 */
export const xtermTheme = (theme: ThemeDef, text?: TextSettings): string => {
  const u = theme.ui
  const a = theme.ansi
  const t = terminalTextOf(text, theme.fonts.mono, theme.terminal)
  return JSON.stringify({
    font: t.family,
    size: t.size,
    weight: t.weight,
    boldWeight: t.boldWeight,
    lineHeight: t.lineHeight,
    letterSpacing: t.letterSpacing,
    background: u.panelBg,
    foreground: u.text,
    cursor: theme.terminal?.cursor ?? u.accent,
    selection: theme.terminal?.selection ?? mix(u.accent, u.panelBg, 0.55),
    ...(theme.terminal?.cursorStyle ? { cursorStyle: theme.terminal.cursorStyle } : {}),
    ...(theme.terminal?.boldIsBright !== undefined
      ? { boldIsBright: theme.terminal.boldIsBright }
      : {}),
    ...(theme.terminal?.minimumContrast !== undefined
      ? { minimumContrast: clamp(theme.terminal.minimumContrast, 1, 7) }
      : {}),
    ansi: { ...a },
  })
}

/**
 * A theme file as throne served it (`GET /api/appearance`): a ThemeFile and
 * the file it is in. Undefined when it is not one (the server reports those).
 */
export const fileTheme = (raw: unknown): ThemeDef | undefined => {
  const file =
    typeof raw === "object" && raw !== null && typeof (raw as { file?: unknown }).file === "string"
      ? (raw as { file: string }).file
      : undefined
  const { file: _file, ...theme } = (typeof raw === "object" && raw !== null ? raw : {}) as Record<
    string,
    unknown
  >
  const parsed = parseTheme(JSON.stringify(theme), [])
  return parsed.ok ? { ...parsed.theme, ...(file ? { file } : {}) } : undefined
}

/** A theme as its file has it, as one string: two that paint the same read the same. */
export const themeKey = (theme: ThemeDef): string =>
  JSON.stringify(canonicalThemeFile(themeFileOfUi(theme as unknown as Record<string, unknown>)))

const leaves = (value: unknown, path = ""): Array<[string, string]> =>
  typeof value === "object" && value !== null
    ? Object.entries(value as Record<string, unknown>).flatMap(([key, one]) =>
        leaves(one, path === "" ? key : `${path}.${key}`),
      )
    : [[path, JSON.stringify(value)]]

/** Every setting two themes differ in, by its path in the file (ui.accent, shape.controls). */
export const changedPaths = (a: ThemeDef, b: ThemeDef): ReadonlyArray<string> => {
  const one = new Map(leaves(JSON.parse(themeKey(a))))
  const two = new Map(leaves(JSON.parse(themeKey(b))))
  return [...new Set([...one.keys(), ...two.keys()])].filter((key) => one.get(key) !== two.get(key))
}

/** What changed between two steps, in a few words: "7 colours, corners". */
export const changeSummary = (a: ThemeDef, b: ThemeDef): string => {
  const paths = changedPaths(a, b)
  if (paths.length === 0) return "No change"
  const colours = paths.filter((p) => /^(ui|ansi|claude)\./.test(p)).length
  const parts = [
    colours > 0 ? `${colours} colour${colours === 1 ? "" : "s"}` : "",
    paths.some((p) => p.startsWith("shape.")) ? "shape" : "",
    paths.some((p) => p.startsWith("fonts.") || p.startsWith("terminal.")) ? "type" : "",
    paths.includes("name") ? "name" : "",
    paths.includes("scheme") ? "scheme" : "",
  ].filter((one) => one !== "")
  return parts.length > 0 ? parts.join(", ") : `${paths.length} settings`
}

/** A History step's name for what the person did in the editor. */
export const editLabel = (message: {
  readonly _tag: string
  readonly [key: string]: unknown
}): string => {
  const key = typeof message.key === "string" ? message.key : ""
  switch (message._tag) {
    case "EditedThemeColour":
    case "ResetThemeColour":
      return `${message.part === "claude" ? "Claude Code " : message.part === "ansi" ? "terminal " : ""}${key}`
    case "EditedThemeShape":
      return `shape ${key}`
    case "EditedThemeTerminal":
      return `terminal ${key}`
    case "EditedThemeFont":
      return `${key} face`
    case "GeneratedPalette":
      return "Generated palette"
    case "FixedThemeContrast":
      return `Fixed ${key}`
    case "CopiedAnsiFromUi":
      return "Terminal from interface"
    case "RenamedTheme":
      return "Name"
    case "ChangedThemeScheme":
      return "Scheme"
    case "RevertedTheme":
      return "Reverted"
    case "RevertedThemeTo":
      return "Went back"
    default:
      return message._tag.replace(/([a-z])([A-Z])/g, "$1 $2")
  }
}

/**
 * Every colour a click in the preview can find, by where it is set: the
 * interface's roles first (and the muted text as throne draws it), then the
 * terminal's, then Claude Code's.
 */
export const pickableRoles = (
  theme: ThemeDef,
): ReadonlyArray<{
  readonly part: "ui" | "ansi" | "claude"
  readonly key: string
  readonly hex: string
}> => [
  ...Object.entries(theme.ui).map(([key, hex]) => ({
    part: "ui" as const,
    key,
    hex: hex as string,
  })),
  { part: "ui" as const, key: "subtext0", hex: legibleMuted(theme) },
  { part: "ui" as const, key: "text", hex: mix(theme.ui.text, theme.ui.panelBg, 0.08) },
  ...Object.entries(theme.ansi).map(([key, hex]) => ({ part: "ansi" as const, key, hex })),
  ...(theme.claude?.colors === "ansi"
    ? []
    : Object.entries(claudeSampleColours(theme)).map(([key, hex]) => ({
        part: "claude" as const,
        key,
        hex,
      }))),
]

/** The title throne gives the agent beside a theme's editor, and finds it again by. */
export const themeAgentTitle = (id: string): string => `Theme · ${id}`

/**
 * The agent's first message: one line, so the editor's chat opens with it.
 * Its brief (the file, the schema, the contrast, how to work with the person)
 * is throne's to serve (`get_theme_brief`), read first.
 */
export const themeAgentPrompt = (theme: ThemeDef): string =>
  `Let's design the throne theme "${theme.name}" together. Read your brief first: curl -s "$THRONE_URL/api/themes/${theme.id}/brief" (or the get_theme_brief tool), then follow it.`
