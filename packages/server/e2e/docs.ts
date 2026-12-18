import assert from "node:assert/strict"
import type { Page } from "puppeteer-core"
import type { System } from "./system.ts"

interface DocRead {
  title: string
  text: string
}

function waitForText(page: Page, ...parts: string[]) {
  return page.waitForFunction(
    (expected) => {
      const text = document.querySelector('[aria-label="Document body"]')?.textContent
      return expected.every((part) => text?.includes(part))
    },
    {},
    parts,
  )
}

export async function run(s: System): Promise<void> {
  const title = "Harbor survey — two tabs"
  const heading = "Tide log"
  const first = "Low tide at 06:40 on the north ridge; the water was clear."
  const second = "Second tab: the tide chart agrees with the reading."

  const tab1 = s.page
  await tab1.goto(`${s.base}/library`, { waitUntil: "domcontentloaded" })
  await tab1.waitForSelector('button[aria-label="New doc"]')
  await tab1.click('button[aria-label="New doc"]')

  await tab1.waitForFunction(() => /^\/library\/[^/]+$/.test(location.pathname))
  const id = decodeURIComponent(new URL(tab1.url()).pathname.split("/").pop() ?? "")
  assert.ok(id !== "" && id !== "library", `document route has an id: ${tab1.url()}`)
  const docUrl = tab1.url()
  const path = `docs/${encodeURIComponent(id)}`

  await tab1.waitForSelector('[aria-label="Document title"]')
  await tab1.waitForSelector('[aria-label="Document body"][contenteditable="true"]')

  // Name the document through the paper title, which saves with Enter.
  await tab1.click('[aria-label="Document title"]')
  await tab1.keyboard.down("Control")
  await tab1.keyboard.press("A")
  await tab1.keyboard.up("Control")
  let renames = 0
  tab1.on("request", (request) => {
    if (request.url() === `${s.base}/api/${path}` && request.method() === "PATCH") renames++
  })
  await tab1.keyboard.type(`  ${title}  `)
  await tab1.keyboard.press("Enter")
  await tab1.waitForSelector('[aria-label="Document body"]:focus')

  await s.until(async () => {
    const got = await s.api<{ doc: DocRead }>(path)
    return got.doc.title === title ? got.doc : undefined
  }, "document title saved")

  // Independent browser sessions: no shared local state or HTTP/1 connection
  // pool (each client has several permanent event streams).
  const peer = await s.browser.createBrowserContext()
  try {
    const tab2 = await peer.newPage()
    tab2.setDefaultTimeout(8000)
    await tab2.goto(docUrl, { waitUntil: "domcontentloaded" })
    await tab2.waitForSelector('[aria-label="Document body"][contenteditable="true"]')

    // Both open tabs see each other in the header's presence line.
    await tab1.waitForFunction(() => /^with \S/m.test(document.body.innerText))

    // Tab one writes a structured heading and a paragraph.
    await tab1.click('[aria-label="Document body"]')
    await tab1.keyboard.type(`## ${heading}`)
    await tab1.keyboard.press("Enter")
    await tab1.keyboard.type(first)
    await waitForText(tab2, first)
    assert.ok(
      await tab2.$eval(
        '[aria-label="Document body"]',
        (element) => element.querySelector("h2")?.textContent === "Tide log",
      ),
      "heading formatting is shared with the second tab",
    )

    // Tab two appends its own paragraph, and tab one receives it live.
    await tab2.click('[aria-label="Document body"]')
    await tab2.keyboard.down("Control")
    await tab2.keyboard.press("End")
    await tab2.keyboard.up("Control")
    await tab2.keyboard.press("Enter")
    await tab2.keyboard.type(second)
    await waitForText(tab1, second)

    // The server has the complete Markdown and title.
    const saved = await s.until(async () => {
      const got = await s.api<{ doc: DocRead }>(path)
      return got.doc.text.includes(heading) &&
        got.doc.text.includes(first) &&
        got.doc.text.includes(second)
        ? got.doc
        : undefined
    }, "saved document text")
    assert.equal(saved.title, title)
    assert.equal(renames, 1, "Enter followed by blur must not save twice")
    assert.match(saved.text, /## Tide log/)

    const listed = await s.api<{ docs: Array<{ id: string; title: string }> }>("docs")
    assert.ok(
      listed.docs.some((doc) => doc.id === id && doc.title === title),
      "document is listed with its title",
    )

    // A fresh reload shows the saved title, structure and both tabs' text.
    await tab2.reload({ waitUntil: "domcontentloaded" })
    await tab2.waitForSelector('[aria-label="Document body"][contenteditable="true"]')
    await waitForText(tab2, first, second)
    assert.equal(
      await tab2.$eval('input[aria-label="Document title"]', (input) => input.value),
      title,
    )
    assert.equal(
      await tab2.$eval(
        '[aria-label="Document body"]',
        (element) => element.querySelector("h2")?.textContent ?? "",
      ),
      heading,
    )
  } finally {
    await peer.close()
  }
}
