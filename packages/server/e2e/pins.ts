import assert from "node:assert/strict"
import { mkdir } from "node:fs/promises"
import { chooseMenu, type System } from "./system.ts"

type Pins = { pins: string[] }

export async function run(s: System) {
  const { page, base } = s
  for (const name of ["dee", "ada", "cy", "bea"]) {
    const folder = `${s.home}/bots/${name}`
    await mkdir(folder)
    await s.tool("create_bot", { name, folder, autostart: false })
  }
  const names = async () =>
    (await s.api<{ bots: { name: string }[] }>("bots")).bots.map((bot) => bot.name)
  const order = ["ada", "bea", "cy", "dee"]
  assert.deepEqual(await names(), order)
  await page.reload()
  const rows = (section: string) =>
    page.$$eval(`[aria-label="${section}"] a[title]`, (links) =>
      links.map((link) => link.getAttribute("title")),
    )
  await page.waitForSelector('[aria-label="Bots"] a[title="cy"]')
  assert.deepEqual(await rows("Bots"), order)
  await chooseMenu(page, 'button[aria-label="More for cy"]', "Pin")
  await page.waitForSelector('[aria-label="Pinned"] a[title="cy"]')
  assert.deepEqual(await rows("Bots"), ["ada", "bea", "dee"])
  assert.equal(await page.$('[aria-label="Bots"] .row-grip'), null)
  assert.equal(await page.$('[aria-label="Bots"] [aria-keyshortcuts*="Alt+ArrowUp"]'), null)
  await s.until(
    async () => (await s.api<Pins>("pins")).pins.includes("bot:cy"),
    "pin saved by Chrome",
  )
  await s.tool("pin_bot", { name: "ada", pinned: true })
  assert.deepEqual((await s.api<Pins>("pins")).pins, ["bot:cy", "bot:ada"])

  for (const [path, method, body] of [
    ["bot-order", "PUT", { names: ["cy"] }],
    ["pins/bot", "POST", { name: "ghost", pinned: true }],
    ["pins", "POST", { terminal: "bot:dee", pinned: true }],
  ] as const) {
    const response = await fetch(`${base}/api/${path}`, { method, body: JSON.stringify(body) })
    assert.equal(response.status, 404, path)
  }
  // Unknown pins are skipped, and omitted pins stay at the end.
  const moved = await s.api<Pins>("pins", { pins: ["bot:ada", "bot:ghost"] }, "PUT")
  assert.deepEqual(moved.pins, ["bot:ada", "bot:cy"])
  await s.tool("reorder_pins", { pins: ["bot:cy", "bot:ada"] })
  assert.deepEqual((await s.api<Pins>("pins")).pins, ["bot:cy", "bot:ada"])
  assert.deepEqual(await names(), order)
  await page.reload()
  await page.waitForSelector('[aria-label="Pinned"] a[title="ada"]')
  assert.deepEqual(await rows("Pinned"), ["cy", "ada"])
  await s.api("bots/cy", undefined, "DELETE")
  assert.deepEqual((await s.api<Pins>("pins/bot", { name: "bea", pinned: true })).pins, [
    "bot:ada",
    "bot:bea",
  ])
  assert.deepEqual((await s.api<Pins>("pins/bot", { name: "ada", pinned: false })).pins, [
    "bot:bea",
  ])
}
