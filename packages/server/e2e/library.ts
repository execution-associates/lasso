import assert from "node:assert/strict"
import { expect } from "bun:test"
import { chooseMenu, type System } from "./system.ts"

interface Paper {
  id: string
  title: string
  text: string
  revision: number
  archived: boolean
}

const actions = (title: string) => `button[aria-label="Actions for ${title}"]`

export async function run(s: System) {
  const { base, page } = s
  const made = await fetch(`${base}/api/docs`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-lasso-terminal": "t33" },
    body: JSON.stringify({ kind: "doc", title: "Winter plan", text: "Sunny" }),
  })
  assert.equal(made.status, 201)
  const { doc } = (await made.json()) as { doc: Paper }
  expect(doc).toMatchObject({
    agent: "t33",
    createdBy: "owner/agent:t33",
    level: "manage",
    text: "Sunny",
  })
  const path = `docs/${doc.id}`
  const link = `a[href="/library/${doc.id}"]`
  const read = async () => (await s.api<{ doc: Paper }>(path)).doc
  const list = async (query = "") => (await s.api<{ docs: Paper[] }>(`docs${query}`)).docs
  const shown = (text: string) =>
    page.waitForFunction((needle) => document.body.innerText.includes(needle), {}, text)
  const other = await s.tool<{ doc: Paper }>("create_doc", { title: "Summer plan", text: "Sunny" })
  await page.goto(`${base}/library`)
  await page.waitForSelector(`.docs-grid ${link}`)
  await page.click(".docs-search-open")
  await page.waitForSelector(".docs-search:focus")
  await page.keyboard.type("SUNNY win")
  await page.waitForSelector(`a[href="/library/${other.doc.id}"]`, { hidden: true })
  await page.waitForSelector(link)
  expect(await list("?query=SUNNY+win")).toMatchObject([{ id: doc.id, excerpt: "Sunny" }])
  assert.deepEqual(await list("?query=rain+win"), [])
  await page.keyboard.press("Escape")
  await page.click('[aria-label="Show as a list"]')
  await page.waitForSelector(`.docs-list ${link}`)
  const diag = () =>
    page.evaluate(() =>
      JSON.stringify({
        layout: localStorage.getItem("lasso.docs.layout"),
        keys: Object.keys(localStorage),
        list: !!document.querySelector(".docs-list"),
        grid: !!document.querySelector(".docs-grid"),
        href: location.href,
      }),
    )
  console.error("DIAG library before reload", await diag())
  await Bun.sleep(500)
  console.error("DIAG library before reload +500ms", await diag())
  await page.reload()
  console.error("DIAG library after reload", await diag())
  await Bun.sleep(2000)
  console.error("DIAG library after reload +2s", await diag())
  await page.waitForSelector(`.docs-list ${link}`)
  await chooseMenu(page, actions(doc.title), "Rename…")
  await shown("Rename Winter plan")
  await page.focus(".docs-rename-input")
  await page.keyboard.down("Control")
  await page.keyboard.press("a")
  await page.keyboard.up("Control")
  await page.keyboard.type("Winter forecast")
  await page.keyboard.press("Enter")
  await page.waitForSelector(actions("Winter forecast"))
  assert.equal((await read()).title, "Winter forecast")
  await page.click('[aria-label="Show as cards"]')
  await page.waitForSelector(`.docs-grid ${link}`)
  await page.click(link)
  await page.waitForSelector('[aria-label="Document body"]')
  const more = 'button[aria-label="More for this doc"]'
  await chooseMenu(page, more, "Archive")
  await shown("This doc is archived. Unarchive it from More.")
  assert.equal((await read()).archived, true)
  assert.deepEqual(
    (await list()).map((one) => one.id),
    [other.doc.id],
  )
  assert.deepEqual(
    (await list("?archived=true")).map((one) => one.id),
    [doc.id],
  )

  // Archiving removes the card, not the ability to edit or recover a revision.
  const changed = await s.api<{ doc: Paper }>(
    path,
    { text: "Cloudy", revision: doc.revision },
    "PATCH",
  )
  assert.equal(changed.doc.text, "Cloudy")
  await page.goto(`${base}/library`)
  await page.waitForSelector(".docs-tab-archived")
  await page.click(".docs-tab-archived")
  await page.waitForSelector(link)
  assert.equal(await page.$(`a[href="/library/${other.doc.id}"]`), null)
  await chooseMenu(page, actions("Winter forecast"), "Unarchive")
  await shown("No archived docs.")
  assert.equal((await read()).archived, false)
  const history = await s.api<{ snapshots: { revision: number }[] }>(`${path}/history`)
  assert.equal(history.snapshots[0]?.revision, doc.revision)
  expect((await s.api<{ doc: Paper }>(`${path}?at=1`)).doc).toMatchObject({
    text: "Sunny",
    revision: doc.revision,
    currentRevision: doc.revision + 1,
  })
  const restored = await s.tool<{ doc: Paper }>("restore_doc", { id: doc.id, at: 1 })
  assert.equal(restored.doc.text, "Sunny")
  await page.click(".docs-tab-all")
  await page.waitForSelector(link)
  await chooseMenu(page, actions("Winter forecast"), "Delete…")
  await shown("Delete Winter forecast?")
  assert.equal((await read()).text, "Sunny", "opening the dialog must not delete the document")
  await page.click(".docs-delete-confirm")
  await page.waitForSelector(link, { hidden: true })
  assert.equal((await fetch(`${base}/api/${path}`)).status, 404)
}
