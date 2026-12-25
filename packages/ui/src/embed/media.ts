// Pictures, sound and frames name throne's addresses in an attribute, which no
// `fetch` sees and the page's sandbox cannot load. So what the UI draws is
// watched: a picture's bytes come over the bridge and take the address's place, and
// a frame (a page an agent opened, a job's own UI, a PDF), which the sandbox
// allows none of, gives way to a link to throne itself.
import { openLink } from "./host.ts"

/** Kept for pictures drawn again: a chat's, a list's. */
const keptLimit = 200

const own = (src: string | null): string | undefined => {
  if (!src) return undefined
  const url = new URL(src, window.location.href)
  return url.host === window.location.host && url.pathname.startsWith("/api/")
    ? url.pathname + url.search
    : undefined
}

/** A background's own address, as BotPicture sets one. */
const backgroundOf = (style: string) => {
  const src = /url\(["']?([^"')]+)["']?\)/.exec(style)?.[1]
  return own(src ?? null)
}

export const followMedia = (link: (path?: string) => string): void => {
  const kept = new Map<string, Promise<string | undefined>>()
  const bytesOf = (path: string) => {
    // A file's address does not say when the file changed, so it is asked for each time.
    const keeps = !path.startsWith("/api/file/raw")
    const known = kept.get(path)
    if (known) return known
    const found = fetch(path)
      .then(async (answer) => (answer.ok ? URL.createObjectURL(await answer.blob()) : undefined))
      .catch(() => undefined)
    if (!keeps) return found
    kept.set(path, found)
    void found.then((url) => url ?? kept.delete(path))
    if (kept.size > keptLimit) {
      const [oldest, blob] = kept.entries().next().value!
      kept.delete(oldest)
      void blob.then((url) => url && URL.revokeObjectURL(url))
    }
    return found
  }

  const media = (node: HTMLImageElement | HTMLMediaElement) => {
    const path = own(node.getAttribute("src"))
    if (!path) return
    node.dataset.wanted = path
    // Nothing is asked of the sandbox's own address, whose failure is no news.
    node.removeAttribute("src")
    void bytesOf(path).then((url) => {
      if (node.dataset.wanted !== path) return
      delete node.dataset.wanted
      if (url) {
        node.setAttribute("src", url)
        // Not kept for another, and drawn once loaded: let its bytes go.
        if (node instanceof HTMLImageElement && !kept.has(path))
          node.addEventListener("load", () => URL.revokeObjectURL(url), { once: true })
      } else node.dispatchEvent(new Event("error"))
    })
  }

  const background = (node: HTMLElement) => {
    const path = backgroundOf(node.style.backgroundImage)
    if (!path) return
    void bytesOf(path).then((url) => {
      if (url && backgroundOf(node.style.backgroundImage) === path)
        node.style.backgroundImage = `url("${url}")`
    })
  }

  const frame = (node: HTMLIFrameElement) => {
    if (node.dataset.elsewhere !== undefined || !node.parentElement) return
    node.dataset.elsewhere = ""
    node.style.display = "none"
    const note = document.createElement("div")
    note.className = "claude-elsewhere flex flex-col items-start gap-3 p-4 text-13 text-muted"
    const words = document.createElement("p")
    words.textContent = "Claude can't show this page inside throne's panel."
    note.append(words)
    if (link() !== "") {
      const open = document.createElement("button")
      open.type = "button"
      open.className = "text-accent underline"
      open.textContent = "Open it in throne"
      open.addEventListener("click", () => openLink(link()))
      note.append(open)
    }
    node.after(note)
  }

  const look = (node: Element) => {
    if (node instanceof HTMLImageElement || node instanceof HTMLMediaElement) media(node)
    else if (node instanceof HTMLIFrameElement) frame(node)
    if (node instanceof HTMLElement && node.style.backgroundImage) background(node)
  }

  new MutationObserver((changes) => {
    for (const change of changes) {
      if (change.type === "attributes") look(change.target as Element)
      for (const node of change.addedNodes) {
        if (!(node instanceof Element)) continue
        look(node)
        for (const inside of node.querySelectorAll("img, video, audio, iframe, [style*='url(']"))
          look(inside)
      }
      for (const node of change.removedNodes)
        if (node instanceof HTMLIFrameElement && change.target instanceof Element)
          for (const note of change.target.querySelectorAll(":scope > .claude-elsewhere"))
            note.remove()
    }
  }).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["src", "style"],
  })
}
