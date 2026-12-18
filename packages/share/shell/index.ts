import { tooDeep } from "../depth.ts"
import {
  pageEventResult,
  postToPage,
  listenToPage,
  queuePageState,
} from "../../ui/src/agent/page-bridge.ts"
const form = document.querySelector("form")!,
  statusLine = document.querySelector<HTMLElement>('[role="status"], [data-confirm] p')!
form.addEventListener("submit", async (e) => {
  e.preventDefault()
  if (form.hasAttribute("data-confirm")) {
    try {
      const response = await fetch(location.href, { method: "POST", redirect: "manual" })
      if (response.type === "opaqueredirect") location.replace("./")
      else location.reload()
    } catch {
      statusLine.textContent = "Could not connect. Please try again."
    }
    return
  }
  const input = form.querySelector("input")!
  if (input.type === "url") {
    const link = new URL(input.value)
    const auth = new URL("_auth", location.href)
    const token = link.searchParams.get("t")
    if (link.origin === auth.origin && link.pathname === auth.pathname && token) {
      auth.searchParams.set("t", token)
      location.assign(auth)
    } else statusLine.textContent = "Paste the sign-in link from the invitation for this share."
    return
  }
  const email = input.value
  const button = form.querySelector("button")!
  if (button.disabled) return
  button.disabled = true
  statusLine.textContent = "Requesting a link…"
  try {
    const response = await fetch("_auth/request", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    })
    if (!response.ok) throw new Error()
    form.querySelector("h1")!.textContent = "Check your email"
    form.querySelector(".instructions")!.textContent =
      `If ${email} has access, open the link in your email and select Continue. Check spam if it’s missing.`
    input.value = ""
    input.type = "url"
    input.autocomplete = "off"
    input.removeAttribute("maxlength")
    form.querySelector("label span")!.textContent = "Or paste the emailed link here"
    button.textContent = "Open sign-in link"
    const retry = document.createElement("a")
    retry.href = "./"
    retry.textContent = "Try another address"
    statusLine.replaceChildren(retry)
  } catch {
    statusLine.textContent = "Could not request a link. Please try again."
  } finally {
    button.disabled = false
  }
})
let frame: HTMLIFrameElement | undefined, detach: (() => void) | undefined
function clear() {
  pending.length = 0
  queuedBytes = 0
  detach?.()
  frame?.remove()
  frame = undefined
}
let attempts = 0,
  current: WebSocket | undefined
let ready = false,
  queuedBytes = 0,
  dropped = 0
const pending: { text: string; expires: number; eventId?: string }[] = []
const inflight = new Set<string>()
function transmit(ws: WebSocket, text: string, eventId?: string) {
  ws.send(text)
  if (eventId) {
    inflight.add(eventId)
    setTimeout(() => inflight.delete(eventId), 15000)
  }
}
const send = (m: { type: string; id?: unknown; [key: string]: unknown }) => {
  const text = JSON.stringify(m)
  const eventId = m.type === "event" && typeof m.id === "string" ? m.id : undefined
  if (eventId && tooDeep(text))
    return pageEventResult(eventId, { accepted: false, reason: "too-large" })
  if (ready && current?.readyState === WebSocket.OPEN) {
    transmit(current, text, eventId)
    return
  }
  const size = new TextEncoder().encode(text).length
  if (pending.length >= 200 || queuedBytes + size > 1024 * 1024) {
    if (m.type === "state")
      postToPage(frame, {
        lasso: 1,
        type: "state.result",
        id: m.id,
        ok: false,
        error: "Reconnection queue is full.",
      })
    else {
      dropped++
      pageEventResult(eventId, null)
    }
    return
  }
  queuedBytes += size
  pending.push({
    text,
    ...(eventId ? { eventId } : {}),
    expires: m.type === "state" || eventId ? Date.now() + 15000 : Infinity,
  })
}
function connect() {
  const url = new URL("_ws", location.href)
  url.protocol = "wss:"
  const ws = new WebSocket(url)
  current = ws
  const loads = new Map<string, { key: string; scope: string; rev: number; by: string }>()
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data)
    if (m.type === "event.result") {
      if (inflight.delete(m.id)) pageEventResult(m.id, m)
      return
    }
    if (m.type === "state.change" && m.load) {
      const id = "load:" + crypto.randomUUID()
      loads.set(id, m)
      send({ lasso: 1, type: "state", op: "get", scope: m.scope, key: m.key, id })
      return
    }
    if (m.type === "state.result" && typeof m.id === "string" && m.id.startsWith("load:")) {
      const change = loads.get(m.id)
      loads.delete(m.id)
      if (change && m.ok && change.rev === m.rev)
        postToPage(frame, { ...change, load: false, value: m.value, lasso: 1 })
      return
    }
    if (m.type === "hello") {
      attempts = 0
      const src = `_p/${m.token}/index.html${m.device ? "?d=" + m.device : ""}`
      const reconnect = !ready
      ready = true
      statusLine.textContent = dropped ? `${dropped} events were dropped while reconnecting.` : ""
      dropped = 0
      if (frame?.getAttribute("src") === src) {
        for (const item of pending)
          if (item.expires > Date.now()) transmit(ws, item.text, item.eventId)
        pending.length = 0
        queuedBytes = 0
        if (reconnect)
          postToPage(frame, { lasso: 1, type: "state.change", scope: "shared", load: true })
        return
      }
      clear()
      form.hidden = true
      statusLine.textContent = ""
      document.title = m.page.title
      const next = document.createElement("iframe")
      frame = next
      next.title = m.page.title
      next.referrerPolicy = "no-referrer"
      next.sandbox.value =
        "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
      detach = listenToPage(
        next,
        { secret: m.secret, page: m.page.id, id: m.page.id, title: m.page.title, url: "/" + src },
        (body, id) => send({ type: "event", id, lasso: 1, ...JSON.parse(body) }),
        (request) => {
          void queuePageState(request.frame, async () =>
            send({ ...JSON.parse(request.body), id: request.requestId, type: "state", lasso: 1 }),
          )
        },
        m.viewer,
      )
      next.src = src
      document.body.append(next)
    } else if (["state.result", "state.change", "message"].includes(m.type))
      postToPage(frame, { ...m, lasso: 1 })
  })
  ws.addEventListener("close", (e) => {
    ready = false
    for (const id of inflight) pageEventResult(id, null)
    inflight.clear()
    if (e.code === 4004) {
      location.reload()
      return
    }
    if (e.code === 4001 || e.code === 4002) {
      clear()
      form.hidden = e.code !== 4001
      statusLine.textContent = e.code === 4001 ? "" : "Nothing here yet."
      return
    }
    statusLine.textContent = e.code === 4003 ? "Too many connections. Retrying…" : "Reconnecting…"
    setTimeout(connect, Math.min(30000, 500 * 2 ** attempts++) * (0.5 + Math.random() / 2))
  })
}
if (form.hidden) connect()
