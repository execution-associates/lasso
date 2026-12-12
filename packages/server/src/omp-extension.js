// Loaded by omp, not the server. Only the main session owns the socket. Keep
// one reply in memory so a newly opened Chat (or a restarted lasso) can join
// midway. No provider traffic, credentials or tool results cross the socket.
import { chmodSync, rmSync } from "node:fs"
import { join } from "node:path"

export default function lasso(pi) {
  const terminal = process.env.HC_TERMINAL_ID
  const url = process.env.LASSO_URL
  if (!terminal || !url) return
  const sessionId = (ctx) =>
    ctx.sessionManager
      .getSessionFile()
      ?.split("/")
      .pop()
      .replace(/\.jsonl$/, "")
  registerOmpAsks(pi, url, terminal, sessionId)

  let server
  let file
  let prompt
  let session
  let base = 0
  let events = []
  let message
  let index
  const stream = (event) => events.push({ type: "stream_event", event })
  const reset = () => {
    base += events.length
    events = []
    message = index = undefined
  }
  const socket = join(process.env.HOME, ".lasso", "omp", "chat", `${process.pid}.sock`)
  function bind(_, ctx) {
    if (ctx.agent.kind !== "main") return
    reset()
    prompt = undefined
    session = ctx
    file = ctx.sessionManager.getSessionFile()
    if (server) return
    rmSync(socket, { force: true })
    server = Bun.serve({
      unix: socket,
      fetch(request) {
        if (request.headers.get("x-lasso-terminal") !== terminal)
          return new Response(null, { status: 404 })
        const after = new URL(request.url).searchParams.get("after")
        if (after === null) return Response.json({ file })
        // The current selection, even before a first prompt or between turns.
        const model = session.model
        const next = base + events.length
        const from = Number(after)
        return Response.json({
          file,
          next,
          events: events.slice(from >= base && from <= next ? from - base : 0),
          ...(from <= base && prompt ? { prompt } : {}),
          ...(model
            ? {
                meta: {
                  model: `${model.provider}/${model.id}`,
                  effort: pi.getThinkingLevel() ?? null,
                  window: model.contextWindow ?? null,
                },
              }
            : {}),
        })
      },
    })
    chmodSync(socket, 0o600)
    server.unref()
  }
  for (const event of ["session_start", "session_switch", "session_branch", "session_clear"])
    pi.on(event, bind)
  pi.on("session_shutdown", (_, ctx) => {
    if (ctx.agent.kind !== "main" || !server) return
    server.stop(true)
    server = undefined
    rmSync(socket, { force: true })
  })

  // The chat's queue, taken between steps as the lasso mod takes it for Claude
  // Code, so a message sent while omp works reaches it mid-turn. lasso keeps
  // an untaken queue and types it in once omp is idle.
  const post = (path, body) =>
    fetch(`${url.replace(/\/+$/, "")}/api/chat-queue/mine/${path}`, {
      method: "POST",
      headers: { "x-lasso-terminal": terminal, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    })
  const tellTurn = (over) => void post("turn", { over }).catch(() => undefined)
  pi.on("agent_start", (_, ctx) => {
    if (ctx.agent.kind === "main") tellTurn(false)
  })
  pi.on("turn_end", async (_, ctx) => {
    if (ctx.agent.kind !== "main") return
    try {
      const response = await post("take", {})
      const { text } = response.ok ? await response.json() : {}
      if (typeof text !== "string" || !text.trim()) return
      // Taken from lasso's queue, so it must not be dropped: refused mid-turn, it follows the turn.
      await pi
        .sendUserMessage(text)
        .catch(() => pi.sendUserMessage(text, { deliverAs: "followUp" }))
    } catch {}
  })
  pi.on("agent_end", (event, ctx) => {
    if (ctx.agent.kind === "main" && !event?.willContinue) tellTurn(true)
  })

  function begin(one) {
    reset()
    // OMP assigns the JSONL entry id only after the last delta. The message's
    // own timestamp is present both here and in the saved assistant message.
    message = `omp:${one.timestamp}`
    stream({ type: "message_start", message: { id: message } })
  }
  pi.on("message_start", ({ message: one }, ctx) => {
    if (ctx.agent.kind !== "main") return
    file = ctx.sessionManager.getSessionFile()
    if (one.role === "user") {
      reset()
      prompt = (
        typeof one.content === "string"
          ? one.content
          : one.content
              .filter((b) => b.type === "text")
              .map((b) => b.text)
              .join("\n")
      ).slice(0, 32768)
    } else if (one.role === "assistant") begin(one)
  })
  pi.on("message_update", ({ message: one, assistantMessageEvent: delta }, ctx) => {
    if (ctx.agent.kind !== "main" || one.role !== "assistant" || !delta) return
    const kind = delta.type
    if (kind !== "text_delta" && kind !== "thinking_delta" && kind !== "toolcall_delta") return
    if (!message) begin(one)
    if (index === undefined || index !== delta.contentIndex) {
      index = delta.contentIndex
      const block = one.content[index]
      const content_block =
        kind === "toolcall_delta"
          ? { type: "tool_use", name: block?.name || "tool" }
          : { type: kind === "thinking_delta" ? "thinking" : "text" }
      stream({ type: "content_block_start", content_block })
    }
    const key =
      kind === "text_delta" ? "text" : kind === "thinking_delta" ? "thinking" : "partial_json"
    stream({ type: "content_block_delta", delta: { type: kind, [key]: delta.delta } })
  })
  pi.on("message_end", ({ message: one }, ctx) => {
    if (ctx.agent.kind !== "main" || one.role !== "assistant") return
    file = ctx.sessionManager.getSessionFile()
    prompt = undefined
    if (one.stopReason === "aborted" || one.stopReason === "error") {
      reset()
      events.push({ type: "result" })
    } else {
      events.push({ type: "assistant", message: { id: `omp:${one.timestamp}` } })
    }
  })
}
