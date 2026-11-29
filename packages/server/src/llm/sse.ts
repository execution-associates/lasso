// Server-sent events, both ways: reading a provider's stream and writing the
// one a client gets.

export interface SseEvent {
  /** The `event:` field, when the stream names its events. */
  readonly event: string | undefined
  readonly data: string
}

/**
 * Reads events off a byte stream. Lines end in LF or CRLF, a blank line ends
 * an event, several `data:` lines join with a newline, and a last event with
 * no blank line after it still counts.
 */
export async function* parseSse(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<SseEvent, void, void> {
  const decoder = new TextDecoder()
  let buffer = ""
  let event: string | undefined
  let data: Array<string> = []

  const line = (text: string): SseEvent | undefined => {
    if (text === "") {
      if (data.length === 0) {
        event = undefined
        return undefined
      }
      const done = { event, data: data.join("\n") }
      event = undefined
      data = []
      return done
    }
    if (text.startsWith(":")) return undefined
    const colon = text.indexOf(":")
    const field = colon === -1 ? text : text.slice(0, colon)
    const rest = colon === -1 ? "" : text.slice(colon + 1)
    const value = rest.startsWith(" ") ? rest.slice(1) : rest
    if (field === "event") event = value
    else if (field === "data") data.push(value)
    return undefined
  }

  const reader = body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      for (;;) {
        const end = buffer.indexOf("\n")
        if (end === -1) break
        const text = buffer.slice(0, end).replace(/\r$/, "")
        buffer = buffer.slice(end + 1)
        const found = line(text)
        if (found) yield found
      }
    }
    buffer += decoder.decode()
    if (buffer !== "") line(buffer.replace(/\r$/, ""))
    const last = line("")
    if (last) yield last
  } finally {
    // Stops the provider's stream when the reader of this one goes away.
    await reader.cancel().catch(() => {})
  }
}

/** One event as it goes on the wire. */
export const sseFrame = (event: string, data: unknown): string =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`

export const sseHeaders: Readonly<Record<string, string>> = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache",
}
