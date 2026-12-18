import { describe, expect, it } from "vitest"
import { chartSvgFor, isSvgSource, sanitizeSvg } from "./figures.ts"

const header = [
  "Workload",
  "DeepSeek off-peak",
  "DeepSeek peak",
  "Refuseless standard",
  "Refuseless Abliterated",
  "Refuseless Fast Abliterated",
]
const rows = [
  ["**Light:** 10M input + 2M output", "$2.70", "$5.40", "**$0.64**", "$1.86", "$2.10"],
  ["**Medium:** 100M input + 20M output", "$27.00", "$54.00", "**$6.40**", "$18.60", "$21.00"],
  [
    "**Cached agent:** 100M miss + 400M cache-hit + 50M output",
    "$46.20",
    "$92.40",
    "**$11.20**",
    "$37.60",
    "$44.50",
  ],
  [
    "**Heavy cached:** 200M miss + 1.8B cache-hit + 100M output",
    "$95.40",
    "$190.80",
    "**$25.40**",
    "$94.20",
    "$114.00",
  ],
]

describe("chartSvgFor", () => {
  it("draws a chart for a table of compared numbers, in theme tokens", () => {
    const svg = chartSvgFor(header, rows)
    expect(svg).toContain("<svg")
    expect(svg).toContain("var(--c1)")
    expect(svg).toContain("$0.64")
    expect(svg).toContain("log scale")
  })

  it("draws nothing for a table of prose", () => {
    expect(
      chartSvgFor(
        ["Name", "Note"],
        [
          ["one", "first"],
          ["two", "second"],
        ],
      ),
    ).toBeUndefined()
  })
})

describe("sanitizeSvg", () => {
  const clean = (source: string) => {
    const element = sanitizeSvg(source)
    return element === undefined ? undefined : element.outerHTML
  }

  it("keeps drawing elements and presentation attributes", () => {
    const out = clean(
      '<svg viewBox="0 0 100 40" role="img" aria-label="Example"><circle cx="10" cy="10" r="4" fill="var(--c1)"/><text x="20" y="14" fill="currentColor">Hello</text></svg>',
    )
    expect(out).toContain("<circle")
    expect(out).toContain('fill="var(--c1)"')
    expect(out).toContain("Hello")
  })

  it("drops scripts, foreignObject, event handlers, styles, classes and outside links", () => {
    const out = clean(
      '<svg viewBox="0 0 10 10" onload="alert(1)"><script>alert(2)</script><foreignObject><div>x</div></foreignObject><path d="M0 0" onclick="alert(3)" style="position:fixed" class="app"/><image href="https://example.com/x.png"/><use href="https://example.com/y.svg#z"/><a href="javascript:alert(4)"><circle r="2"/></a><rect width="2" height="2" fill="url(https://example.com/p.svg#g)"/></svg>',
    )
    expect(out).toBeDefined()
    expect(out).not.toContain("script")
    expect(out).not.toContain("foreignObject")
    expect(out).not.toContain("onload")
    expect(out).not.toContain("onclick")
    expect(out).not.toContain("style")
    expect(out).not.toContain("class")
    expect(out).not.toContain("javascript:")
    expect(out).not.toContain("https://")
  })

  it("refuses text that is not a complete SVG document", () => {
    expect(isSvgSource("<svg><rect/></svg>")).toBe(true)
    expect(isSvgSource("not svg")).toBe(false)
    expect(sanitizeSvg("<svg><rect/>")).toBeUndefined()
  })

  it("keeps a fence with nothing safe left as code", () => {
    expect(
      isSvgSource('<svg viewBox="0 0 10 10"><foreignObject><div>x</div></foreignObject></svg>'),
    ).toBe(false)
    expect(isSvgSource('<svg viewBox="0 0 10 10"><script>alert(1)</script></svg>')).toBe(false)
  })
})
