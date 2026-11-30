// A phone's on-screen keyboard and the fields typed into above it.
//
// iOS never shrinks the layout viewport for its keyboard: the page keeps its
// full height (100dvh included) and the keyboard covers its foot, where the
// composers and the tab bar are. Only window.visualViewport says how much is
// left. So the app is sized to the visual viewport (--vvh) and moved down by
// however far iOS has panned it (--vv-top), the composer then sits right above
// the keyboard; the tab bar steps aside while the keyboard is up
// (html.keyboard-up); and every multi-line field grows with its text, line by
// line, to a share of what is visible, then scrolls inside, caret in view.

/** The share of the visible height a growing field may take before it scrolls. */
const GROW_SHARE = 0.45

/** The fields that grow with their text: every textarea but the terminal's own. */
const growing = (node: EventTarget | null): node is HTMLTextAreaElement =>
  node instanceof HTMLTextAreaElement &&
  !node.classList.contains("xterm-helper-textarea") &&
  !node.hasAttribute("data-fixed-height")

/** Whether a focused element brings up a keyboard. */
const typing = (node: Element | null): boolean =>
  node instanceof HTMLTextAreaElement ||
  (node instanceof HTMLInputElement &&
    !["button", "checkbox", "radio", "range", "submit", "reset", "file", "color"].includes(
      node.type,
    )) ||
  (node instanceof HTMLElement && node.isContentEditable)

/** The keyboard (or anything else) takes more than this off the bottom: it is up. */
const KEYBOARD_MIN = 120

const visibleHeight = (): number => window.visualViewport?.height ?? window.innerHeight

/**
 * The page's full height at its current width: the tallest it has been. In
 * Safari the keyboard leaves innerHeight alone, but a home-screen app's web
 * view can shrink with it, and then innerHeight says nothing of the keyboard.
 */
let tallest = { width: 0, height: 0 }
const fullHeight = (): number => {
  const width = window.innerWidth
  if (width !== tallest.width) tallest = { width, height: 0 }
  tallest.height = Math.max(tallest.height, window.innerHeight)
  return tallest.height
}

/** Fits a field to its text, up to the cap; past it the field scrolls with the caret in view. */
export const fit = (field: HTMLTextAreaElement): void => {
  // A field resized by hand (resize-y) keeps the height it was given.
  if (field.dataset.sized === "hand") return
  const cap = Math.round(visibleHeight() * GROW_SHARE)
  const scrolled = field.scrollTop
  field.style.height = "auto"
  // The rows it was drawn with stay its least height (the prompt box's five).
  const least = field.offsetHeight
  const style = getComputedStyle(field)
  const border = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth)
  const want = Math.max(least, field.scrollHeight + border)
  const height = Math.min(want, Math.max(cap, least))
  field.style.height = `${height}px`
  const capped = want > height
  field.style.overflowY = capped ? "auto" : "hidden"
  // Setting the height lost the field's scroll; typing at the end follows the end.
  field.scrollTop =
    capped && document.activeElement === field && field.selectionEnd >= field.value.length - 1
      ? field.scrollHeight
      : scrolled
}

/** What each field was last fitted to: its text, the cap, its width. */
const fitted = new WeakMap<HTMLTextAreaElement, string>()

let raf = 0
/** Fits the fields whose text, width or cap changed since; the rest are left alone. */
const fitAll = (): void => {
  cancelAnimationFrame(raf)
  raf = requestAnimationFrame(() => {
    const cap = Math.round(visibleHeight() * GROW_SHARE)
    for (const field of document.querySelectorAll("textarea")) {
      if (!growing(field) || field.offsetParent === null) continue
      const now = `${cap}:${field.clientWidth}:${field.value}`
      if (fitted.get(field) === now) continue
      fitted.set(field, now)
      fit(field)
    }
  })
}

const root = document.documentElement

const follow = (): void => {
  const vv = window.visualViewport
  if (vv === null || vv === undefined) return
  root.style.setProperty("--vvh", `${Math.round(vv.height)}px`)
  // iOS pans the page up under its keyboard; the app follows the visible part.
  root.style.setProperty("--vv-top", `${Math.max(0, Math.round(vv.offsetTop))}px`)
  const up = fullHeight() - vv.height > KEYBOARD_MIN && typing(document.activeElement)
  root.classList.toggle("keyboard-up", up)
  fitAll()
  if (up) keepFocusedInView()
}

/** After the keyboard settles, the focused field is brought into the visible part. */
const keepFocusedInView = (): void => {
  const field = document.activeElement
  if (!(field instanceof HTMLElement) || !typing(field)) return
  requestAnimationFrame(() => field.scrollIntoView({ block: "nearest" }))
}

/** Watches the visual viewport and the page's fields; call once as the app starts. */
export const followKeyboard = (): void => {
  const vv = window.visualViewport
  if (vv !== null && vv !== undefined) {
    fullHeight()
    vv.addEventListener("resize", follow)
    vv.addEventListener("scroll", follow)
    follow()
  }
  document.addEventListener(
    "input",
    (event) => {
      if (!growing(event.target)) return
      fit(event.target)
      // Grown past the visible part's edge: the field is brought back into view.
      event.target.scrollIntoView({ block: "nearest" })
    },
    { capture: true },
  )
  document.addEventListener(
    "focusin",
    (event) => {
      if (growing(event.target)) fit(event.target)
      follow()
    },
    { capture: true },
  )
  document.addEventListener("focusout", () => requestAnimationFrame(follow), { capture: true })
  // A field resized by hand keeps its height from then on.
  document.addEventListener(
    "pointerdown",
    (event) => {
      const target = event.target
      if (!(target instanceof HTMLTextAreaElement) || !growing(target)) return
      const rect = target.getBoundingClientRect()
      // The resize grip is the field's bottom-right corner.
      if (event.clientX > rect.right - 16 && event.clientY > rect.bottom - 16) {
        target.dataset.sized = "hand"
      }
    },
    { capture: true },
  )
  // A field drawn with text already (a draft put back, a value set by the app)
  // and the app's own changes to a value (a send clears it) fit as they come.
  new MutationObserver(fitAll).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["rows", "class"],
  })
  window.addEventListener("resize", fitAll)
}
