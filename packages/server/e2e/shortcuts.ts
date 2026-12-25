import { expect } from "bun:test"
import type { System } from "./system.ts"

/** Ctrl+E is left to text fields; a key chosen in Settings works, and stays after a reload. */
export async function run(s: System) {
  const { base, page } = s
  await page.goto(`${base}/settings/appearance/shortcuts`)
  await page.click('button[aria-label="Change New task"]')
  await page.waitForSelector('button[aria-label="Cancel New task"]')
  // The button is drawn a moment before the keys are listened for.
  await Bun.sleep(250)
  await page.keyboard.down("Control")
  await page.keyboard.down("Shift")
  await page.keyboard.press("E")
  await page.keyboard.up("Shift")
  await page.keyboard.up("Control")
  await page.waitForSelector('button[aria-label="Reset New task"]')
  // Kept by throne, not only drawn.
  let keys: unknown
  for (let tries = 0; tries < 50; tries++) {
    keys = (await s.api<{ appearance: { keys?: unknown } }>("appearance")).appearance.keys
    if (keys !== undefined) break
    await Bun.sleep(100)
  }
  expect(keys).toEqual({ "new-task": "mod+shift+e" })

  await page.reload()
  await page.waitForSelector('button[aria-label="Reset New task"]')
  await Bun.sleep(250)
  // Had Ctrl+E opened the box, the chosen key would close it again.
  await page.keyboard.down("Control")
  await page.keyboard.press("e")
  await page.keyboard.down("Shift")
  await page.keyboard.press("E")
  await page.keyboard.up("Shift")
  await page.keyboard.up("Control")
  await page.waitForSelector(".plan-capture")
}
