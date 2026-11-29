// Chat and terminal text the person tunes, kept with the appearance
// (`appearance.text`): each field optional, absent meaning the default. The
// ranges are the current lasso's (chattext.go), checked here so a stored value
// is always one the UI can draw. Fonts are names from a short list, never CSS.

export const chatFonts = ["theme", "space-grotesk", "jetbrains-mono", "system"] as const
export const terminalFonts = ["theme", "jetbrains-mono", "space-mono", "system"] as const

type Range = { readonly min: number; readonly max: number; readonly integer?: boolean }

export const chatRanges: Readonly<Record<string, Range>> = {
  size: { min: 11, max: 24 },
  weight: { min: 100, max: 900, integer: true },
  lineHeight: { min: 1.2, max: 2.2 },
  letterSpacing: { min: -0.05, max: 0.15 },
  width: { min: 30, max: 100, integer: true },
}

export const terminalRanges: Readonly<Record<string, Range>> = {
  size: { min: 8, max: 32 },
  weight: { min: 100, max: 900, integer: true },
  boldWeight: { min: 100, max: 900, integer: true },
  lineHeight: { min: 1, max: 2 },
  letterSpacing: { min: -2, max: 8, integer: true },
}

const checkPart = (
  where: string,
  part: unknown,
  ranges: Readonly<Record<string, Range>>,
  fonts: ReadonlyArray<string>,
): string | undefined => {
  if (part === undefined) return undefined
  if (typeof part !== "object" || part === null || Array.isArray(part))
    return `${where} is an object`
  for (const [key, value] of Object.entries(part)) {
    if (key === "font") {
      if (typeof value !== "string" || !fonts.includes(value))
        return `${where}.font is one of ${fonts.join(", ")}`
      continue
    }
    const range = ranges[key]
    if (!range) return `${where} has no ${key}`
    if (typeof value !== "number" || !Number.isFinite(value)) return `${where}.${key} is a number`
    if (value < range.min || value > range.max)
      return `${where}.${key} is from ${range.min} to ${range.max}`
    if (range.integer && !Number.isInteger(value)) return `${where}.${key} is a whole number`
  }
  return undefined
}

/** What is wrong with a text setting, or undefined when it can be kept. */
export function textProblem(text: unknown): string | undefined {
  if (text === undefined) return undefined
  if (typeof text !== "object" || text === null || Array.isArray(text)) return "text is an object"
  const { chat, terminal, ...rest } = text as Record<string, unknown>
  const extra = Object.keys(rest)[0]
  if (extra !== undefined) return `text has no ${extra}`
  return (
    checkPart("text.chat", chat, chatRanges, chatFonts) ??
    checkPart("text.terminal", terminal, terminalRanges, terminalFonts)
  )
}
