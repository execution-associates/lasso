/** A frame can name an event, but only the shell knows which page sent it. */
export interface FramePage {
  readonly page: string
  readonly id: string
  readonly title: string
  readonly url: string
}

export const pageUrl = (page: string, id: string): string =>
  `/api/pages/${encodeURIComponent(page)}/${encodeURIComponent(id)}`

const encoder = new TextEncoder()
const frames = new Map<HTMLIFrameElement, FramePage>()

// An address keeps its own origin. A file's sandbox has an opaque origin,
// so the browser only accepts "*" as a target for that particular window.
const target = (args: FramePage) => (args.url.startsWith("/") ? "*" : new URL(args.url).origin)

export function listenToPage(
  frame: HTMLIFrameElement,
  args: FramePage,
  emit: (body: string) => void,
) {
  frames.set(frame, args)
  const receive = (event: MessageEvent) => {
    const source = frame.contentWindow
    if (!source || event.source !== source || event.data?.lasso !== 1) return
    const origin = target(args)
    if (origin !== "*" && origin !== event.origin) return
    const { type, name, data } = event.data
    if (type === "ready") {
      source.postMessage(
        {
          lasso: 1,
          type: "hello",
          viewer: { role: "owner" },
          page: { id: args.id, title: args.title },
        },
        origin,
      )
    } else if (type === "event" && typeof name === "string") {
      try {
        const body = JSON.stringify({ name, data })
        // Match the store's data budget and leave room for the envelope.
        if (body.length > 9 * 1024 || encoder.encode(body).length > 9 * 1024) return
        if (encoder.encode(JSON.stringify(data ?? null)).length <= 8 * 1024) emit(body)
      } catch {
        // postMessage also carries cyclic values and BigInt. The API takes JSON.
      }
    }
  }
  window.addEventListener("message", receive)
  return () => {
    window.removeEventListener("message", receive)
    frames.delete(frame)
  }
}

export function sendToPage(page: string, id: string, data: unknown) {
  let count = 0
  for (const [frame, args] of frames) {
    if (
      args.page !== page ||
      args.id !== id ||
      !frame.contentWindow ||
      frame.hidden ||
      !frame.hasAttribute("src")
    )
      continue
    frame.contentWindow.postMessage({ lasso: 1, type: "message", data }, target(args))
    count++
  }
  return count
}
