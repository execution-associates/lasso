// @vitest-environment happy-dom
import { describe, expect, it } from "vitest"
import { chatAnchor } from "./Chat.ts"

/** Rows stacked in a scroller with no layout engine: each row's top comes from the heights above it. */
const setup = () => {
  const scroller = document.createElement("div")
  const stream = document.createElement("div")
  scroller.append(stream)
  document.body.append(scroller)
  const heights = new Map<Element, number>()
  const add = (height: number, first = false) => {
    const row = document.createElement("section")
    heights.set(row, height)
    if (first) stream.prepend(row)
    else stream.append(row)
    return row
  }
  // The view's top is at 0 in the page; scrollTop moves the content up.
  let scrollTop = -500
  Object.defineProperty(scroller, "scrollTop", {
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value
    },
  })
  const offset = () => 2000 + scrollTop
  Object.defineProperty(scroller, "scrollHeight", {
    get: () => [...stream.children].reduce((sum, row) => sum + (heights.get(row) ?? 0), 0),
  })
  scroller.getBoundingClientRect = () => ({ top: 0, bottom: 600 }) as DOMRect
  const topOf = (row: Element) => {
    let y = -offset()
    for (const one of stream.children) {
      if (one === row) break
      y += heights.get(one) ?? 0
    }
    return y
  }
  const rect = (row: Element) =>
    ({ top: topOf(row), bottom: topOf(row) + (heights.get(row) ?? 0) }) as DOMRect
  const watch = (row: Element) => {
    row.getBoundingClientRect = () => rect(row)
  }
  return { scroller, stream, add, watch, rect, scroll: () => scrollTop }
}

describe("a chat's anchor", () => {
  it("keeps the row at the view's top where it was when a page is added above it", () => {
    const view = setup()
    const rows = Array.from({ length: 30 }, () => view.add(100))
    for (const row of rows) view.watch(row)
    const { mark, hold } = chatAnchor(view.scroller, view.stream)
    mark()
    const looking = rows.find((row) => view.rect(row).bottom > 1)!
    const before = view.rect(looking).top
    // An earlier page: eight rows above everything.
    for (let at = 0; at < 8; at++) view.watch(view.add(100, true))
    hold()
    expect(view.rect(looking).top).toBe(before)
  })

  it("keeps a scroll under way when a page arrives before its scroll event", () => {
    const view = setup()
    const rows = Array.from({ length: 30 }, () => view.add(100))
    for (const row of rows) view.watch(row)
    const { mark, hold } = chatAnchor(view.scroller, view.stream)
    mark()
    const looking = rows.find((row) => view.rect(row).bottom > 1)!
    const before = view.rect(looking).top
    // The reader scrolls on by 80px; the page lands before the scroll event does.
    view.scroller.scrollTop = -420
    for (let at = 0; at < 8; at++) view.watch(view.add(100, true))
    hold()
    expect(view.rect(looking).top).toBe(before - 80)
  })

  it("leaves a scroll under way alone when nothing was added", () => {
    const view = setup()
    const rows = Array.from({ length: 30 }, () => view.add(100))
    for (const row of rows) view.watch(row)
    const { mark, hold } = chatAnchor(view.scroller, view.stream)
    mark()
    // Scrolled on by 80px with no scroll event yet, then the DOM changes in place.
    view.scroller.scrollTop = -420
    hold()
    expect(view.scroll()).toBe(-420)
  })

  it("leaves a reader at the bottom to follow the newest", () => {
    const view = setup()
    const rows = Array.from({ length: 30 }, () => view.add(100))
    for (const row of rows) view.watch(row)
    view.scroller.scrollTop = 0
    const { mark, hold } = chatAnchor(view.scroller, view.stream)
    mark()
    view.watch(view.add(100, true))
    hold()
    expect(view.scroll()).toBe(0)
  })

  it("brings a reader at the bottom back to it when the browser lets a page above move them", () => {
    const view = setup()
    const rows = Array.from({ length: 30 }, () => view.add(100))
    for (const row of rows) view.watch(row)
    view.scroller.scrollTop = 0
    const { mark, hold } = chatAnchor(view.scroller, view.stream)
    mark()
    // WebKit keeps the distance from the top: eight rows above leave the view 800px up.
    for (let at = 0; at < 8; at++) view.watch(view.add(100, true))
    view.scroller.scrollTop = -800
    hold()
    expect(view.scroll()).toBe(0)
  })

  it("leaves a reader at the bottom where they are when nothing grew", () => {
    const view = setup()
    const rows = Array.from({ length: 30 }, () => view.add(100))
    for (const row of rows) view.watch(row)
    view.scroller.scrollTop = 0
    const { mark, hold } = chatAnchor(view.scroller, view.stream)
    mark()
    // Scrolling up from the bottom, no scroll event yet, while a row changes in place.
    view.scroller.scrollTop = -120
    hold()
    expect(view.scroll()).toBe(-120)
  })
})
