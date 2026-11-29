import { describe, expect, it } from "vitest"
import { builtInThemes, xtermTheme } from "./themes.ts"
import { chatVars, terminalTextOf } from "./text.ts"

const theme = builtInThemes[0]!

describe("text settings", () => {
  it("the terminal defaults are today's lasso's; chat stays heavier for a backdrop", () => {
    const painting = JSON.parse(xtermTheme(theme)) as Record<string, unknown>
    // JetBrainsMono Nerd Font at 14px, regular, bold 700, line height 1.
    expect(painting).toMatchObject({ weight: 400, boldWeight: 700, size: 14, lineHeight: 1 })
    expect(String(painting.font).startsWith('"JetBrainsMono Nerd Font", ')).toBe(true)
    expect(chatVars(undefined, theme.fonts.sans)["--chat-weight"]).toBe("480")
  })

  it("the person's terminal text reaches the terminal's painting", () => {
    const painting = JSON.parse(
      xtermTheme(theme, {
        terminal: { font: "space-mono", size: 16, weight: 600, letterSpacing: 1 },
      }),
    ) as Record<string, unknown>
    expect(painting).toMatchObject({ size: 16, weight: 600, boldWeight: 700, letterSpacing: 1 })
    // A chosen face keeps the Nerd Font right behind it, for the icon glyphs.
    expect(String(painting.font)).toMatch(/^"Space Mono", "JetBrainsMono Nerd Font", /)
  })

  it("the Nerd Font then the theme's mono is the terminal's default, and chat values become CSS properties", () => {
    expect(terminalTextOf(undefined, "Theme Mono").family).toBe(
      '"JetBrainsMono Nerd Font", Theme Mono',
    )
    const vars = chatVars({ chat: { size: 16, lineHeight: 1.7, width: 80 } }, "Theme Sans")
    expect(vars).toMatchObject({
      "--chat-font": "Theme Sans",
      "--chat-size": "16px",
      "--chat-leading": "1.7",
      "--chat-measure": "80ch",
    })
  })
})

describe("a theme's own terminal text", () => {
  it("sets the terminals as the legacy theme was, and the person's settings still win", () => {
    const legacy = builtInThemes.find((one) => one.id === "execution-associates-legacy")!
    const t = terminalTextOf(undefined, legacy.fonts.mono, legacy.terminal)
    expect(t.family).toBe('"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace')
    expect([t.weight, t.lineHeight]).toEqual([500, 1.15])
    const mine = terminalTextOf({ terminal: { weight: 600 } }, legacy.fonts.mono, legacy.terminal)
    expect([mine.weight, mine.lineHeight]).toEqual([600, 1.15])
  })
})
