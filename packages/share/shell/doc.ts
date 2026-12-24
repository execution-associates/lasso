import { applyAwarenessUpdate } from "@throne/docs"
import * as Y from "yjs"
import { bindReplica } from "../../ui/src/docs/replica.ts"
import {
  blockOf,
  createEditor,
  runAction,
  type Editor,
  type RichBlock,
} from "../../ui/src/docs/rich-core.ts"

type Hello = { type: "hello"; level: "edit" | "view"; name: string; title: string }
type Control =
  | Hello
  | { type: "status"; paused: boolean; offline: boolean }
  | { type: "received"; id?: string }
  | { type: "refused"; ids?: string[] }

function formatting(editor: Editor) {
  const style = document.querySelector<HTMLSelectElement>("#style")!
  const more = document.querySelector<HTMLSelectElement>("#more")!
  const update = () => {
    style.value = blockOf(editor)
  }
  editor.on("transaction", update)
  update()
  style.onchange = () => {
    if (editor.isEditable) runAction(editor, { _tag: "Block", block: style.value as RichBlock })
  }
  more.onchange = () => {
    const item = more.value
    more.selectedIndex = 0
    if (!editor.isEditable) return
    if (item === "Link") {
      const href = window.prompt("Link address", editor.getAttributes("link").href ?? "https://")
      if (href !== null) runAction(editor, { _tag: "Link", href })
    } else if (item === "Bullets" || item === "Numbers" || item === "Divider") {
      runAction(editor, { _tag: item })
    }
  }
  for (const action of ["Table", "Checklist", "FocusEnd"] as const) {
    const selector = action === "FocusEnd" ? ".doc-end" : `#${action.toLowerCase()}`
    document.querySelector<HTMLElement>(selector)!.onclick = () => {
      if (editor.isEditable) runAction(editor, { _tag: action })
    }
  }
}

export function openGuest() {
  const url = new URL("./doc", location.href)
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:"
  // This tab's own name for the room: a refusal closes only the tab that made
  // the refused edit, and the guest's other tabs keep their queues.
  url.searchParams.set("origin", crypto.randomUUID())
  const title = document.getElementById("title")!
  const status = document.getElementById("status")!
  const toolbar = document.querySelector<HTMLElement>(".doc-toolbar")!
  const node = document.getElementById("editor")!
  const recovered = document.querySelector<HTMLDetailsElement>("#recovered")!
  let socket: WebSocket | undefined
  let replica: ReturnType<typeof bindReplica> | undefined
  let editor: Editor | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let delay = 500
  let paused = false
  let offline = false
  let refused = false
  let author: string | undefined
  // A state-vector diff would also send edits authored by other guests during
  // an outage. Retry only the exact local frames for which no receipt arrived.
  const pending: Uint8Array<ArrayBuffer>[] = []
  const reset = () => {
    const old = replica
    replica = undefined
    editor?.destroy()
    editor = undefined
    old?.cancel()
    old?.doc.destroy()
    toolbar.hidden = true
  }
  const waiting = () =>
    paused ||
    pending.length >= 64 ||
    pending.reduce((size, frame) => size + frame.length, 0) >= 4 * 1024 * 1024
  const warn = (event: BeforeUnloadEvent) => {
    if (pending.length) event.preventDefault()
  }
  window.addEventListener("beforeunload", warn)
  const render = () => {
    const edit = replica?.level === "edit" && !waiting() && socket?.readyState === WebSocket.OPEN
    if (editor && editor.isEditable !== edit) editor.setEditable(edit, false)
    toolbar.hidden = !edit
    status.textContent =
      waiting() || !socket
        ? "Reconnecting · Read only"
        : refused
          ? recovered.hidden
            ? "Change refused. Reloaded the shared copy."
            : "Change refused. Your earlier text is below to copy."
          : !edit
            ? "Viewing"
            : pending.length
              ? "Saving…"
              : offline
                ? "Editing · Waiting for Throne"
                : "Editing"
  }
  const connect = () => {
    const ws = new WebSocket(url)
    socket = ws
    ws.binaryType = "arraybuffer"
    let hello: Hello | undefined
    let loaded = false
    let sent = 0
    const flush = () => {
      if (paused || !loaded || ws.readyState !== WebSocket.OPEN) return
      while (sent < pending.length) ws.send(pending[sent++]!)
    }
    ws.onmessage = ({ data }) => {
      if (socket !== ws) return
      if (typeof data === "string") {
        const message = JSON.parse(data) as Control
        if (message.type === "hello") {
          hello = message
          document.title = title.textContent = hello.title
          return
        }
        if (message.type === "refused") {
          // A change the room had already received was refused later, perhaps
          // because it built on someone else's refused change. Keep this tab's
          // text where the guest can copy it before the shared copy replaces it.
          if (editor) {
            recovered.querySelector("textarea")!.value = editor.getText({ blockSeparator: "\n\n" })
            recovered.hidden = false
          }
          refused = true
          ws.close(4400)
          return
        }
        if (message.type === "status") {
          paused = message.paused
          offline = message.offline
          flush()
        }
        if (message.type === "received" && sent > 0) {
          sent--
          pending.shift()
        }
        if (loaded) render()
        return
      }
      if (!hello) return
      const frame = new Uint8Array(data as ArrayBuffer)
      const update = frame.subarray(1)
      if (loaded && replica) {
        const { doc, awareness } = replica
        if (frame[0] === 0) Y.applyUpdate(doc, update, awareness)
        if (frame[0] === 1) applyAwarenessUpdate(awareness, update, awareness)
        return
      }
      if (frame[0] !== 0) return
      reset()
      if (pending.length && (hello.level !== "edit" || hello.name !== author)) {
        pending.length = 0
        refused = true
      }
      author = hello.name
      const doc = new Y.Doc()
      Y.applyUpdate(doc, update)
      for (const local of pending) Y.applyUpdate(doc, local.subarray(1))
      loaded = true
      delay = 500
      replica = bindReplica(
        doc,
        hello.level,
        () => socket === ws && loaded,
        (tag, payload) => {
          if (!replica || replica.doc !== doc || socket !== ws || !loaded) return
          const bytes = new Uint8Array(payload.length + 1)
          bytes[0] = tag
          bytes.set(payload, 1)
          if (tag === 0) {
            refused = false
            pending.push(bytes)
            flush()
            render()
          } else if (ws.readyState === WebSocket.OPEN) ws.send(bytes)
        },
      )
      editor = createEditor(
        node,
        doc,
        replica.awareness,
        {
          id: "guest",
          guest: true,
          editable: hello.level === "edit" && !waiting(),
          placeholder: "Start writing…",
          byline: "",
        },
        { name: hello.name, color: "#3476c5" },
      )
      formatting(editor)
      flush()
      render()
    }
    ws.onclose = ({ code }) => {
      if (socket !== ws) return
      socket = undefined
      loaded = false
      replica?.cancel()
      if (code === 4403 || code === 4404 || code === 4001 || code === 4004) {
        reset()
        pending.length = 0
        status.textContent = "Access ended. Reload to sign in."
        return
      }
      render()
      if (code === 4400 || code === 1009 || code === 1007) {
        refused = true
        pending.length = 0
        status.textContent = "Change refused. Reloading the shared copy…"
      }
      timer = setTimeout(connect, delay)
      delay = Math.min(delay * 2, 15000)
    }
  }
  connect()
  return () => {
    window.removeEventListener("beforeunload", warn)
    clearTimeout(timer)
    const last = socket
    socket = undefined
    last?.close()
    reset()
  }
}
