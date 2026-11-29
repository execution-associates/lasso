import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { chromeColours, withChrome } from "../src/chrome.ts"

const db = (value?: unknown) => {
  const store = new Database(":memory:")
  store.run("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
  if (value !== undefined)
    store.run("INSERT INTO kv VALUES ('appearance', ?)", [JSON.stringify(value)])
  return store
}

test("with nothing kept, each scheme shows its default theme's ground", () => {
  expect(chromeColours(db())).toEqual({ light: "#edd0a1", dark: "#1b0a2c" })
})

test("a fixed mode shows its theme for both schemes, and a person's own theme is read", () => {
  const mine = { id: "sea", ui: { panelBg: "#123456" } }
  expect(
    chromeColours(
      db({ appearance: { mode: "light", light: "sea", dark: "ocai" }, themes: [mine] }),
    ),
  ).toEqual({ light: "#123456", dark: "#123456" })
  expect(chromeColours(db({ appearance: { mode: "dark", light: "ocai", dark: "ocai" } }))).toEqual({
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
