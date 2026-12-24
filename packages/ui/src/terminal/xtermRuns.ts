// xterm's DOM renderer draws neighbouring cells with the same colours as one
// span, and decides from the span's first cell whether its text is moved to
// meet `minimumContrastRatio`. A box, block or powerline glyph is left as it
// is, since programs draw fills with them. So text that follows a border in
// the border's colour (`│/dev/vda 685GB` in bottom) was never moved, and a
// theme whose white is a light fill left it unreadable.
//
// `splitGlyphRuns` rewrites xterm's built module so a span ends where such a
// glyph meets other text. Vite applies it (vite.config.ts). It works on the
// minified code, so it finds its insertion points by shape and throws when one
// is gone: an xterm upgrade then fails the build instead of losing the fix.

/** xterm's built ES module, as a path Vite or a resolver reports it. */
export const isXtermModule = (id: string): boolean => /@xterm\/xterm\/lib\/xterm\.mjs/.test(id)

// `_applyMinimumContrast` opens by asking whether the cell's glyph is a fill.
const fillTest = /minimumContrastRatio===1\|\|([\w$]+)\([\w$]+\.getCode\(\)\)\)return!1/

// `createRow`: the first cell starts a span, a later one joins it when its
// colours match. The groups are the span and the cell.
const merge =
  /!([\w$]+)\)\1=this\._document\.createElement\("span"\);else if\((?=[\w$]+&&\([\w$]+&&[\w$]+\|\|![\w$]+&&![\w$]+&&([\w$]+)\.bg===)/

// Inline-block spans normally take their width from the browser's shaped text.
// Rounding and fallback fonts then move every subsequent run off the cell grid.
// Size each completed run once, from its start column to the next span (or row
// end). Snap the boundaries, not each width, to CSS layout units so fractions
// don't accumulate. Keep xterm's letter spacing inside each run.
const rowLoop = /for\(let ([\w$]+)=0;\1<([\w$]+);\1\+\+\)\{[\w$]+\.loadCell\(\1,this\._workCell\)/
const cellSize = /[\w$]+\*([\w$]+)-[\w$]+\.get\([\w$]+,[\w$]+\.isBold\(\),[\w$]+\.isItalic\(\)\)/
const finish = /([\w$]+)\.push\(([\w$]+)\),[\w$]+=[\w$]+\}return (?=\2&&[\w$]+&&\(\2\.textContent=)/

const sizeRuns = (code: string): string => {
  const loop = rowLoop.exec(code)
  const width = cellSize.exec(code)?.[1]
  const end = finish.exec(code)
  if (!loop || !width || !end) {
    throw new Error("xterm's row renderer has changed shape: update sizeRuns (xtermRuns.ts)")
  }
  const [, column, length] = loop
  const [, spans, span] = end
  const helpers =
    `let throneEdge=0;const throneSize=col=>{` +
    `const edge=Math.round(col*${width}*64)/64;` +
    `${spans}[${spans}.length-1].style.width=(edge-throneEdge)+"px";throneEdge=edge};`
  return code
    .replace(loop[0], helpers + loop[0])
    .replace(
      end[0],
      `${spans}.length&&throneSize(${column}),${end[0]}${span}&&throneSize(${length}),`,
    )
}

export const splitGlyphRuns = (code: string): string => {
  const isFill = fillTest.exec(code)?.[1]
  const site = merge.exec(code)
  if (!isFill || !site) {
    throw new Error("xterm's row renderer has changed shape: update splitGlyphRuns (xtermRuns.ts)")
  }
  const [found, span, cell] = site
  const next =
    `this._throneWasFill=this._throneIsFill,this._throneIsFill=${isFill}(${cell}.getCode()),` +
    `!${span})${span}=this._document.createElement("span");` +
    `else if(this._throneWasFill===this._throneIsFill&&`
  return sizeRuns(code.slice(0, site.index) + next + code.slice(site.index + found.length))
}
