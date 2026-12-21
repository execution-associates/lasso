import assert from "node:assert/strict"
import type { System } from "./system.ts"

interface OnlyYouScroll {
  readonly count: number
  readonly scrollHeight: number
  readonly clientHeight: number
  readonly overflowY: string
  readonly maxHeight: string
  readonly maxScroll: number
  readonly lastVisible: boolean
}

export async function run(s: System) {
  const { page } = s
  const panel = '[aria-label="Only you"]'
  const add = (title: string) => s.tool("add_task", { text: title, me: true, starred: true })
  const measure = (): Promise<OnlyYouScroll> =>
    page.$eval(panel, (section): OnlyYouScroll => {
      const list = section.querySelector("ul")!
      const max = list.scrollHeight - list.clientHeight
      list.scrollTop = max
      const last = list.lastElementChild!.getBoundingClientRect()
      const box = list.getBoundingClientRect()
      const style = getComputedStyle(list)
      return {
        count: list.children.length,
        scrollHeight: list.scrollHeight,
        clientHeight: list.clientHeight,
        overflowY: style.overflowY,
        maxHeight: style.maxHeight,
        maxScroll: max,
        lastVisible: last.bottom <= box.bottom + 1,
      }
    })

  await add("Only you one")
  await add("Only you two")
  await page.reload()
  await page.waitForSelector(panel)
  const short = await measure()
  assert.equal(short.count, 2)
  assert.equal(short.overflowY, "visible")
  assert.equal(short.maxScroll, 0)

  for (let n = 3; n <= 10; n++) await add(`Only you ${n}`)
  await page.reload()
  await page.waitForSelector(`${panel} ul li:nth-child(10)`)
  const long = await measure()
  assert.equal(long.count, 10)
  assert.equal(long.overflowY, "auto")
  assert.ok(long.maxScroll > 0, `expected the list to scroll: ${JSON.stringify(long)}`)
  assert.ok(long.lastVisible, "the last row is reachable at the end of the scroll")
  assert.ok(
    long.clientHeight <= 8 * 30 + 8,
    `the scroll area fits eight rows and its padding: ${JSON.stringify(long)}`,
  )
}
