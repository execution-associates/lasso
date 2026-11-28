import type { Router } from "@effect/ui"

/**
 * A Router `History` kept in the URL's fragment that also works where the
 * History API does not: a sandboxed `srcdoc` frame, as an artifact host may
 * use, refuses `pushState` for any URL (its base is the parent's). There it
 * falls back to assigning `location.hash`, which such a frame allows, and
 * reads every change back from `hashchange` and `popstate`.
 *
 * Links to `#/…` are taken over too, so a click never resolves against a
 * parent's URL. The real app needs none of this: it uses `BrowserRouter.layer`.
 */
export const hashHistory = (window: Window): Router.History => {
  const location = window.location
  const history = window.history
  const current = () => (location.hash === "" ? "#/" : location.hash)
  /** The fragment the Router last wrote or was told about; an event for it is our own echo. */
  let known = current()
  const write = (url: string, state: unknown, how: "pushState" | "replaceState") => {
    known = url
    try {
      history[how](state, "", url)
    } catch {
      if (current() !== url) location.hash = url.slice(1)
    }
  }
  return {
    current: () => ({ url: current(), state: safeState(history) }),
    push: (url, state) => write(url, state, "pushState"),
    replace: (url, state) => write(url, state, "replaceState"),
    go: (delta) => history.go(delta),
    load: (href) => {
      if (href.startsWith("#")) location.hash = href.slice(1)
      else window.open(href, "_blank", "noopener")
    },
    listen: (popped) => {
      const changed = () => {
        const url = current()
        if (url === known) return
        known = url
        popped(url, safeState(history))
      }
      const click = (event: MouseEvent) => {
        if (event.defaultPrevented || event.button !== 0) return
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        const anchor = (event.target as Element | null)?.closest?.("a[href^='#/']")
        if (!anchor || anchor.getAttribute("target") === "_blank") return
        event.preventDefault()
        const href = anchor.getAttribute("href") ?? "#/"
        if (href !== current()) location.hash = href.slice(1)
      }
      window.addEventListener("hashchange", changed)
      window.addEventListener("popstate", changed)
      window.document.addEventListener("click", click)
      return () => {
        window.removeEventListener("hashchange", changed)
        window.removeEventListener("popstate", changed)
        window.document.removeEventListener("click", click)
      }
    },
  }
}

const safeState = (history: History): unknown => {
  try {
    return history.state
  } catch {
    return null
  }
}
