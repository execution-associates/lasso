// Links in throne's page inside Claude. One to another page of throne's stays in
// the panel (the router follows it). Anything that opens a tab, downloads, or
// leaves throne goes to the person's browser through Claude, at throne's own
// address, where they are signed in.
import { openLink } from "./host.ts"

/** An address of the page's as throne's own page has it: `#/now` is `/now`. */
export const outside = (href: string, origin: string, here = window.location.href) => {
  const url = new URL(href, here)
  if (url.host !== new URL(here).host) return url.protocol.startsWith("http") ? url.href : ""
  if (origin === "") return ""
  return origin + (url.hash.startsWith("#/") ? url.hash.slice(1) : url.pathname + url.search)
}

export const followLinks = (origin: string): void => {
  const follow = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button > 1) return
    const anchor = (event.target as Element | null)?.closest?.("a[href]")
    if (!(anchor instanceof HTMLAnchorElement)) return
    const stays =
      new URL(anchor.href).host === window.location.host &&
      anchor.target.toLowerCase() !== "_blank" &&
      !anchor.hasAttribute("download") &&
      !(event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1)
    if (stays || anchor.href.startsWith("blob:")) return
    event.preventDefault()
    const url = outside(anchor.href, origin)
    if (url !== "") openLink(url)
  }
  document.addEventListener("click", follow)
  document.addEventListener("auxclick", follow)
  window.open = (url) => {
    const to =
      url === undefined || String(url) === "about:blank" ? "" : outside(String(url), origin)
    if (to !== "") openLink(to)
    return null
  }
}
