import { exampleTheme, themeFileProblems, themeJsonSchema } from "@lasso/protocol"
import { describe, expect, it } from "vitest"
import { builtInThemes, executionAssociates, exportTheme, parseTheme } from "./themes.ts"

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
    const schema = themeJsonSchema("https://lasso.example")
    expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema")
    expect(schema.$id).toBe("https://lasso.example/api/theme/schema.json")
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
