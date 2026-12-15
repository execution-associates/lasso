import { expect, it, vi } from "vitest"
import { listenToPage, sendToPage } from "./page-bridge.ts"

it("only the mounted frame can announce readiness and emit small JSON events", () => {
  const frame = document.createElement("iframe")
  frame.src = "about:blank"
  const post = vi.fn()
  const source = { postMessage: post } as unknown as Window
  Object.defineProperty(frame, "contentWindow", { value: source })
  const emit = vi.fn()
  const stop = listenToPage(
    frame,
    { page: "agent", id: "abc", title: "Report", url: "/api/pages/agent/abc" },
    emit,
  )
  const send = (data: unknown, from: Window = source) =>
    window.dispatchEvent(new MessageEvent("message", { source: from, data }))
  try {
    send({ lasso: 1, type: "ready" }, window)
    send({ lasso: 2, type: "ready" })
    expect(post).not.toHaveBeenCalled()
    send({ lasso: 1, type: "ready" })
    expect(post).toHaveBeenCalledWith(
      { lasso: 1, type: "hello", viewer: { role: "owner" }, page: { id: "abc", title: "Report" } },
      "*",
    )
    const event = { lasso: 1, type: "event", name: "pick", data: 1 }
    send(event, window)
    send({ ...event, lasso: 0 })
    send({ ...event, data: "é".repeat(4096) })
    send({ ...event, data: 1n })
    send({ ...event, name: "x".repeat(9 * 1024) })
    expect(emit).not.toHaveBeenCalled()
    const full = "é".repeat(4095)
    send({ ...event, data: full })
    expect(emit).toHaveBeenCalledWith(JSON.stringify({ name: "pick", data: full }))
    send(event)
    expect(emit).toHaveBeenCalledWith(JSON.stringify({ name: "pick", data: 1 }))
    expect(sendToPage("someone-else", "abc", 42)).toBe(0)
    expect(sendToPage("agent", "abc", 42)).toBe(1)
    expect(post).toHaveBeenLastCalledWith({ lasso: 1, type: "message", data: 42 }, "*")
  } finally {
    stop()
  }
  expect(sendToPage("agent", "abc", 42)).toBe(0)
})

it("the page script delegates clicks, clips values and submits form fields as data", async () => {
  const { default: script } = await import("../../../server/src/page-bridge.js?raw")
  const postMessage = vi.fn()
  const page = { parent: { postMessage }, addEventListener: vi.fn() }
  const doc = document.implementation.createHTMLDocument()
  doc.body.innerHTML =
    '<form><input name="size" value="2"><button data-id="one" type="button"><span>OK</span></button></form>'
  const button = doc.querySelector("button")!
  button.value = "z".repeat(4100)
  const rules = [
    {
      on: "click",
      selector: "button",
      name: "pick",
      pick: ["dataset.id", "textContent", "value", "constructor.name"],
    },
    { on: "submit", selector: "form", name: "save" },
  ]
  // Use the same source the server embeds, with a stand-in for the parent.
  new Function("window", "document", "rules", `${script}\nwindow.lasso.forward(rules)`)(
    page,
    doc,
    rules,
  )
  expect(postMessage).toHaveBeenCalledWith({ lasso: 1, type: "ready" }, "*")
  doc.querySelector("span")!.dispatchEvent(new Event("click", { bubbles: true }))
  expect(postMessage).toHaveBeenLastCalledWith(
    {
      lasso: 1,
      type: "event",
      name: "pick",
      data: { "dataset.id": "one", textContent: "OK", value: "z".repeat(4000) },
    },
    "*",
  )
  const submit = new Event("submit", { cancelable: true, bubbles: true })
  doc.querySelector("form")!.dispatchEvent(submit)
  expect(submit.defaultPrevented).toBe(true)
  expect(postMessage).toHaveBeenLastCalledWith(
    { lasso: 1, type: "event", name: "save", data: { fields: { size: "2" } } },
    "*",
  )
})
