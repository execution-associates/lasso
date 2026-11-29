// The legibility rule the texture work rests on, checked on the themes
// themselves: text drawn on a reading surface's plate (PLATE opaque over
// whatever is beneath it: a backdrop's darkest or lightest pixel under the
// scrim, a light pool) keeps its contrast. prototype/scripts/legibility.ts measures
// the same in a browser, element by element (body >= 6.75, muted >= 5.12 on
// what the page really draws); this is a cruder floor, worst pixel under
// every surface, that needs no browser.
import { describe, expect, it } from "vitest"
import { PLATE, STRENGTH, SURFACE } from "./character.ts"
import { builtInThemes, contrast, legibleMuted, mix, wholeDim } from "./themes.ts"

/**
 * The worst things that can sit under a plate: a backdrop's black or white
 * pixel seen through the theme's own scrim (its panel colour at its default
 * dim), and each light pool's colour at full strength.
 */
const beneath = (theme: (typeof builtInThemes)[number]) => [
  mix("#000000", theme.ui.panelBg, theme.dim),
  mix("#ffffff", theme.ui.panelBg, theme.dim),
  theme.ansi.blue,
  theme.ansi.magenta,
  theme.ansi.yellow,
]

/** A surface as text sees it: the surface's colour at PLATE, the worst pixel showing through. */
const plated = (surface: string, under: string) => mix(surface, under, 1 - PLATE)

describe("legible text over texture and backdrop", () => {
  it("keeps Subtle quiet and Full short of the old full strength", () => {
    expect(STRENGTH).toEqual({ off: 0, subtle: 0.3, full: 0.8 })
    expect(PLATE).toBe(0.95)
  })

  for (const theme of builtInThemes) {
    const u = theme.ui
    const surfaces = [u.panelBg, u.surface0, u.surfaceDim].flatMap((one) => [
      one,
      mix(one, u.text, 0.1),
    ])

    it(`${theme.name}: body text reads at 6.25:1 on every plated surface, the selected row's tint included`, () => {
      for (const surface of surfaces) {
        for (const under of beneath(theme)) {
          expect(contrast(u.text, plated(surface, under))).toBeGreaterThanOrEqual(6.25)
        }
      }
    })

    it(`${theme.name}: muted text reads at 4.5:1 on every plated surface`, () => {
      const muted = legibleMuted(theme)
      for (const surface of surfaces) {
        for (const under of beneath(theme)) {
          expect(contrast(muted, plated(surface, under))).toBeGreaterThanOrEqual(4.5)
        }
      }
    })
  }

  it("moves only Orange County AI's muted text, and only toward its body text", () => {
    const exa = builtInThemes.find((theme) => theme.id === "execution-associates")!
    const ocai = builtInThemes.find((theme) => theme.id === "ocai")!
    expect(legibleMuted(exa!)).toBe(exa!.ui.subtext0)
    expect(legibleMuted(ocai!)).not.toBe(ocai!.ui.subtext0)
    expect(contrast(legibleMuted(ocai!), ocai!.ui.panelBg)).toBeGreaterThan(
      contrast(ocai!.ui.subtext0, ocai!.ui.panelBg),
    )
  })

  // The backdrop across the whole window: a terminal's text on the picture under the
  // raised scrim, no surface at all, reads at WCAG AA, and so does a surface's.
  for (const theme of builtInThemes) {
    it(`${theme.name}: across the whole window, text straight on the dimmed picture reads at AA`, () => {
      const dim = wholeDim(theme, 0)
      const muted = legibleMuted(theme)
      for (const pixel of ["#000000", "#ffffff"]) {
        const under = mix(pixel, theme.ui.panelBg, dim)
        expect(contrast(theme.ui.text, under)).toBeGreaterThanOrEqual(4.5)
        expect(contrast(muted, under)).toBeGreaterThanOrEqual(3)
        const surfaced = mix(theme.ui.panelBg, under, 1 - SURFACE)
        expect(contrast(theme.ui.text, surfaced)).toBeGreaterThanOrEqual(4.5)
      }
      expect(wholeDim(theme, theme.dim)).toBeGreaterThanOrEqual(theme.dim - 1e-9)
    })
  }
})
