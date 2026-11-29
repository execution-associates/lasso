// xterm's DOM renderer draws neighbouring cells with the same colours as one
// span, and decides from the span's first cell whether its text is moved to
// meet `minimumContrastRatio`. A box, block or powerline glyph is left as it
// is, since programs draw fills with them. So text that follows a border in
// the border's colour (`│/dev/vda 685GB` in bottom) was never moved, and a
// theme whose white is a light fill left it unreadable.
//
// `splitGlyphRuns` rewrites xterm's built module so a span ends where such a
// glyph meets other text. Vite applies it (vite.config.ts). It works on the
// minified code, so it finds its two places by shape and throws when either
// is gone: an xterm upgrade then fails the build instead of losing the fix.

/** xterm's built ES module, as a path Vite or a resolver reports it. */
export const isXtermModule = (id: string): boolean => /@xterm\/xterm\/lib\/xterm\.mjs/.test(id)

// `_applyMinimumContrast` opens by asking whether the cell's glyph is a fill.
const fillTest = /minimumContrastRatio===1\|\|([\w$]+)\([\w$]+\.getCode\(\)\)\)return!1/

// `createRow`: the first cell starts a span, a later one joins it when its
// colours match. The groups are the span and the cell.
const merge =
  /!([\w$]+)\)\1=this\._document\.createElement\("span"\);else if\((?=[\w$]+&&\([\w$]+&&[\w$]+\|\|![\w$]+&&![\w$]+&&([\w$]+)\.bg===)/

export const splitGlyphRuns = (code: string): string => {
  const isFill = fillTest.exec(code)?.[1]
  const site = merge.exec(code)
  if (!isFill || !site) {
    throw new Error("xterm's row renderer has changed shape: update splitGlyphRuns (xtermRuns.ts)")
  }
  const [found, span, cell] = site
  const next =
    `this._lassoWasFill=this._lassoIsFill,this._lassoIsFill=${isFill}(${cell}.getCode()),` +
    `!${span})${span}=this._document.createElement("span");` +
    `else if(this._lassoWasFill===this._lassoIsFill&&`
  return code.slice(0, site.index) + next + code.slice(site.index + found.length)
}
