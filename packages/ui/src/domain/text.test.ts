import { describe, expect, it } from "vitest"
import { exampleTheme } from "@throne/protocol"
import { builtInThemes, fileTheme, xtermTheme } from "./themes.ts"
import { chatVars, terminalTextOf } from "./text.ts"

const theme = builtInThemes[0]!

describe("text settings", () => {
  it("the terminal defaults are today's throne's; chat stays heavier for a backdrop", () => {
    const painting = JSON.parse(xtermTheme(theme)) as Record<string, unknown>
    // JetBrainsMono Nerd Font at 14px, regular, bold 700, at the built-in theme's line height.
    expect(painting).toMatchObject({ weight: 400, boldWeight: 700, size: 14, lineHeight: 1.3 })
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
    // As ~/.config/throne/themes/execution-associates-legacy.json has it.
    const legacy = fileTheme({
      ...exampleTheme,
      id: "execution-associates-legacy",
      name: "Execution Associates (legacy)",
      terminal: {
        font: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
        weight: 500,
        boldWeight: 700,
        lineHeight: 1.15,
        letterSpacing: 0,
      },
      wallpapersFrom: "execution-associates",
      file: "execution-associates-legacy.json",
    })!
    const t = terminalTextOf(undefined, legacy.fonts.mono, legacy.terminal)
    expect(t.family).toBe('"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace')
    expect([t.weight, t.lineHeight]).toEqual([500, 1.15])
    const mine = terminalTextOf({ terminal: { weight: 600 } }, legacy.fonts.mono, legacy.terminal)
    expect([mine.weight, mine.lineHeight]).toEqual([600, 1.15])
  })
})

describe("a theme file", () => {
  it("arrives as a theme with the built-in backdrops it names and the file it is in", () => {
    const theme = fileTheme({
      ...exampleTheme,
      id: "harbor-night",
      name: "Harbor Night",
      wallpapersFrom: "execution-associates",
      file: "harbor-night.json",
    })!
    expect(theme.builtIn).toBe(false)
    expect(theme.file).toBe("harbor-night.json")
    expect(theme.wallpapers).toEqual(builtInThemes[0]!.wallpapers)
    expect(fileTheme({ id: "half", name: "Half" })).toBeUndefined()
  })
})
