// A page left open across a deploy keeps running the build it loaded: a phone's
// home-screen app above all, which iOS keeps alive for hours and never
// reloads. So when the page comes back into view, it asks for throne's page
// again and compares the build that page names (its hashed entry script) with
// its own; a newer one is loaded at once, unless something is being typed.

/** The entry script a page names, e.g. /assets/index-Ab12Cd.js. */
export const entryOf = (html: string): string | null =>
  /<script[^>]+type="module"[^>]+src="([^"]+)"/.exec(html)?.[1] ??
  /<script[^>]+src="([^"]+)"[^>]+type="module"/.exec(html)?.[1] ??
  null

/** Whether reloading would lose nothing: no field holds text. */
const idle = (): boolean =>
  [...document.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>("textarea, input")].every(
    (field) =>
      field.type === "hidden" ||
      field.type === "checkbox" ||
      field.type === "radio" ||
      field.classList.contains("xterm-helper-textarea") ||
      field.value.trim() === "",
  )

/** At most one check a minute. */
const EVERY_MS = 60_000

/** Reloads onto a newer build when the page comes back into view; call once as the app starts. */
export const followDeploys = (): void => {
  const own = document.querySelector<HTMLScriptElement>('script[type="module"][src]')
  const mine = own?.getAttribute("src") ?? null
  // The dev server serves its source, not a build: nothing to follow.
  if (mine === null || !mine.startsWith("/assets/")) return
  let last = 0
  const check = async () => {
    if (document.visibilityState !== "visible" || Date.now() - last < EVERY_MS) return
    last = Date.now()
    try {
      const response = await fetch("/", { cache: "no-store", credentials: "same-origin" })
      if (!response.ok) return
      const theirs = entryOf(await response.text())
      if (theirs !== null && theirs !== mine && idle()) window.location.reload()
    } catch {
      // Offline or throne restarting: the next return looks again.
    }
  }
  document.addEventListener("visibilitychange", () => void check())
  window.addEventListener("pageshow", () => void check())
}
