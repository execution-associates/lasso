import { expect, it, vi } from "vitest"
import {
  listenToPage,
  postPageEvent,
  pageEventResult,
  sendToPage,
  pageStateChange,
  pageStateResult,
  queuePageState,
  type StateRequest,
} from "./page-bridge.ts"
import { FORMER_NAME } from "@throne/protocol"

it("only the mounted frame can announce readiness and emit small JSON events", () => {
  const frame = document.createElement("iframe")
  frame.src = "about:blank"
  const post = vi.fn()
  const source = { postMessage: post } as unknown as Window
  Object.defineProperty(frame, "contentWindow", { value: source })
  const emit = vi.fn()
  const stop = listenToPage(
    frame,
    { page: "agent", id: "abc", title: "Report", secret: "good", url: "/api/pages/agent/abc" },
    emit,
    undefined,
    { role: "owner", name: "person@example.org" },
  )
  const send = (data: unknown, from: Window = source) =>
    window.dispatchEvent(new MessageEvent("message", { source: from, data }))
  try {
    send({ throne: 1, type: "ready" }, window)
    send({ throne: 2, type: "ready" })
    expect(post).not.toHaveBeenCalled()
    const port = { postMessage: post, close: vi.fn() }
    send({ throne: 1, type: "ready", port })
    send({ throne: 1, type: "ready", secret: "bad", port })
    expect(post).not.toHaveBeenCalled()
    send({ throne: 1, type: "ready", secret: "good", port })
    expect(post).toHaveBeenCalledWith({
      secret: "good",
      throne: 1,
      type: "hello",
      viewer: { role: "owner", name: "person@example.org" },
      page: { id: "abc", title: "Report" },
    })
    const event = { secret: "good", throne: 1, type: "event", name: "pick", data: 1 }
    send({ ...event, secret: "bad" })
    send({ ...event, secret: undefined })
    send(event, window)
    send({ ...event, throne: 0 })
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
    expect(post).toHaveBeenLastCalledWith({ secret: "good", throne: 1, type: "message", data: 42 })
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
    '<form><input type="password" name="pass" value="blocked"><input type="hidden" name="csrf" value="blocked"><input type="hidden" name="row" value="a"><input name="size" value="2"><button data-id="one" type="button"><span>OK</span></button></form>'
  const button = doc.querySelector("button")!
  button.value = "z".repeat(4100)
  const rules = [
    {
      on: "click",
      selector: "button",
      name: "pick",
      pick: ["dataset.id", "textContent", "value", "constructor.name"],
    },
    { on: "submit", selector: "form", name: "save", pick: ["row", "pass"] },
  ]
  // Use the same source the server embeds, with a stand-in for the parent.
  new Function("window", "document", "rules", `${script}\nwindow.throne.forward(rules)`)(
    page,
    doc,
    rules,
  )
  expect(postMessage).toHaveBeenCalledWith({ throne: 1, type: "ready" }, "*")
  doc.querySelector("span")!.dispatchEvent(new Event("click", { bubbles: true }))
  expect(postMessage).toHaveBeenLastCalledWith(
    {
      throne: 1,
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
    { throne: 1, type: "event", name: "save", data: { fields: { size: "2", row: "a" } } },
    "*",
  )
})

it("the shell binds state requests and responses to one frame and skips it for changes", async () => {
  const requests: StateRequest[] = []
  const attach = (id: string) => {
    const frame = document.createElement("iframe")
    const postMessage = vi.fn()
    const source = { postMessage } as unknown as Window
    Object.defineProperty(frame, "contentWindow", { value: source })
    const stop = listenToPage(
      frame,
      { page: "agent", id, title: "app", url: "https://example.test/app" },
      vi.fn(),
      (req) => requests.push(req),
    )
    return { postMessage, source, stop }
  }
  const origin = attach("app"),
    peer = attach("app"),
    other = attach("another")
  try {
    const send = (source: Window) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          source,
          origin: "https://example.test",
          data: {
            throne: 1,
            type: "state",
            id: 42,
            op: "set",
            page: "wrong",
            viewer: "another",
            origin: "fake",
            key: "count",
            value: 1,
          },
        }),
      )
    send(window)
    expect(requests).toHaveLength(0)
    send(origin.source)
    expect(requests).toHaveLength(1)
    const req = requests[0]!
    expect(req).toMatchObject({ page: "agent", id: "app", requestId: 42 })
    expect(JSON.parse(req.body)).toEqual({
      op: "set",
      origin: req.frame,
      scope: "shared",
      key: "count",
      value: 1,
    })
    pageStateResult(req, { ok: true, rev: 1 })
    expect(origin.postMessage).toHaveBeenCalledWith(
      { throne: 1, [FORMER_NAME]: 1, type: "state.result", id: 42, ok: true, rev: 1 },
      "https://example.test",
    )
    expect(peer.postMessage).not.toHaveBeenCalled()
    const change = { scope: "shared", key: "count", value: 1, rev: 1, by: "owner" }
    pageStateChange({ ...change, page: "agent", id: "app", origin: req.frame })
    expect(peer.postMessage).toHaveBeenCalledWith(
      { ...change, throne: 1, [FORMER_NAME]: 1, type: "state.change" },
      "https://example.test",
    )
    expect(origin.postMessage).toHaveBeenCalledTimes(1)
    expect(other.postMessage).not.toHaveBeenCalled()
    const load = vi.fn(async () => ({ value: 2, rev: 2 }))
    const hint = { ...change, page: "agent", id: "app", origin: req.frame, load: true, rev: 2 }
    await pageStateChange({ ...hint, id: "closed" }, load)
    expect(load).not.toHaveBeenCalled()
    await pageStateChange(hint, load)
    expect(load).toHaveBeenCalledTimes(1)
    expect(peer.postMessage).toHaveBeenLastCalledWith(
      { ...change, value: 2, rev: 2, throne: 1, [FORMER_NAME]: 1, type: "state.change" },
      "https://example.test",
    )
    await pageStateChange({ ...hint, rev: 1 }, load)
    expect(peer.postMessage).toHaveBeenCalledTimes(2)
  } finally {
    origin.stop()
    peer.stop()
    other.stop()
  }
})

type TestPage = {
  name: string
  localStorage: Storage
  sessionStorage: Storage
  throne: {
    state: {
      get: (key: string) => Promise<unknown>
      keys: (prefix?: string) => Promise<string[]>
      on: (fn: (change: unknown) => void) => () => void
    }
  }
}

it("a frame's queue finishes writes in order across a document reload", async () => {
  const order: string[] = []
  let done!: () => void
  const wait = new Promise<void>((resolve) => {
    done = resolve
  })
  const first = queuePageState("frame", async () => {
    await wait
    order.push("first")
  })
  const second = queuePageState("frame", async () => {
    order.push("second")
  })
  await queuePageState("other", async () => {
    order.push("other")
  })
  expect(order).toEqual(["other"])
  done()
  await Promise.all([first, second])
  expect(order).toEqual(["other", "first", "second"])
})

const sandbox = async () => {
  const { default: script } = await import("../../../server/src/page-bridge.js?raw")
  const stored = new Map<string, string>()
  let rev = 0
  const load = (name = "", nested = false, omitted: string[] = [], hold = false) => {
    const dispatchEvent = vi.fn()
    let receive: (event: unknown) => void
    const replies: Array<() => void> = []
    const parent = {
      postMessage: vi.fn((msg: Record<string, string>) => {
        if (msg.type !== "state") return
        if (msg.op === "set" && msg.scope === "mine") stored.set(msg.key!, msg.value!)
        if (msg.op === "delete" && msg.scope === "mine") stored.delete(msg.key!)
        const keys = [...stored.keys()].filter((key) => key.startsWith(msg.prefix ?? ""))
        const data = { throne: 1, type: "state.result", id: msg.id, ok: true, keys, rev: ++rev }
        const reply = () => receive({ source: parent, data })
        if (hold) replies.push(reply)
        else reply()
      }),
    }
    const page = {
      parent,
      name,
      top: nested ? {} : parent,
      location: { href: "https://example.org/index.html" },
      dispatchEvent,
      addEventListener: (_type: string, fn: typeof receive) => {
        receive = fn
      },
      __throneStorage: {
        entries: [...stored].filter(([k]) => !omitted.includes(k)).map(([k, v]) => [k, v, rev]),
        omitted: omitted.map((k) => [k, 10, rev]),
      },
      get localStorage() {
        throw new Error("opaque origin")
      },
    }
    new Function("window", script)(page)
    return {
      page: page as unknown as TestPage,
      dispatchEvent,
      post: parent.postMessage,
      replies,
      change: (key: string, value: string | undefined, version: number) =>
        receive({
          source: parent,
          data: { throne: 1, type: "state.change", scope: "mine", key, value, rev: version },
        }),
    }
  }
  return { stored, load }
}

it("sandbox storage preloads synchronously, keeps session data per tab and implements Storage", async () => {
  const { stored, load } = await sandbox()
  stored.set("ls:first", "1")
  const { page, change, dispatchEvent } = load()
  const local = page.localStorage
  expect(local instanceof Storage).toBe(true)
  expect(local.hasOwnProperty("first")).toBe(true)
  expect(local.hasOwnProperty("getItem")).toBe(false)
  expect(String(local)).toBe("[object Storage]")
  expect(local.toString()).toBe("[object Storage]")
  expect("first" in local).toBe(true)
  expect("getItem" in local).toBe(true)
  expect(local.length).toBe(1)
  expect(local.key(0)).toBe("first")
  expect(local.key(1)).toBeNull()
  expect(local.getItem("first")).toBe("1")
  local.setItem("second", "2")
  local.third = 3
  delete local.first
  expect("first" in local).toBe(false)
  page.sessionStorage.temp = "x"
  expect(Object.keys(local)).toEqual(["second", "third"])
  expect(JSON.parse(JSON.stringify(local))).toEqual({ second: "2", third: "3" })
  expect(await page.throne.state.keys("ls:")).toEqual(["ls:second", "ls:third"])
  const reload = load(page.name).page
  expect(reload.localStorage.second).toBe("2")
  expect(reload.localStorage.third).toBe("3")
  expect(reload.sessionStorage.getItem("temp")).toBe("x")
  expect(load().page.sessionStorage.getItem("temp")).toBeNull()
  const listener = vi.fn()
  const unsubscribe = page.throne.state.on(listener)
  change("ls:third", "older", 1)
  expect(local.third).toBe("3")
  change("ls:third", "4", 6)
  change("ls:third", "stale", 5)
  expect(local.third).toBe("4")
  expect(listener).toHaveBeenCalledTimes(1)
  expect(dispatchEvent).toHaveBeenCalledTimes(1)
  const event = dispatchEvent.mock.calls[0]![0] as StorageEvent
  expect(event).toBeInstanceOf(StorageEvent)
  expect(event.type).toBe("storage")
  expect(event.key).toBe("third")
  expect(event.oldValue).toBe("3")
  expect(event.newValue).toBe("4")
  expect(event.storageArea).toBe(local)
  change("ls:third", undefined, 7)
  change("ls:third", "old", 6)
  expect(local.getItem("third")).toBeNull()
  unsubscribe()
  const partial = load("", false, ["ls:third"]).page
  expect(partial.localStorage.length).toBe(1)
  partial.localStorage.clear()
  expect(partial.localStorage.length).toBe(0)
  expect(await partial.throne.state.keys()).toEqual([])
})

it("storage posts all writes immediately, and rejects oversized keys and data synchronously", async () => {
  const { load } = await sandbox()
  const { page, post, replies } = load("", false, [], true)
  const local = page.localStorage
  const value = "<".repeat(256 * 1024 - 2)
  for (let i = 0; i < 8; i++) local.setItem(String(i), value)
  expect(post).toHaveBeenCalledTimes(9)
  const quota = (fn: () => void) =>
    expect(fn).toThrow(expect.objectContaining({ name: "QuotaExceededError" }))
  quota(() => local.setItem("extra", "1"))
  local.removeItem("1")
  quota(() => local.setItem("x".repeat(198), ""))
  quota(() => local.setItem("a\0b", "x"))
  quota(() => local.setItem("2", value + "a"))
  expect(local.getItem("2")).toBe(value)
  expect(post).toHaveBeenCalledTimes(10)
  for (const reply of replies) {
    reply()
    expect(local.getItem("1")).toBeNull()
  }
})

it("nested frames keep storage in memory and state rejects immediately", async () => {
  const { load } = await sandbox()
  const { page, post } = load("", true)
  await expect(page.throne.state.get("k")).rejects.toThrow(/nested frame/)
  page.localStorage.setItem("k", "v")
  expect(page.localStorage.k).toBe("v")
  expect(post.mock.calls.filter(([msg]) => msg.type === "state")).toEqual([])
})

it("address pages keep native storage and a missing state response times out", async () => {
  const { default: script } = await import("../../../server/src/page-bridge.js?raw")
  const page = {
    parent: { postMessage: vi.fn() },
    localStorage: window.localStorage,
    sessionStorage: window.sessionStorage,
    addEventListener: vi.fn(),
  }
  new Function("window", script)(page)
  expect(page.localStorage).toBe(window.localStorage)
  expect(page.sessionStorage).toBe(window.sessionStorage)
  vi.useFakeTimers()
  try {
    const request = (page as unknown as TestPage).throne.state.get("missing")
    const failure = expect(request).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(16000)
    await failure
  } finally {
    vi.useRealTimers()
  }
})

it("the injected bridge rejects unsigned or incorrect replies", async () => {
  const { default: script } = await import("../../../server/src/page-bridge.js?raw")
  const page = {
    addEventListener: vi.fn(),
    parent: { postMessage: vi.fn() },
    __throneBridge: "right",
  }
  const port = { onmessage: vi.fn() }
  const doc = document.implementation.createHTMLDocument()
  new Function("window", "document", "MessageChannel", script)(
    page,
    doc,
    class {
      port1 = port
      port2 = {}
    },
  )
  page.addEventListener.mock.calls[0]![1]({
    source: page.parent,
    data: { throne: 1, type: "hello" },
  })
  expect(doc.body.textContent).toContain("Reload the throne tab")
  const receive = vi.fn()
  ;(page as unknown as { throne: { on: (type: string, fn: typeof receive) => void } }).throne.on(
    "message",
    receive,
  )
  for (const secret of [undefined, "bad", "right"])
    port.onmessage({ data: { throne: 1, type: "message", secret, data: secret } })
  expect(receive.mock.calls).toEqual([["right"]])
})

it("limits each frame to 32 outstanding requests and skips expired writes", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(0)
  try {
    const run = vi.fn(async () => {}),
      busy = vi.fn()
    const requests = Array.from({ length: 33 }, () => queuePageState("f", run, busy))
    expect(busy).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    now.mockReturnValue(15001)
    await Promise.all(requests)
    expect(run).toHaveBeenCalledTimes(1)
    await queuePageState("f", run, busy)
    expect(run).toHaveBeenCalledTimes(2)
  } finally {
    now.mockRestore()
  }
})

it("emit resolves matching parent replies out of order and times out without one", async () => {
  const { default: script } = await import("../../../server/src/page-bridge.js?raw")
  const parent = { postMessage: vi.fn() }
  const page = { parent, addEventListener: vi.fn() }
  new Function("window", script)(page)
  const { emit } = (page as unknown as { throne: { emit: (name: string) => Promise<unknown> } })
    .throne
  const receive = page.addEventListener.mock.calls[0]![1]
  vi.useFakeTimers()
  try {
    const first = emit("a"),
      second = emit("b"),
      lost = emit("c")
    const answer = (n: number, source: object, accepted: boolean) =>
      receive({
        source,
        data: {
          throne: 1,
          type: "event.result",
          id: parent.postMessage.mock.calls[n]![0].id,
          accepted,
          reason: "undeclared",
          extra: "private",
        },
      })
    answer(1, {}, false)
    answer(2, parent, false)
    answer(1, parent, true)
    await vi.advanceTimersByTimeAsync(15001)
    expect(await Promise.all([first, second, lost])).toEqual([
      { accepted: true },
      { accepted: false, reason: "undeclared" },
      { accepted: false, reason: "timeout" },
    ])
  } finally {
    vi.useRealTimers()
  }
})

it("the shell returns only the sending frame's outcome, even for identical Page ids", async () => {
  const attach = () => {
    const frame = document.createElement("iframe"),
      postMessage = vi.fn(),
      emit = vi.fn()
    const source = { postMessage } as unknown as Window
    Object.defineProperty(frame, "contentWindow", { value: source })
    const args = { page: "agent", id: "abc", title: "App", url: "https://example.test/app" }
    const stop = listenToPage(frame, args, emit)
    const send = (data: unknown) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          source,
          origin: "https://example.test",
          data: { throne: 1, type: "event", id: "1", name: "pick", data },
        }),
      )
    const post = async () => {
      send(1)
      const [body, eventId] = emit.mock.calls.at(-1)!
      await postPageEvent({ ...args, body, eventId })
    }
    return { send, post, stop, postMessage, emit }
  }
  const a = attach(),
    b = attach()
  const fetch = vi.fn()
  vi.stubGlobal("fetch", fetch)
  try {
    b.send(2)
    const check = (result: object) =>
      expect(a.postMessage).toHaveBeenLastCalledWith(
        { throne: 1, [FORMER_NAME]: 1, type: "event.result", id: "1", ...result },
        "https://example.test",
      )
    a.send("é".repeat(4096))
    check({ accepted: false, reason: "too-large" })
    expect(a.emit).not.toHaveBeenCalled()
    for (const [status, result] of [
      [200, { accepted: true }],
      [400, { accepted: false, reason: "undeclared" }],
      [404, { accepted: false, reason: "no-page" }],
    ] as const) {
      fetch.mockResolvedValueOnce(Response.json({ ...result, secret: "hidden" }, { status }))
      await a.post()
      check(result)
    }
    fetch.mockRejectedValueOnce(Error("private"))
    await a.post()
    check({ accepted: false, reason: "offline" })
    expect(b.postMessage).not.toHaveBeenCalled()
    b.stop()
    pageEventResult(b.emit.mock.calls[0]![1], { accepted: true })
    expect(b.postMessage).not.toHaveBeenCalled()
  } finally {
    a.stop()
    b.stop()
    vi.unstubAllGlobals()
  }
})

it("an address Page receives only the role even if its caller supplies a name", () => {
  const frame = document.createElement("iframe"),
    postMessage = vi.fn()
  const source = { postMessage } as unknown as Window
  Object.defineProperty(frame, "contentWindow", { value: source })
  const origin = "https://example.test"
  const stop = listenToPage(
    frame,
    { page: "agent", id: "app", title: "App", url: origin + "/app" },
    vi.fn(),
    undefined,
    { role: "owner", name: "private@example.test" },
  )
  try {
    window.dispatchEvent(
      new MessageEvent("message", { source, origin, data: { throne: 1, type: "ready" } }),
    )
    expect(postMessage).toHaveBeenCalledWith(
      {
        throne: 1,
        [FORMER_NAME]: 1,
        type: "hello",
        viewer: { role: "owner" },
        page: { id: "app", title: "App" },
      },
      origin,
    )
  } finally {
    stop()
  }
})
