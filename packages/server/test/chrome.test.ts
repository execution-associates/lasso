import { afterAll, expect, test } from "bun:test"
import { chromeColours, withChrome } from "../src/chrome.ts"
import { memoryStore } from "../src/store.ts"

const store = await memoryStore()
afterAll(() => store.close())

const db = async (value?: unknown) => {
  await store.run("DELETE FROM kv WHERE key = 'appearance'")
  if (value !== undefined)
    await store.run("INSERT INTO kv (key, value) VALUES ('appearance', ?)", JSON.stringify(value))
  return store
}

test("with nothing kept, each scheme shows its default theme's ground", async () => {
  expect(await chromeColours(await db())).toEqual({ light: "#edd0a1", dark: "#15101d" })
})

test("a fixed mode shows its theme for both schemes, and a person's own theme is read", async () => {
  const mine = { id: "sea", ui: { panelBg: "#123456" } }
  expect(
    await chromeColours(
      await db({ appearance: { mode: "light", light: "sea", dark: "ocai" }, themes: [mine] }),
    ),
  ).toEqual({ light: "#123456", dark: "#123456" })
  expect(
    await chromeColours(await db({ appearance: { mode: "dark", light: "ocai", dark: "ocai" } })),
  ).toEqual({
    light: "#edd0a1",
    dark: "#edd0a1",
  })
})

test("the page's head gets a theme-color per scheme and the ground", () => {
  const html = withChrome("<html><head><title>x</title></head></html>", {
    light: "#edd0a1",
    dark: "#1b0a2c",
  })
  expect(html).toContain('media="(prefers-color-scheme: light)" content="#edd0a1"')
  expect(html).toContain('media="(prefers-color-scheme: dark)" content="#1b0a2c"')
  expect(html).toContain("html{background:#edd0a1}")
})
