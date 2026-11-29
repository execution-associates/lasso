// Themes as data. A theme is today's lasso palette (src/theme.go: the ui
// roles and the 16 ANSI colours), the fonts lasso loads, its texture and
// backdrop defaults, and its wallpapers. Everything the chrome paints comes
// from the CSS custom properties `themeVars` makes of one; nothing in a
// component names a colour.
import { type TextSettings, terminalTextOf } from "./text.ts"
import { Schema } from "effect"
import { ThemeAnsi, themeFileProblems, ThemeTerminal, ThemeUi } from "@lasso/protocol"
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
  /** The terminals' text, where the theme sets it; Settings › Appearance › Text wins. */
  terminal: Schema.optionalKey(ThemeTerminal),
  /** A theme file's backdrops are a built-in theme's, named here. */
  wallpapersFrom: Schema.optionalKey(Schema.Literals(["execution-associates", "ocai"])),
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

/** The type lasso loads for every theme: Space Grotesk, Space Mono and JetBrains Mono. */
const lassoFonts = {
  sans: '"Space Grotesk", "Geist", system-ui, sans-serif',
  mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
  label: '"Space Mono", "JetBrains Mono", ui-monospace, monospace',
  display: '"Space Grotesk", system-ui, sans-serif',
}

const wallpaper = (theme: string, file: string, label: string): Wallpaper => ({
  id: file,
  label,
  // Served by lasso from the UI's own files, so the path is absolute: a page at /agent/x must not resolve it there.
  image: `/wallpapers/${theme}/${file}.webp`,
  thumb: thumbs[`${theme}-${file}`] ?? `/wallpapers/${theme}/${file}.webp`,
})

/** Execution Associates: "one evening on the coast, golden hour to night." src/theme.go. */
export const executionAssociates: ThemeDef = {
  id: "execution-associates",
  name: "Execution Associates",
  scheme: "dark",
  ui: {
    accent: "#febe75",
    panelBg: "#1b0a2c",
    surface0: "#240934",
    surface1: "#28286d",
    surfaceDim: "#12071f",
    overlay0: "#b5aab8",
    overlay1: "#a88bd0",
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
  fonts: lassoFonts,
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
    subtext0: "#3d4f5c",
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
  fonts: lassoFonts,
  texture: "subtle",
  backdrop: "06-laguna-cliffs",
  dim: 0.7,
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

/** Lasso's own themes, which ship with it; every other is a file in ~/.config/lasso/themes. */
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
 * The custom properties the chrome paints from, as lasso maps a palette onto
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
  }
}

// The roles come from the theme file's own schema (@lasso/protocol), the one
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
  const font = (key: keyof typeof lassoFonts) =>
    typeof fonts[key] === "string" ? (fonts[key] as string) : lassoFonts[key]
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
    },
    null,
    2,
  )

/** The roles the editor shows swatches for, with what each paints. */
export const editableRoles: ReadonlyArray<{ readonly key: keyof UiRoles; readonly label: string }> =
  [
    { key: "panelBg", label: "Background" },
    { key: "surfaceDim", label: "Rail and panels" },
    { key: "surface0", label: "Surface" },
    { key: "text", label: "Text" },
    { key: "subtext0", label: "Muted text" },
    { key: "accent", label: "Accent: needs you, focus" },
    { key: "red", label: "Errors" },
    { key: "teal", label: "Good" },
    { key: "yellow", label: "Warnings" },
  ]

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
    cursor: u.accent,
    selection: mix(u.accent, u.panelBg, 0.55),
    ansi: { ...a },
  })
}

/**
 * A theme file as lasso served it (`GET /api/appearance`): a ThemeFile and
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
