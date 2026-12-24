import {
  canonicalThemeFile,
  claudeColoursOf,
  exampleTheme,
  ocaiTheme,
  themeFileOfUi,
  themeFileProblems,
  themeJsonSchema,
} from "@throne/protocol"
import { describe, expect, it } from "vitest"
import {
  ansiFromUi,
  builtInThemes,
  changeSummary,
  shapeVars,
  themeAgentPrompt,
  themeKey,
  contrast,
  contrastProblems,
  executionAssociates,
  exportTheme,
  fixContrast,
  orangeCountyAi,
  paletteFrom,
  parseTheme,
} from "./themes.ts"

describe("the theme file and its JSON Schema", () => {
  it("every built-in theme, exported, meets the schema and imports again", () => {
    for (const theme of builtInThemes) {
      const json = exportTheme(theme, "/api/theme/schema.json")
      expect(themeFileProblems(JSON.parse(json))).toEqual([])
      const again = parseTheme(json, [])
      expect(again.ok).toBe(true)
      if (again.ok) {
        expect(again.theme.ui).toEqual(theme.ui)
        expect(again.theme.ansi).toEqual(theme.ansi)
      }
    }
  })

  it("the schema's example is the built-in Execution Associates", () => {
    const built = JSON.parse(exportTheme(executionAssociates)) as Record<string, unknown>
    const { fonts: _fonts, ...rest } = built
    expect(exampleTheme).toEqual(rest)
    expect(themeFileProblems(exampleTheme)).toEqual([])
  })

  it("refuses a bad theme, saying what is wrong in plain words", () => {
    const parsed = parseTheme(
      JSON.stringify({ id: "Harbor Night", name: "Harbor", scheme: "dim", ui: { accent: "red" } }),
      [],
    )
    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    expect(parsed.problems).toContain(
      'id: an id is lowercase letters, digits and dashes, such as "harbor-night"',
    )
    expect(parsed.problems).toContain("ui.accent: a colour is #rrggbb, such as #1b0a2c")
    expect(parsed.problems.some((p) => p.startsWith("ui is missing panelBg, "))).toBe(true)
    expect(parsed.problems.some((p) => p.startsWith("The theme is missing ansi"))).toBe(true)
    expect(parseTheme("[]", []).ok).toBe(false)
    expect(parseTheme("{", []).ok).toBe(false)
    // An id already here is refused too.
    const taken = parseTheme(exportTheme(executionAssociates), [executionAssociates.id])
    expect(taken.ok).toBe(false)
  })

  it("is draft 2020-12 with every field described, so an agent can write a theme from it alone", () => {
    const schema = themeJsonSchema("https://throne.example")
    expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema")
    expect(schema.$id).toBe("https://throne.example/api/theme/schema.json")
    const undescribed: Array<string> = []
    const walk = (node: Record<string, unknown>, path: string) => {
      const props = node.properties as Record<string, Record<string, unknown>> | undefined
      for (const [key, child] of Object.entries(props ?? {})) {
        if (typeof child.description !== "string" || child.description === "")
          undescribed.push(`${path}${key}`)
        walk(child, `${path}${key}.`)
      }
    }
    walk(schema, "")
    expect(undescribed).toEqual([])
    const ui = (schema.properties as Record<string, Record<string, unknown>>).ui!
    const accent = (ui.properties as Record<string, Record<string, unknown>>).accent!
    expect(accent.pattern).toBe("^#[0-9a-fA-F]{6}$")
  })
})

describe("the theme editor's helpers", () => {
  it("the protocol's Orange County AI file is the built-in", () => {
    expect(canonicalThemeFile(themeFileOfUi(orangeCountyAi))).toEqual(ocaiTheme)
  })

  it("a palette made from an accent reads on its own background, on either scheme", () => {
    for (const scheme of ["dark", "light"] as const) {
      for (const accent of ["#febe75", "#3399ff", "#22aa55", "#ffffff", "#000000"]) {
        const made = paletteFrom(scheme, accent)
        const theme = { ...executionAssociates, scheme, ...made }
        expect(contrastProblems(theme)).toEqual([])
        expect(themeFileProblems(JSON.parse(exportTheme({ ...theme, id: "made" })))).toEqual([])
      }
    }
  })

  it("fixing contrast moves a colour only as far as it needs", () => {
    const fixed = fixContrast("#3a2a4a", "#1b0a2c", 4.5)
    expect(contrast(fixed, "#1b0a2c")).toBeGreaterThanOrEqual(4.5)
    expect(fixContrast("#ede4eb", "#1b0a2c", 4.5)).toBe("#ede4eb")
  })

  it("Claude Code's colours come from the roles, then the theme's overrides; none for ANSI", () => {
    const colours = claudeColoursOf(executionAssociates)
    expect(colours.permission).toBe(executionAssociates.ui.accent)
    expect(colours.planMode).toBe(executionAssociates.ui.mauve)
    expect(colours.text).toBe(executionAssociates.ui.text)
    expect(
      claudeColoursOf({ ...executionAssociates, claude: { overrides: { error: "#ff0000" } } })
        .error,
    ).toBe("#ff0000")
    expect(claudeColoursOf({ ...executionAssociates, claude: { colors: "ansi" } })).toEqual({})
  })

  it("a theme's claude block survives export and import", () => {
    const theme = {
      ...executionAssociates,
      id: "harbor",
      builtIn: false,
      claude: { colors: "theme" as const, overrides: { planMode: "#123456" } },
    }
    const again = parseTheme(exportTheme(theme), [])
    expect(again.ok && again.theme.claude).toEqual({ overrides: { planMode: "#123456" } })
  })

  it("the terminal's colours can be taken from the interface's", () => {
    const ansi = ansiFromUi(executionAssociates)
    expect(ansi.magenta).toBe(executionAssociates.ui.mauve)
    expect(ansi.black).toBe(executionAssociates.ansi.black)
  })
})

describe("shape, History and the agent's brief", () => {
  it("a theme without a shape adds no variables; one with a shape sets only what it says", () => {
    const { shape: _shape, ...square } = executionAssociates
    expect(shapeVars(square)).toEqual({})
    const vars = shapeVars({
      ...executionAssociates,
      shape: { controls: 6, surfaces: 40, chips: "pill", density: "compact", shadow: "none" },
    })
    expect(vars["--r-control"]).toBe("6px")
    expect(vars["--r-surface"]).toBe("24px")
    expect(vars["--r-chip"]).toBe("999px")
    expect(vars["--control-h"]).toBe("24px")
    expect(vars["--shadow"]).toBe("none")
    expect(vars["--lines"]).toBeUndefined()
  })

  it("a shape survives export and import, and meets the schema", () => {
    const theme = {
      ...executionAssociates,
      id: "round",
      builtIn: false,
      shape: { controls: 8, chips: "rounded" as const },
      terminal: { cursorStyle: "bar" as const, boldIsBright: true },
    }
    const json = exportTheme(theme)
    expect(themeFileProblems(JSON.parse(json))).toEqual([])
    const again = parseTheme(json, [])
    expect(again.ok && again.theme.shape).toEqual({ controls: 8, chips: "rounded" })
  })

  it("History names what changed between two steps", () => {
    const next = {
      ...executionAssociates,
      ui: { ...executionAssociates.ui, accent: "#000000", red: "#111111" },
      shape: { controls: 4 },
    }
    expect(changeSummary(executionAssociates, next)).toBe("2 colours, shape")
    expect(changeSummary(executionAssociates, executionAssociates)).toBe("No change")
    expect(themeKey(executionAssociates)).toBe(themeKey({ ...executionAssociates }))
  })

  it("the agent's first message is one line naming its brief", () => {
    const prompt = themeAgentPrompt({ ...executionAssociates, id: "harbor", builtIn: false })
    expect(prompt).not.toContain("\n")
    expect(prompt).toContain("/api/themes/harbor/brief")
  })
})
