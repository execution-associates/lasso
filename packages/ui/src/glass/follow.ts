// Which surfaces are glass, kept true as the page changes. A view draws a
// glass canvas as the first child of a surface (ui/Glass.ts); this finds each
// one as it enters the page and gives its parent the glass (layer.ts), and
// takes it off again when the canvas leaves or liquid glass is switched off
// (Appearance: the app's root carries `data-glass` while it is on).
import { attachGlass, type GlassKind, looks } from "./layer.ts"

const isKind = (name: string | undefined): name is GlassKind => name !== undefined && name in looks

/** Follows the page from now on. Called once, as the app starts. */
export const followGlass = () => {
  const canvases = document.getElementsByClassName("glass")
  const worn = new Map<Element, () => void>()
  /** Canvases that could not be given glass (no WebGL2): not tried again. */
  const bare = new WeakSet<Element>()
  const sync = () => {
    const on = document.querySelector(".app")?.hasAttribute("data-glass") ?? false
    for (const [canvas, off] of worn) {
      if (on && canvas.isConnected) continue
      off()
      worn.delete(canvas)
    }
    if (!on) return
    for (const canvas of canvases) {
      if (!(canvas instanceof HTMLCanvasElement) || worn.has(canvas) || bare.has(canvas)) continue
      const kind = canvas.dataset.glass
      const off = attachGlass(canvas, looks[isKind(kind) ? kind : "panel"])
      if (off) worn.set(canvas, off)
      else bare.add(canvas)
    }
  }
  new MutationObserver(sync).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-glass"],
  })
  sync()
}
