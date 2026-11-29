// The clipboard, both ways, as today's lasso has it in its terminal
// (src/web/src/lib/terminal.ts): what is selected is copied, a program's OSC 52
// write is copied, and a file pasted or dropped goes to the agent's machine,
// leaving its path where it landed.

/** Writes text to the clipboard; without the async clipboard, through a throwaway field. */
export const writeClipboard = (text: string): void => {
  const fallback = () => {
    try {
      const field = document.createElement("textarea")
      field.value = text
      field.setAttribute("readonly", "")
      field.style.position = "fixed"
      field.style.opacity = "0"
      const focused = document.activeElement as HTMLElement | null
      document.body.append(field)
      field.select()
      document.execCommand("copy")
      field.remove()
      focused?.focus()
    } catch {
      // A locked-down page: nothing to copy with.
    }
  }
  try {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(fallback)
      return
    }
  } catch {
    // Clipboard access can throw where it is not allowed.
  }
  fallback()
}

/**
 * A clipboard write opened now for text that comes later: Safari takes a write
 * only inside the click or drag that asked for it, and a program's own copy
 * (OSC 52) arrives after the mouse is up. Called in the mouse's event, it
 * answers the function to hand the text to, or null where the browser has no
 * such write. With no text in `ms` the write is dropped and the clipboard
 * keeps what it had; text that comes later still is written the plain way.
 */
export const holdClipboard = (ms: number): ((text: string) => void) | null => {
  try {
    if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) return null
    let given: string | undefined
    let late = false
    let settle: (blob: Blob) => void = () => {}
    const blob = new Promise<Blob>((resolve, reject) => {
      settle = resolve
      setTimeout(() => {
        late = true
        reject(new DOMException("nothing was copied", "AbortError"))
      }, ms)
    })
    // Its refusal is the write's to report, never an unhandled rejection.
    blob.catch(() => {})
    navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]).catch(() => {
      if (given !== undefined) writeClipboard(given)
    })
    return (text) => {
      if (late) {
        writeClipboard(text)
        return
      }
      given = text
      settle(new Blob([text], { type: "text/plain" }))
    }
  } catch {
    return null
  }
}

/** The text an OSC 52 write carries (`<selection>;<base64>`), or null for a read or garbage. */
export const osc52Text = (data: string): string | null => {
  const semi = data.indexOf(";")
  const encoded = semi === -1 ? data : data.slice(semi + 1)
  if (encoded === "" || encoded === "?") return null
  try {
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
    return new TextDecoder().decode(bytes)
  } catch {
    return null
  }
}

/** The machine a terminal's address names (`box/t7`), or "" for this one. */
export const machineOfAddress = (address: string): string => {
  const slash = address.indexOf("/")
  return slash === -1 ? "" : address.slice(0, slash)
}

/** Sends a file to `machine` (this one when ""), answering the absolute path it was written to there. */
export const uploadPaste = async (file: Blob, machine: string, name?: string): Promise<string> => {
  const query = new URLSearchParams()
  const filename = name ?? (file instanceof File ? file.name : "")
  if (filename) query.set("name", filename)
  if (machine) query.set("machine", machine)
  const answer = await fetch(`/api/paste-file?${query}`, {
    method: "POST",
    body: file,
    headers: { "content-type": file.type || "application/octet-stream" },
  })
  const body = (await answer.json().catch(() => ({}))) as { path?: string; error?: string }
  if (!answer.ok || typeof body.path !== "string") {
    throw new Error(body.error ?? `upload failed (${answer.status})`)
  }
  return body.path
}

/**
 * `uploadPaste`, telling how far it has got: `progress(sent, total)` as the
 * bytes go (a fetch cannot say, so this one is an XMLHttpRequest).
 */
export const uploadPasteWithProgress = (
  file: File,
  machine: string,
  progress: (sent: number, total: number) => void,
): Promise<string> =>
  new Promise((resolve, reject) => {
    const query = new URLSearchParams()
    if (file.name) query.set("name", file.name)
    if (machine) query.set("machine", machine)
    const request = new XMLHttpRequest()
    request.open("POST", `/api/paste-file?${query}`)
    request.setRequestHeader("content-type", file.type || "application/octet-stream")
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) progress(event.loaded, event.total)
    })
    request.addEventListener("load", () => {
      let body: { path?: unknown; error?: unknown } = {}
      try {
        body = JSON.parse(request.responseText) as typeof body
      } catch {
        // Not JSON: a proxy's page, say. The status speaks for it.
      }
      if (request.status >= 200 && request.status < 300 && typeof body.path === "string") {
        resolve(body.path)
        return
      }
      reject(
        new Error(
          typeof body.error === "string" ? body.error : `upload failed (${request.status})`,
        ),
      )
    })
    request.addEventListener("error", () => reject(new Error("upload failed: no connection")))
    request.addEventListener("abort", () => reject(new Error("upload cancelled")))
    request.send(file)
  })

/** The file a paste carries, unless it carries text too (text wins, as in today's lasso). */
export const pastedFile = (data: DataTransfer | null): File | undefined => {
  if (!data || data.getData("text/plain")) return undefined
  return (
    Array.from(data.items)
      .find((item) => item.kind === "file")
      ?.getAsFile() ?? undefined
  )
}
