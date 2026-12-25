// The clipboard, both ways, as today's throne has it in its terminal
// (src/web/src/lib/terminal.ts): what is selected is copied, a program's OSC 52
// write is copied, and a file pasted or dropped goes to the agent's machine,
// leaving its path where it landed.

import { inClaude } from "../embed/marker.ts"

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
export const uploadPaste = (file: Blob, machine: string, name?: string): Promise<string> =>
  uploadPasteWithProgress(
    file instanceof File && name === undefined
      ? file
      : new File([file], name ?? "", { type: file.type }),
    machine,
    () => {},
  )

/** What one request to the server answered: its status and its JSON, or {} when it was not JSON. */
export interface PartAnswer {
  readonly status: number
  readonly body: { readonly [key: string]: unknown }
}

/** How the upload reaches the server, apart so a test can stand in for it. */
export interface UploadWire {
  readonly request: (method: string, url: string) => Promise<PartAnswer>
  /** Sends one part's bytes, calling `progress(sent)` as they go. */
  readonly send: (url: string, part: Blob, progress: (sent: number) => void) => Promise<PartAnswer>
  readonly wait: (ms: number) => Promise<void>
}

const parse = (text: string): PartAnswer["body"] => {
  try {
    const body = JSON.parse(text) as unknown
    return typeof body === "object" && body !== null ? (body as PartAnswer["body"]) : {}
  } catch {
    // Not JSON: a proxy's page, say. The status speaks for it.
    return {}
  }
}

const browserWire: UploadWire = {
  request: async (method, url) => {
    const answer = await fetch(url, { method })
    return { status: answer.status, body: parse(await answer.text()) }
  },
  // A fetch cannot say how far its body has got, so a part is an XMLHttpRequest.
  // Inside Claude there is only fetch (embed/shims.ts), so there a part is told when it is there.
  send: async (url, part, progress) => {
    if (inClaude()) {
      const answer = await fetch(url, {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: part,
      })
      progress(part.size)
      return { status: answer.status, body: parse(await answer.text()) }
    }
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest()
      request.open("PUT", url)
      request.setRequestHeader("content-type", "application/octet-stream")
      request.upload.addEventListener("progress", (event) => progress(event.loaded))
      request.addEventListener("load", () =>
        resolve({ status: request.status, body: parse(request.responseText) }),
      )
      request.addEventListener("error", () => reject(new TypeError("no connection")))
      request.addEventListener("abort", () => reject(new Error("upload cancelled")))
      request.send(part)
    })
  },
  wait: (ms) => new Promise((done) => setTimeout(done, ms)),
}

/** Why a request failed, in words: the server's own, or what its status means. */
const refusal = (answer: PartAnswer): string => {
  if (typeof answer.body.error === "string") return answer.body.error
  if (answer.status === 413) return "a part was refused as too large on the way to throne (413)"
  if (answer.status === 401 || answer.status === 403) {
    return `the sign-in lapsed (${answer.status}): reload to sign in again`
  }
  return `upload failed (${answer.status})`
}

/** Tries per part before giving up, and the wait before each try again. */
const tries = 5
const backoff = (attempt: number) => Math.min(1000 * 2 ** attempt, 15_000)

/**
 * Sends a file to `machine` (this one when "") in parts, so no single request
 * is bigger than any proxy in front of throne allows (Cloudflare takes 100 MB,
 * Bun 128 MiB), answering the absolute path it was written to there.
 * `progress(sent, total)` tells how far it has got. A part that fails on the
 * way is sent again; the server says how much it has, so nothing is sent twice
 * for nothing.
 */
export const uploadPasteWithProgress = async (
  file: File,
  machine: string,
  progress: (sent: number, total: number) => void,
  wire: UploadWire = browserWire,
): Promise<string> => {
  const query = new URLSearchParams({ size: String(file.size) })
  if (file.name) query.set("name", file.name)
  if (file.type) query.set("type", file.type)
  if (machine) query.set("machine", machine)
  const started = await wire.request("POST", `/api/paste-file/uploads?${query}`)
  const id = started.body.id
  const part = started.body.part
  if (started.status !== 201 || typeof id !== "string" || typeof part !== "number") {
    throw new Error(refusal(started))
  }
  const base = `/api/paste-file/uploads/${encodeURIComponent(id)}`
  try {
    let received = 0
    let failures = 0
    progress(0, file.size)
    while (received < file.size) {
      const offset = received
      let answer: PartAnswer | undefined
      let lost: unknown
      try {
        answer = await wire.send(
          `${base}?offset=${offset}`,
          file.slice(offset, Math.min(offset + part, file.size)),
          (sent) => progress(offset + sent, file.size),
        )
      } catch (error) {
        if (error instanceof Error && error.message === "upload cancelled") throw error
        lost = error
      }
      if (answer && answer.status === 200 && typeof answer.body.received === "number") {
        received = answer.body.received
        failures = 0
        progress(received, file.size)
        continue
      }
      // The server is missing a part, or one is still landing: go on from what it has.
      if (answer?.status === 409 && typeof answer.body.received === "number") {
        received = answer.body.received
      } else if (answer && answer.status < 500 && answer.status !== 408 && answer.status !== 429) {
        throw new Error(refusal(answer))
      }
      failures += 1
      if (failures >= tries) {
        if (answer) throw new Error(refusal(answer))
        throw lost instanceof Error ? lost : new Error(String(lost))
      }
      await wire.wait(backoff(failures - 1))
    }
    const finished = await wire.request("POST", `${base}/finish`)
    if (finished.status !== 200 || typeof finished.body.path !== "string") {
      throw new Error(refusal(finished))
    }
    return finished.body.path
  } catch (error) {
    // Best effort: the server sweeps anything left behind after an hour anyway.
    void wire.request("DELETE", base).catch(() => undefined)
    throw error
  }
}

/** The file a paste carries, unless it carries text too (text wins, as in today's throne). */
export const pastedFile = (data: DataTransfer | null): File | undefined => {
  if (!data || data.getData("text/plain")) return undefined
  return (
    Array.from(data.items)
      .find((item) => item.kind === "file")
      ?.getAsFile() ?? undefined
  )
}
