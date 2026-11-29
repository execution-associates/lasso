// A lasso theme as a file: what Settings › Appearance imports and copies, and
// what an agent writes to make one. This one schema is the source of the
// published JSON Schema (/api/theme/schema.json) and of the import's checks,
// so the two cannot disagree. Every field says what it paints, so an agent can
// author a theme from the JSON Schema alone.
import { Schema } from "effect"

/** Where the JSON Schema is served, relative to a lasso; also its `$id` path. */
export const themeSchemaPath = "/api/theme/schema.json"

// The `u` flag lets Effect export the pattern into the JSON Schema.
const hexPattern = /^#[0-9a-fA-F]{6}$/u

const colour = (description: string) =>
  Schema.String.check(
    Schema.isPattern(hexPattern, { message: "a colour is #rrggbb, such as #1b0a2c" }),
  ).annotate({ description: `${description} A #rrggbb hex colour.` })

const face = (description: string) =>
  Schema.String.annotate({
    description: `${description} A CSS font-family list, such as '"Space Grotesk", system-ui, sans-serif'. Lasso loads Space Grotesk, Space Mono and JetBrains Mono; other families must be installed on the viewer's device.`,
  })

export const ThemeUi = Schema.Struct({
  accent: colour(
    "The accent: what needs the person (an ask, a waiting agent), focus rings, links and selection.",
  ),
  panelBg: colour("The page's background, behind every panel."),
  surface0: colour("Raised surfaces: cards, inputs, the selected row."),
  surface1: colour("A second, stronger surface: pressed buttons, the hovered row."),
  surfaceDim: colour("The rail and side panels, a step back from the page."),
  overlay0: colour("Faint ink: borders, dividers and placeholder text."),
  overlay1: colour("Stronger lines: outlines and hovered borders."),
  text: colour("Body text. Keep it at 7:1 contrast or more against panelBg."),
  subtext0: colour("Muted text: metadata, timestamps, captions. 4.5:1 or more against panelBg."),
  mauve: colour("A secondary hue for tags and the odd highlight."),
  green: colour("Added lines in diffs and good states."),
  yellow: colour("Warnings and things waiting."),
  red: colour("Errors, removed lines and destructive actions."),
  blue: colour("Information and links where the accent is taken."),
  teal: colour("Success: done, connected, running."),
  peach: colour("A warm secondary hue for badges."),
  diffAdded: Schema.optionalKey(
    colour("Added lines in diffs, when green does not suit (print themes). Defaults to green."),
  ),
  diffRemoved: Schema.optionalKey(
    colour("Removed lines in diffs, when red does not suit. Defaults to red."),
  ),
}).annotate({
  description: "The interface's colour roles. Every role is required except the two diff inks.",
})
export type ThemeUi = typeof ThemeUi.Type

export const ThemeAnsi = Schema.Struct({
  black: colour("ANSI 0, black."),
  red: colour("ANSI 1, red."),
  green: colour("ANSI 2, green."),
  yellow: colour("ANSI 3, yellow."),
  blue: colour("ANSI 4, blue."),
  magenta: colour("ANSI 5, magenta."),
  cyan: colour("ANSI 6, cyan."),
  white: colour("ANSI 7, white."),
  brightBlack: colour("ANSI 8, bright black (grey): dim text in most programs."),
  brightRed: colour("ANSI 9, bright red."),
  brightGreen: colour("ANSI 10, bright green."),
  brightYellow: colour("ANSI 11, bright yellow."),
  brightBlue: colour("ANSI 12, bright blue."),
  brightMagenta: colour("ANSI 13, bright magenta."),
  brightCyan: colour("ANSI 14, bright cyan."),
  brightWhite: colour("ANSI 15, bright white."),
}).annotate({
  description:
    "The terminals' 16 ANSI colours, drawn over panelBg with text as the default foreground.",
})
export type ThemeAnsi = typeof ThemeAnsi.Type

export const ThemeFonts = Schema.Struct({
  sans: Schema.optionalKey(face("Interface and chat text.")),
  mono: Schema.optionalKey(face("Code and diffs.")),
  label: Schema.optionalKey(face("Small all-caps labels.")),
  display: Schema.optionalKey(face("Titles.")),
}).annotate({
  description: "The faces it paints with. Each is optional; lasso's own fill the rest.",
})

const finite = (description: string) =>
  Schema.Number.check(Schema.isFinite()).annotate({ description })

export const ThemeTerminal = Schema.Struct({
  font: Schema.optionalKey(
    face(
      "The terminals' face, used exactly as given (no icon font is added behind it). Omitted: JetBrainsMono Nerd Font, then the mono face.",
    ),
  ),
  size: Schema.optionalKey(finite("Text size in px, 10 to 24.")),
  weight: Schema.optionalKey(finite("Regular weight, 100 to 900.")),
  boldWeight: Schema.optionalKey(finite("Bold weight, 100 to 900.")),
  lineHeight: Schema.optionalKey(finite("Line height as a multiple of the size, 1 to 2.")),
  letterSpacing: Schema.optionalKey(finite("Extra space between letters in px, -2 to 4.")),
}).annotate({
  description:
    "How the terminals' text is set. Each is optional; what a person sets in Settings › Appearance › Text wins over it.",
})

export const ThemeFile = Schema.Struct({
  $schema: Schema.optionalKey(
    Schema.String.annotate({ description: `This schema's URL, ${themeSchemaPath} on a lasso.` }),
  ),
  id: Schema.String.check(
    Schema.isPattern(/^[a-z0-9][a-z0-9-]{1,40}$/u, {
      message: 'an id is lowercase letters, digits and dashes, such as "harbor-night"',
    }),
  ).annotate({
    description:
      'A unique id: lowercase letters, digits and dashes, 2 to 41 long, such as "harbor-night".',
  }),
  name: Schema.String.check(Schema.isMinLength(1)).annotate({
    description: "The name Settings shows.",
  }),
  scheme: Schema.Literals(["light", "dark"]).annotate({
    description:
      "Whether it is a light or a dark theme: lasso offers it for that half of the system's light/dark mode.",
  }),
  ui: ThemeUi,
  ansi: ThemeAnsi,
  fonts: Schema.optionalKey(ThemeFonts),
  terminal: Schema.optionalKey(ThemeTerminal),
  wallpapersFrom: Schema.optionalKey(
    Schema.Literals(["execution-associates", "ocai"]).annotate({
      description:
        "Offer a built-in theme's backdrops (its wallpapers) with this one: execution-associates or ocai. Omitted: no backdrops, only None.",
    }),
  ),
  texture: Schema.optionalKey(
    Schema.Literals(["off", "subtle", "full"]).annotate({
      description: "The grain over the page by default: off, subtle (the default) or full.",
    }),
  ),
}).annotate({
  title: "Lasso theme",
  description:
    "A lasso theme: the interface's colour roles, the terminals' 16 ANSI colours, and optionally its faces, terminal text, backdrops and grain. Save it as <id>.json in ~/.config/lasso/themes (lasso reads that folder as it changes), or paste it into Settings › Appearance › Import a theme.",
})
export type ThemeFile = typeof ThemeFile.Type

/**
 * A complete theme, for the JSON Schema's `examples`: Execution Associates,
 * lasso's default dark theme (a UI test keeps it equal to the built-in).
 */
export const exampleTheme: ThemeFile = {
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
  texture: "subtle",
}

/**
 * The ThemeFile's JSON Schema (draft 2020-12). `$id` is absolute under
 * `origin` when given, else the path, resolved against where it was fetched.
 */
export const themeJsonSchema = (origin?: string): Record<string, unknown> => {
  const doc = Schema.toJsonSchemaDocument(ThemeFile)
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: `${origin ?? ""}${themeSchemaPath}`,
    ...(doc.schema as Record<string, unknown>),
    ...(Object.keys(doc.definitions ?? {}).length > 0 ? { $defs: doc.definitions } : {}),
    examples: [exampleTheme],
  }
}

/** Every problem with a would-be theme file, in plain words, or none. */
export const themeFileProblems = (value: unknown): ReadonlyArray<string> => {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return ["A theme is one JSON object."]
  const result = Schema.decodeUnknownExit(ThemeFile)(value, { errors: "all" })
  if (result._tag === "Success") return []
  // "Expected …\n  at ["ui"]["accent"]" pairs, from the schema's own messages.
  const lines = String(result.cause)
    .replace(/^[\s\S]*?SchemaError\(/, "")
    .replace(/\)+\]\)+$/, "")
    .split("\n")
  const problems: Array<string> = []
  // Missing keys gathered per object, one line each: "ui is missing panelBg, text".
  const missing = new Map<string, Array<string>>()
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim()
    if (line === "" || line.startsWith("at ")) continue
    const next = lines[i + 1]?.trim() ?? ""
    const path = next.startsWith("at ")
      ? [...next.matchAll(/\["([^"]+)"\]/g)].map((m) => m[1]!)
      : []
    if (line === "Missing key" && path.length > 0) {
      const parent = path.slice(0, -1).join(".")
      missing.set(parent, [...(missing.get(parent) ?? []), path.at(-1)!])
      continue
    }
    problems.push(path.length > 0 ? `${path.join(".")}: ${line}` : line)
  }
  for (const [parent, keys] of missing)
    problems.push(`${parent === "" ? "The theme" : parent} is missing ${keys.join(", ")}.`)
  return problems.length > 0 ? problems : ["This is not a lasso theme."]
}

/** The faces lasso loads, which a theme that names none paints with. */
export const lassoThemeFonts = {
  sans: '"Space Grotesk", "Geist", system-ui, sans-serif',
  mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
  label: '"Space Mono", "JetBrains Mono", ui-monospace, monospace',
  display: '"Space Grotesk", system-ui, sans-serif',
} as const

const pick = (from: unknown, keys: ReadonlyArray<string>): Record<string, unknown> => {
  const o = (typeof from === "object" && from !== null ? from : {}) as Record<string, unknown>
  return Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]))
}

/**
 * A theme file in one canonical form: only the schema's keys, in the schema's
 * order, lasso's own defaults left out (its faces, the subtle grain). Two
 * themes that paint the same read the same here, whichever way they were
 * written, so lasso can tell an edit from a copy it served.
 */
export const canonicalThemeFile = (value: unknown): ThemeFile => {
  const o = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>
  const fonts = Object.fromEntries(
    Object.entries(pick(o.fonts, Object.keys(ThemeFonts.fields))).filter(
      ([k, v]) => v !== lassoThemeFonts[k as keyof typeof lassoThemeFonts],
    ),
  )
  const terminal = pick(o.terminal, Object.keys(ThemeTerminal.fields))
  return {
    id: o.id as string,
    name: typeof o.name === "string" ? o.name.trim() : (o.name as string),
    scheme: o.scheme as ThemeFile["scheme"],
    ui: pick(o.ui, Object.keys(ThemeUi.fields)) as ThemeFile["ui"],
    ansi: pick(o.ansi, Object.keys(ThemeAnsi.fields)) as ThemeFile["ansi"],
    ...(Object.keys(fonts).length > 0 ? { fonts } : {}),
    ...(Object.keys(terminal).length > 0 ? { terminal } : {}),
    ...(o.wallpapersFrom !== undefined
      ? { wallpapersFrom: o.wallpapersFrom as NonNullable<ThemeFile["wallpapersFrom"]> }
      : {}),
    ...(o.texture !== undefined && o.texture !== "subtle"
      ? { texture: o.texture as NonNullable<ThemeFile["texture"]> }
      : {}),
  }
}

/**
 * A theme as the UI holds it (its faces filled in, its wallpapers listed) back
 * as a file. A copy of a built-in keeps that theme's backdrops by name.
 */
export const themeFileOfUi = (theme: Record<string, unknown>): ThemeFile => {
  const papers = Array.isArray(theme.wallpapers)
    ? (theme.wallpapers as Array<{ image?: unknown }>)
    : []
  const from =
    theme.wallpapersFrom ??
    papers
      .map((one) =>
        typeof one.image === "string" ? /^\/wallpapers\/([^/]+)\//.exec(one.image) : null,
      )
      .find((m) => m !== null)?.[1]
  return canonicalThemeFile({
    ...theme,
    ...(from === "execution-associates" || from === "ocai" ? { wallpapersFrom: from } : {}),
  })
}
