// Chat and terminal text, as the person tunes it (Settings › Appearance ›
// Chat text, Terminal text): kept with the appearance on the server (server text.ts checks the
// same ranges). Absent fields are the defaults, set heavier than the faces'
// regular weight so text reads over a backdrop.
import { Schema } from "effect"

export const ChatFont = Schema.Literals(["theme", "space-grotesk", "jetbrains-mono", "system"])
export const TerminalFont = Schema.Literals(["theme", "jetbrains-mono", "space-mono", "system"])

export const ChatText = Schema.Struct({
  font: Schema.optionalKey(ChatFont),
  size: Schema.optionalKey(Schema.Number),
  weight: Schema.optionalKey(Schema.Number),
  lineHeight: Schema.optionalKey(Schema.Number),
  letterSpacing: Schema.optionalKey(Schema.Number),
  width: Schema.optionalKey(Schema.Number),
})
export type ChatText = typeof ChatText.Type

export const TerminalText = Schema.Struct({
  font: Schema.optionalKey(TerminalFont),
  size: Schema.optionalKey(Schema.Number),
  weight: Schema.optionalKey(Schema.Number),
  boldWeight: Schema.optionalKey(Schema.Number),
  lineHeight: Schema.optionalKey(Schema.Number),
  letterSpacing: Schema.optionalKey(Schema.Number),
})
export type TerminalText = typeof TerminalText.Type

export const TextSettings = Schema.Struct({
  chat: Schema.optionalKey(ChatText),
  terminal: Schema.optionalKey(TerminalText),
})
export type TextSettings = typeof TextSettings.Type

export const chatDefaults = {
  font: "theme",
  size: 14,
  weight: 480,
  lineHeight: 1.6,
  letterSpacing: 0,
  width: 72,
} as const

/**
 * As today's throne draws its terminals: JetBrainsMono Nerd Font at 14px,
 * regular weight, bold at 700, line height 1, no extra tracking.
 */
export const terminalDefaults = {
  font: "theme",
  size: 14,
  weight: 400,
  boldWeight: 700,
  lineHeight: 1,
  letterSpacing: 0,
} as const

/** The terminal's own face (fonts.css): JetBrains Mono with the Nerd Font icons. */
export const nerdFont = `"JetBrainsMono Nerd Font"`

/** Each control's range and step, the server's ranges (text.ts). */
export const chatSpec = {
  size: { min: 11, max: 24, step: 1, unit: "px" },
  weight: { min: 100, max: 900, step: 10, unit: "" },
  lineHeight: { min: 1.2, max: 2.2, step: 0.05, unit: "" },
  letterSpacing: { min: -0.05, max: 0.15, step: 0.005, unit: "em" },
  width: { min: 30, max: 100, step: 1, unit: "ch" },
} as const

export const terminalSpec = {
  size: { min: 8, max: 32, step: 1, unit: "px" },
  weight: { min: 100, max: 900, step: 100, unit: "" },
  boldWeight: { min: 100, max: 900, step: 100, unit: "" },
  lineHeight: { min: 1, max: 2, step: 0.05, unit: "" },
  letterSpacing: { min: -2, max: 8, step: 1, unit: "px" },
} as const

export const fontLabels: Readonly<Record<string, string>> = {
  theme: "The theme's",
  "space-grotesk": "Space Grotesk",
  "jetbrains-mono": "JetBrains Mono",
  "space-mono": "Space Mono",
  system: "System",
}

const sansStack = (theme: string) =>
  ({
    "space-grotesk": '"Space Grotesk", system-ui, sans-serif',
    "jetbrains-mono": '"JetBrains Mono", ui-monospace, monospace',
    system: "system-ui, -apple-system, sans-serif",
  })[theme]

const monoStack = (font: string) =>
  ({
    "jetbrains-mono": '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
    "space-mono": '"Space Mono", ui-monospace, monospace',
    system: "ui-monospace, SFMono-Regular, Menlo, monospace",
  })[font]

/** Chat text resolved against its defaults and the theme's own faces. */
export const chatTextOf = (text: TextSettings | undefined, themeSans: string) => {
  const t = { ...chatDefaults, ...text?.chat }
  return { ...t, family: sansStack(t.font) ?? themeSans }
}

/**
 * Terminal text resolved against its defaults. The default face is the Nerd
 * Font, as today's throne has it, then the theme's mono; a face the person picks
 * keeps the Nerd Font right behind it, so a TUI's icons never turn into boxes.
 */
export const terminalTextOf = (
  text: TextSettings | undefined,
  themeMono: string,
  /** What the theme sets for its terminals; the person's own settings win over it. */
  theme?: {
    readonly font?: string
    readonly size?: number
    readonly weight?: number
    readonly boldWeight?: number
    readonly lineHeight?: number
    readonly letterSpacing?: number
  },
) => {
  const { font: themeFont, ...themeMetrics } = theme ?? {}
  const t = { ...terminalDefaults, ...themeMetrics, ...text?.terminal }
  const chosen = monoStack(t.font)
  // A theme's own face is used exactly as it gives it, unless the person picked one.
  if (chosen === undefined && themeFont !== undefined) return { ...t, family: themeFont }
  if (chosen === undefined) return { ...t, family: `${nerdFont}, ${themeMono}` }
  const [first, ...rest] = chosen.split(", ")
  return { ...t, family: [first, nerdFont, ...rest].join(", ") }
}

/** The custom properties `.app` carries for the chat's text (app.css reads them). */
export const chatVars = (text: TextSettings | undefined, themeSans: string) => {
  const t = chatTextOf(text, themeSans)
  return {
    "--chat-font": t.family,
    "--chat-size": `${t.size}px`,
    "--chat-weight": String(t.weight),
    "--chat-leading": String(t.lineHeight),
    "--chat-tracking": `${t.letterSpacing}em`,
    "--chat-measure": `${t.width}ch`,
  }
}
