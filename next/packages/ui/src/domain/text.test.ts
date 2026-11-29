import { describe, expect, it } from "vitest"
import { builtInThemes, xtermTheme } from "./themes.ts"
import { chatVars, terminalTextOf } from "./text.ts"

const theme = builtInThemes[0]!

describe("text settings", () => {
  it("the defaults are heavier than the faces' regular, for text over a backdrop", () => {
    const painting = JSON.parse(xtermTheme(theme)) as Record<string, unknown>
    expect(painting).toMatchObject({ weight: 500, boldWeight: 700, size: 14, lineHeight: 1.15 })
    expect(chatVars(undefined, theme.fonts.sans)["--chat-weight"]).toBe("480")
  })

  it("the person's terminal text reaches the terminal's painting", () => {
    const painting = JSON.parse(
      xtermTheme(theme, {
        terminal: { font: "space-mono", size: 16, weight: 600, letterSpacing: 1 },
      }),
    ) as Record<string, unknown>
    expect(painting).toMatchObject({ size: 16, weight: 600, boldWeight: 700, letterSpacing: 1 })
    expect(String(painting.font)).toContain("Space Mono")
  })

  it("the theme's own face is the default font, and chat values become CSS properties", () => {
    expect(terminalTextOf(undefined, "Theme Mono").family).toBe("Theme Mono")
    const vars = chatVars({ chat: { size: 16, lineHeight: 1.7, width: 80 } }, "Theme Sans")
    expect(vars).toMatchObject({
      "--chat-font": "Theme Sans",
      "--chat-size": "16px",
      "--chat-leading": "1.7",
      "--chat-measure": "80ch",
    })
  })
})
