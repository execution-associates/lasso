import { expect } from "bun:test"
import type { System } from "./system.ts"

/** Each built-in theme's own backdrop moves until it is switched off, and stays off after a reload. */
async function backdrop({ base, page, api }: System) {
  const playing = () =>
    page.waitForFunction(() => {
      const video = document.querySelector<HTMLVideoElement>(".moving-backdrop[data-playing] video")
      return video !== null && !video.paused && video.currentTime > 0
    })
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }])
  await page.goto(`${base}/settings/appearance/background`)
  await page.waitForSelector('.moving-backdrop video[src$="/06-laguna-cliffs.mp4"]')
  await playing()
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }])
  await page.waitForSelector('.moving-backdrop video[src$="/01-golden-hour.mp4"]')
  await playing()

  // A phone on its side holds still.
  const size = page.viewport()
  await page.setViewport({ width: 852, height: 393 })
  await page.waitForFunction(
    () =>
      document.querySelector(".moving-backdrop[data-playing]") === null &&
      document.querySelector<HTMLVideoElement>(".moving-backdrop video")?.paused === true,
  )
  await page.setViewport(size)
  await playing()

  // Safari plays a video only from a server that answers ranges.
  const part = await fetch(`${base}/wallpapers/ocai/06-laguna-cliffs.mp4`, {
    headers: { range: "bytes=0-1" },
  })
  expect(part.status).toBe(206)
  expect((await part.arrayBuffer()).byteLength).toBe(2)

  await page.click(".motion-row label.switch")
  await page.waitForFunction(() => document.querySelector(".moving-backdrop") === null)
  for (let tries = 0; tries < 50; tries++) {
    if ((await api<{ appearance: { motion?: boolean } }>("appearance")).appearance.motion === false)
      break
    await Bun.sleep(100)
  }
  await page.reload()
  await page.waitForSelector(".motion-row .switch-input:not(:checked)")
  expect(await page.$(".moving-backdrop")).toBeNull()
}

/** Ctrl+E is left to text fields; a key chosen in Settings works, and stays after a reload. */
export async function run(s: System) {
  const { base, page } = s
  await backdrop(s)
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
