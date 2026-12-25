import { afterEach, beforeEach, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness"
import { connectDoc, identity } from "./socket.ts"

const sockets: Socket[] = []
class Socket {
  static OPEN = 1
  readyState = 1
  sent: Uint8Array[] = []
  onmessage?: (event: { data: string | ArrayBuffer }) => void
  onclose?: (event: { code: number }) => void
  constructor() {
    sockets.push(this)
  }
  send(bytes: Uint8Array) {
    this.sent.push(bytes)
  }
  close(code = 1006) {
    this.readyState = 3
    this.onclose?.({ code })
  }
  hello(level = "manage") {
    this.onmessage?.({ data: JSON.stringify({ type: "hello", level, revision: 1 }) })
  }
  receive(payload: Uint8Array, tag = 0) {
    this.onmessage?.({ data: Uint8Array.of(tag, ...payload).buffer })
  }
  writes() {
    return this.sent.filter((frame) => frame[0] === 0)
  }
}

let server: Y.Doc
let stop: (() => void) | undefined
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("WebSocket", Socket)
  server = new Y.Doc()
  server.getXmlFragment("rich").insert(0, [new Y.XmlText("first")])
})
afterEach(() => {
  stop?.()
  stop = undefined
  sockets.length = 0
  server.destroy()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const start = () => {
  const hooks = {
    ready: vi.fn<Parameters<typeof connectDoc>[1]["ready"]>(),
    status: vi.fn(),
    reset: vi.fn(),
  }
  stop = connectDoc("a", hooks)
  return { ...hooks, socket: sockets[0]! }
}
const reconnect = (level = "manage") => {
  vi.advanceTimersByTime(500)
  const next = sockets[1]!
  next.hello(level)
  expect(next.sent).toHaveLength(0)
  next.receive(Y.encodeStateAsUpdate(server))
  return next
}

it("generates a stable friendly cursor even when storage is blocked", () => {
  vi.stubGlobal("sessionStorage", {
    getItem: () => {
      throw new Error("blocked")
    },
  })
  const user = identity()
  expect(user.name).toMatch(/^\w+ \w+$/)
  expect(user.color).toMatch(/^#[\da-f]{6}$/)
  expect(identity()).toEqual(user)
})

it("mounts after the first full state and never echoes remote edits", () => {
  const { socket, ready } = start()
  socket.hello()
  expect(ready).not.toHaveBeenCalled()
  socket.receive(Y.encodeStateAsUpdate(server))
  const [doc, awareness, level] = ready.mock.calls[0]!
  expect(level).toBe("manage")
  expect(doc.getXmlFragment("rich").toString()).toBe("first")
  expect(awareness.getLocalState()?.user).toEqual(identity())
  server.getXmlFragment("rich").delete(0)
  socket.receive(Y.encodeStateAsUpdate(server))
  expect(doc.getXmlFragment("rich").length).toBe(0)
  expect(ready).toHaveBeenCalledTimes(1)
  expect(socket.writes()).toHaveLength(0)
})

it("resends offline changes after merging the new state without replacing the editor", () => {
  const { socket, ready, status } = start()
  socket.hello("edit")
  socket.receive(Y.encodeStateAsUpdate(server))
  const [doc] = ready.mock.calls[0]!
  const rich = doc.getXmlFragment("rich")
  rich.insert(1, [new Y.XmlText("unacknowledged")])
  expect(socket.writes()).toHaveLength(1)
  socket.close()
  expect(status).toHaveBeenLastCalledWith("offline")
  rich.delete(0)
  rich.insert(1, [new Y.XmlText("offline")])
  server.getXmlFragment("rich").insert(0, [new Y.XmlText("remote")])
  const next = reconnect("edit")
  for (const bytes of next.writes()) Y.applyUpdate(server, bytes.subarray(1))
  expect(rich.toString()).toBe("remoteunacknowledgedoffline")
  expect(server.getXmlFragment("rich").toString()).toBe(rich.toString())
  expect(ready).toHaveBeenCalledTimes(1)
  expect(status).toHaveBeenLastCalledWith("")
})

it("discards refused edits and reconnects with a fresh replica", () => {
  const { socket, ready, reset, status } = start()
  socket.hello()
  socket.receive(Y.encodeStateAsUpdate(server))
  const [doc] = ready.mock.calls[0]!
  doc.getXmlFragment("rich").delete(0)
  socket.onmessage?.({ data: JSON.stringify({ type: "refused", reason: "Too large" }) })
  expect(status).toHaveBeenLastCalledWith(expect.stringContaining("Too large"))
  expect(reset).toHaveBeenCalledOnce()
  expect(doc.isDestroyed).toBe(true)
  const next = reconnect()
  const [fresh] = ready.mock.calls[1]!
  expect(fresh).not.toBe(doc)
  expect(fresh.getXmlFragment("rich").toString()).toBe("first")
  expect(next.writes()).toHaveLength(0)
})

it("announces and clears view-only presence without sending edits", () => {
  const { socket, ready } = start()
  socket.hello("view")
  socket.receive(Y.encodeStateAsUpdate(server))
  const [doc, awareness, level] = ready.mock.calls[0]!
  expect(level).toBe("view")
  doc.getXmlFragment("rich").delete(0)
  const peer = new Awareness(server)
  peer.setLocalStateField("user", { name: "Robin" })
  socket.receive(encodeAwarenessUpdate(peer, [server.clientID]), 1)
  expect(awareness.getStates().get(server.clientID)?.user.name).toBe("Robin")
  const readPresence = (bytes: Uint8Array) => applyAwarenessUpdate(peer, bytes.subarray(1), socket)
  readPresence(socket.sent[0]!)
  expect(peer.getStates().get(doc.clientID)?.user).toEqual(identity())
  stop?.()
  readPresence(socket.sent.at(-1)!)
  expect(peer.getStates().has(doc.clientID)).toBe(false)
  expect(socket.writes()).toHaveLength(0)
})

it("withholds unsent edits on a downgrade and stops retrying a deleted Doc", () => {
  const { socket, ready, status } = start()
  socket.hello()
  socket.receive(Y.encodeStateAsUpdate(server))
  socket.close()
  ready.mock.calls[0]![0].getXmlFragment("rich").delete(0)
  const next = reconnect("view")
  expect(next.writes()).toHaveLength(0)
  const [fresh, , level] = ready.mock.calls[1]!
  expect(level).toBe("view")
  expect(fresh).toBe(ready.mock.calls[0]![0])
  next.close(4404)
  vi.advanceTimersByTime(60_000)
  expect(status).toHaveBeenLastCalledWith("missing")
  expect(sockets).toHaveLength(2)
})

it("renders named selections, merges concurrent typing and undoes only the local edit", async () => {
  const { createEditor } = await import("./rich.ts")
  const { fromParsed, parseMarkdown, toMarkdown, initProseMirrorDoc, updateYFragment, schema } =
    await import("@throne/docs")
  server.destroy()
  server = fromParsed(parseMarkdown("hello world\n\n![Map](page:map)"))
  const peer = (name: string) => {
    const node = document.createElement("div")
    document.body.append(node)
    let editor!: ReturnType<typeof createEditor>
    const end = connectDoc("a", {
      ready(doc, awareness) {
        editor = createEditor(
          node,
          doc,
          awareness,
          { id: "a", editable: true, byline: "", placeholder: "" },
          { name, color: "#3476c5" },
        )
      },
      reset: () => editor.destroy(),
      status: vi.fn(),
    })
    const socket = sockets.at(-1)!
    socket.hello()
    socket.receive(Y.encodeStateAsUpdate(server))
    return {
      editor,
      node,
      end() {
        end()
        node.remove()
      },
    }
  }
  const a = peer("Anna"),
    b = peer("Ben")
  stop = () => {
    a.end()
    b.end()
  }
  // Deliver the queued frames only after both clients have typed.
  const deliver = () => {
    for (const socket of sockets)
      for (const frame of socket.sent.splice(0)) {
        if (frame[0] === 0) Y.applyUpdate(server, frame.subarray(1))
        for (const other of sockets)
          if (other !== socket) other.receive(frame.subarray(1), frame[0])
      }
    vi.advanceTimersByTime(30)
  }
  expect(a.node.querySelector("iframe")).toBeNull()
  expect(a.node.querySelector(".rich-embed")?.textContent).toContain("Map")
  a.editor.view.focus()
  a.editor.commands.setTextSelection({ from: 1, to: 6 })
  vi.advanceTimersByTime(30)
  deliver()
  expect(b.node.querySelector(".collaboration-carets__label")?.textContent).toBe("Anna")
  expect(b.node.querySelector(".ProseMirror-yjs-selection")?.textContent).toBe("hello")
  a.editor.commands.insertContentAt(6, " dear")
  b.editor.commands.insertContentAt(12, "!")
  deliver()
  expect(a.editor.getJSON()).toEqual(b.editor.getJSON())
  expect(a.editor.state.doc.textContent).toBe("hello dear world!")
  a.editor.commands.undo()
  deliver()
  expect(b.editor.state.doc.textContent).toBe("hello world!")
  expect(a.editor.commands.redo()).toBe(true)
  expect(a.editor.state.doc.textContent).toBe("hello dear world!")
  deliver()
  expect(b.editor.state.doc.textContent).toBe("hello dear world!")
  const rich = server.getXmlFragment("rich")
  expect(toMarkdown(rich)).toContain("![Map](page:map)")
  a.editor.commands.setTextSelection({ from: 2, to: 5 })
  const { meta } = initProseMirrorDoc(rich, schema)
  const before = Y.encodeStateVector(server)
  updateYFragment(server, rich, parseMarkdown(toMarkdown(rich) + "\n\nAgent addition"), meta)
  for (const socket of sockets) socket.receive(Y.encodeStateAsUpdate(server, before))
  expect(a.editor.state.doc.textContent).toContain("Agent addition")
  expect(a.editor.state.selection).toMatchObject({ from: 2, to: 5 })
  expect(a.editor.getJSON()).toEqual(b.editor.getJSON())
  // The editor's first import alone can take seconds on a busy machine.
}, 20_000)

it("waits for socket permission and keeps a view-level editor read only", async () => {
  const { openEditor } = await import("./rich.ts")
  const { fromParsed, parseMarkdown } = await import("@throne/docs")
  server.destroy()
  server = fromParsed(parseMarkdown("Read me"))
  const node = document.createElement("div")
  const options = { id: "a", editable: true, byline: "", placeholder: "" }
  const session = openEditor(node, options, vi.fn())
  stop = session.close
  const socket = sockets[0]!
  socket.hello("view")
  expect(node.querySelector(".rich-doc")).toBeNull()
  socket.receive(Y.encodeStateAsUpdate(server))
  session.update(options)
  session.act({ _tag: "Checklist" })
  expect(node.querySelector(".rich-doc")?.getAttribute("contenteditable")).toBe("false")
  expect(node.textContent).toBe("Read me")
  expect(socket.writes()).toHaveLength(0)
})

it.each([1007, 1009])("reports terminal close %i without a reconnect loop", (code) => {
  const { socket, status } = start()
  socket.hello()
  socket.receive(Y.encodeStateAsUpdate(server))
  socket.close(code)
  vi.advanceTimersByTime(60_000)
  expect(status).toHaveBeenLastCalledWith(expect.stringContaining("unsaved"))
  expect(sockets).toHaveLength(1)
})

it("coalesces rapid local presence, ignores remote ids and stays below the frame cap", () => {
  const { socket, ready } = start()
  socket.hello()
  socket.receive(Y.encodeStateAsUpdate(server))
  const [doc, awareness] = ready.mock.calls[0]!
  for (let i = 0; i < 1000; i++) {
    awareness.setLocalStateField("position", i)
    vi.advanceTimersByTime(1)
  }
  expect(socket.sent.length).toBeLessThanOrEqual(41)
  const peer = new Awareness(server)
  applyAwarenessUpdate(peer, socket.sent.at(-1)!.subarray(1), socket)
  expect(peer.getStates().get(doc.clientID)?.position).toBe(999)
  const count = socket.sent.length
  socket.receive(encodeAwarenessUpdate(peer, [server.clientID]), 1)
  awareness.setLocalStateField("oversize", "x".repeat(16384))
  vi.advanceTimersByTime(50)
  expect(socket.sent).toHaveLength(count)
})

it("stops oversized updates before sending and leaves the local replica available to copy", () => {
  const { socket, ready, status } = start()
  socket.hello()
  socket.receive(Y.encodeStateAsUpdate(server))
  const [doc] = ready.mock.calls[0]!
  doc.getXmlFragment("rich").insert(1, [new Y.XmlText("x".repeat(4 * 1024 * 1024))])
  expect(socket.writes()).toHaveLength(0)
  expect(status).toHaveBeenLastCalledWith(expect.stringContaining("4 MiB"))
  expect(doc.isDestroyed).toBe(false)
  expect(socket.readyState).toBe(3)
})

it.each([1012, 1013, 1008])(
  "resends unacknowledged and disconnected typing on close %i",
  async (code) => {
    const { createEditor } = await import("./rich.ts")
    const { fromParsed, parseMarkdown, toMarkdown } = await import("@throne/docs")
    server.destroy()
    server = fromParsed(parseMarkdown("Hello"))
    const { socket, ready, status, reset } = start()
    socket.hello()
    socket.receive(Y.encodeStateAsUpdate(server))
    const [doc, awareness] = ready.mock.calls[0]!
    const before = doc.clientID
    const editor = createEditor(document.createElement("div"), doc, awareness, {
      id: "a",
      editable: true,
      placeholder: "",
      byline: "",
    })
    try {
      editor.commands.insertContentAt(6, " there")
      expect(socket.writes()).toHaveLength(1)
      socket.close(code)
      expect(status).toHaveBeenLastCalledWith("offline")
      expect(reset).not.toHaveBeenCalled()
      if (code === 1008) {
        expect(awareness.clientID).not.toBe(before)
        expect(doc.clientID).toBe(awareness.clientID)
      }
      editor.commands.insertContentAt(12, " again")
      expect(socket.writes()).toHaveLength(1)
      const next = reconnect()
      for (const bytes of next.writes()) Y.applyUpdate(server, bytes.subarray(1))
      expect(toMarkdown(server.getXmlFragment("rich"))).toBe("Hello there again")
      expect(ready).toHaveBeenCalledTimes(1)
      expect(status).toHaveBeenLastCalledWith("")
    } finally {
      editor.destroy()
    }
  },
)

it("backs off with jitter across repeated handshakes until a connection stays healthy", () => {
  const { socket } = start()
  let current = socket
  const original = vi.spyOn(Math, "random").mockReturnValue(0.5)
  try {
    for (const delay of [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
      current.hello()
      current.receive(Y.encodeStateAsUpdate(server))
      const count = sockets.length
      current.close(1013)
      vi.advanceTimersByTime(Math.round(delay * 0.875) - 1)
      expect(sockets).toHaveLength(count)
      vi.advanceTimersByTime(1)
      expect(sockets).toHaveLength(count + 1)
      current = sockets.at(-1)!
    }
    current.hello()
    current.receive(Y.encodeStateAsUpdate(server))
    vi.advanceTimersByTime(15000)
    current.close(1012)
    vi.advanceTimersByTime(500)
    expect(sockets.at(-1)).not.toBe(current)
  } finally {
    original.mockRestore()
  }
})

it("keeps offline edits after leaving the Doc until they reach the server, and warns before unload", () => {
  const { socket, ready, reset } = start()
  socket.hello("edit")
  socket.receive(Y.encodeStateAsUpdate(server))
  const [doc] = ready.mock.calls[0]!
  socket.close()
  doc.getXmlFragment("rich").insert(1, [new Y.XmlText("offline")])
  const unload = () => {
    const event = new Event("beforeunload", { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }
  expect(unload()).toBe(true)
  // Back to the Docs index before throne is reachable again.
  stop!()
  stop = undefined
  expect(doc.isDestroyed).toBe(false)
  expect(reset).not.toHaveBeenCalled()
  vi.advanceTimersByTime(500)
  const next = sockets[1]!
  next.hello("edit")
  next.receive(Y.encodeStateAsUpdate(server))
  for (const bytes of next.writes()) Y.applyUpdate(server, bytes.subarray(1))
  expect(server.getXmlFragment("rich").toString()).toBe("firstoffline")
  expect(unload()).toBe(false)
  vi.advanceTimersByTime(2000)
  expect(next.readyState).toBe(3)
  expect(doc.isDestroyed).toBe(true)
  vi.advanceTimersByTime(60_000)
  expect(sockets).toHaveLength(2)
})

it("opening the Doc again picks up the replica that still holds offline edits", () => {
  const { socket, ready } = start()
  socket.hello("edit")
  socket.receive(Y.encodeStateAsUpdate(server))
  const [doc] = ready.mock.calls[0]!
  socket.close()
  doc.getXmlFragment("rich").insert(1, [new Y.XmlText("offline")])
  stop!()
  const again = {
    ready: vi.fn<Parameters<typeof connectDoc>[1]["ready"]>(),
    status: vi.fn(),
    reset: vi.fn(),
  }
  stop = connectDoc("a", again)
  expect(again.ready.mock.calls[0]![0]).toBe(doc)
  expect(again.status).toHaveBeenLastCalledWith("offline")
  expect(sockets).toHaveLength(1)
  const next = reconnect("edit")
  expect(next).toBe(sockets[1])
  for (const bytes of next.writes()) Y.applyUpdate(server, bytes.subarray(1))
  expect(server.getXmlFragment("rich").toString()).toBe("firstoffline")
  expect(again.ready).toHaveBeenCalledTimes(1)
  expect(again.status).toHaveBeenLastCalledWith("")
})
