// The browser's chrome in the person's theme from the first byte: a phone's
// status bar (throne on an iPhone's Home Screen reads the page as it loads,
// before the app runs), the page's ground behind the app. throne keeps the
// appearance (`appearance` in kv), so the served index.html carries the
// colours of the theme each scheme shows; the app then follows every change.
import type { Db } from "@throne/chat-server/pg"

/** The built-in themes' grounds (the UI's domain/themes.ts `ui.panelBg`). */
const builtIn: Readonly<Record<string, string>> = {
  "execution-associates": "#15101d",
  ocai: "#edd0a1",
}

const hex = (value: unknown): string | undefined =>
  typeof value === "string" && /^#[0-9a-fA-F]{3,8}$/.test(value) ? value : undefined

/** The ground of the theme each scheme shows, per the kept appearance. */
export async function chromeColours(store: Db): Promise<{ light: string; dark: string }> {
  let appearance: { mode?: unknown; light?: unknown; dark?: unknown } = {}
  let themes: ReadonlyArray<{ id?: unknown; ui?: { panelBg?: unknown } }> = []
  try {
    const row = await store.get<{ value: string }>(
      "SELECT value FROM kv WHERE key = ?",
      "appearance",
    )
    if (row) {
      const parsed = JSON.parse(row.value) as {
        appearance?: typeof appearance
        themes?: typeof themes
      }
      appearance = parsed.appearance ?? {}
      themes = Array.isArray(parsed.themes) ? parsed.themes : []
    }
  } catch {
    // An unreadable record reads as the defaults.
  }
  const ground = (id: unknown, fallback: string) =>
    (typeof id === "string" &&
      (builtIn[id] ?? hex(themes.find((theme) => theme.id === id)?.ui?.panelBg))) ||
    fallback
  const light = ground(appearance.light, builtIn.ocai!)
  const dark = ground(appearance.dark, builtIn["execution-associates"]!)
  if (appearance.mode === "light") return { light, dark: light }
  if (appearance.mode === "dark") return { light: dark, dark }
  return { light, dark }
}

/** index.html with the theme's colours in its head. */
export function withChrome(html: string, colours: { light: string; dark: string }): string {
  const head = [
    `<meta name="theme-color" media="(prefers-color-scheme: light)" content="${colours.light}" />`,
    `<meta name="theme-color" media="(prefers-color-scheme: dark)" content="${colours.dark}" />`,
    `<style>html{background:${colours.light}}@media (prefers-color-scheme: dark){html{background:${colours.dark}}}</style>`,
  ].join("")
  return html.replace("</head>", `${head}</head>`)
}
