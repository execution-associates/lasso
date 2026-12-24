import { fromParsed, parseMarkdown, schema } from "@throne/docs"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import * as Y from "yjs"
import shell from "../../../share/shell/doc.html?raw"
import { openGuest } from "../../../share/shell/doc.ts"

const sockets: Socket[] = []
const current = () => sockets.at(-1)!
class Socket {
  static OPEN = 1
  readyState = 1
  sent: Uint8Array[] = []
  onmessage?: (event: { data: string | ArrayBuffer }) => void
  onclose?: (event: { code: number }) => void
  constructor(readonly url: URL) {
    sockets.push(this)
  }
  send(bytes: Uint8Array) {
    this.sent.push(bytes)
  }
  writes() {
    return this.sent.filter((b) => b[0] === 0)
  }
  close(code = 1006) {
    this.readyState = 3
    this.onclose?.({ code })
  }
  control(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) })
  }
  receive(doc: Y.Doc) {
    this.onmessage?.({ data: Uint8Array.of(0, ...Y.encodeStateAsUpdate(doc)).buffer })
  }
  hello(level = "edit") {
    this.control({ type: "hello", level, revision: 1, title: "<img src=x>", name: "Alex" })
    this.receive(server)
  }
}
let stop: () => void
let server: Y.Doc
const body = () => document.querySelector<HTMLElement>(".rich-doc")!
const toolbar = () => document.querySelector<HTMLElement>(".doc-toolbar")!
const status = () => document.querySelector("#status")!.textContent
const edit = () => {
  const style = document.querySelector<HTMLSelectElement>("#style")!
  style.value = "h2"
  style.dispatchEvent(new Event("change"))
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("WebSocket", Socket)
  document.body.innerHTML = new DOMParser().parseFromString(shell, "text/html").body.innerHTML
  server = fromParsed(parseMarkdown("First"))
  stop = openGuest()
})
afterEach(() => {
  stop()
  sockets.length = 0
  server.destroy()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it("keeps viewers read-only and renders guest content without active images or unsafe links", () => {
  server.destroy()
  const links = ["javascript:alert(1)", "/doc", "https://example.org/read"].map((href) =>
    schema.text("link", [schema.marks.link!.create({ href, rel: "opener", target: "_self" })]),
  )
  server = fromParsed(
    schema.node("doc", null, [
      schema.node("paragraph", null, links),
      schema.node("image", { src: "https://example.org/spy", alt: "Diagram" }),
    ]),
  )
  current().hello("view")
  expect(current().url.pathname).toBe("/doc")
  expect(document.getElementById("title")!.textContent).toBe("<img src=x>")
  expect(document.querySelector("img")).toBeNull()
  expect(body().textContent).toContain("Diagram")
  const linksOut = body().querySelectorAll("a[href]")
  expect(linksOut).toHaveLength(1)
  expect(linksOut[0]!.getAttribute("rel")).toBe("noopener noreferrer")
  expect(body().getAttribute("contenteditable")).toBe("false")
  expect(toolbar().hidden).toBe(true)
  edit()
  expect(current().writes()).toHaveLength(0)
})

it("pauses editing at the backlog limit, resumes, and immediately closes a revoked session", () => {
  current().hello()
  expect(body().getAttribute("contenteditable")).toBe("true")
  expect(toolbar().hidden).toBe(false)
  current().control({ type: "status", paused: true, offline: true })
  expect(status()).toContain("Reconnecting")
  expect(body().getAttribute("contenteditable")).toBe("false")
  expect(toolbar().hidden).toBe(true)
  current().control({ type: "status", paused: false, offline: true })
  expect(body().getAttribute("contenteditable")).toBe("true")
  expect(status()).toContain("Waiting for Throne")
  current().close(4403)
  expect(body()).toBeNull()
  expect(status()).toContain("Access ended")
})

it("retries only unacknowledged local frames and rebuilds from the authoritative snapshot after refusal", () => {
  current().hello()
  expect(current().writes()).toHaveLength(0)
  edit()
  const writes = current().writes()
  expect(writes.length).toBeGreaterThan(0)
  current().close()
  vi.advanceTimersByTime(500)
  current().hello()
  expect(current().writes()).toEqual(writes)
  current().close(4400)
  vi.advanceTimersByTime(500)
  current().hello()
  expect(current().writes()).toHaveLength(0)
  expect(body().querySelector("h2")).toBeNull()
  expect(status()).toContain("refused")
  edit()
  for (const frame of current().writes()) {
    Y.applyUpdate(server, frame.subarray(1))
    current().control({ type: "received" })
  }
  current().close()
  vi.advanceTimersByTime(500)
  current().hello()
  expect(current().writes()).toHaveLength(0)
  expect(body().querySelector("h2")).not.toBeNull()
})

it("keeps an unreceipted change through another guest's temporary resync", () => {
  current().hello()
  edit()
  const writes = current().writes()
  expect(writes.length).toBeGreaterThan(0)
  current().close(1013)
  vi.advanceTimersByTime(500)
  current().hello()
  expect(current().writes()).toEqual(writes)
  expect(body().querySelector("h2")).not.toBeNull()
  expect(status()).not.toContain("refused")
})

it("names its tab and keeps the text of a received change that is refused later", () => {
  current().hello()
  const origin = current().url.searchParams.get("origin")
  expect(origin).toMatch(/^[\da-f-]{36}$/)
  edit()
  for (const _ of current().writes()) current().control({ type: "received", id: "e1" })
  const recovered = document.querySelector<HTMLDetailsElement>("#recovered")!
  expect(recovered.hidden).toBe(true)
  current().control({ type: "refused", ids: ["e1"] })
  expect(recovered.hidden).toBe(false)
  expect(recovered.querySelector("textarea")!.value).toBe("First")
  vi.advanceTimersByTime(500)
  current().hello()
  expect(current().url.searchParams.get("origin")).toBe(origin)
  expect(current().writes()).toHaveLength(0)
  expect(status()).toContain("earlier text")
})
