// lasso's server: herdr-core's terminals over HTTP for lasso's own UI.
// Loopback only; other devices come in through a tunnel in front of it.
import { join, normalize } from "node:path"
import type { TerminalControl, TerminalNotice } from "@lasso/protocol"
import { FleetWatch } from "./fleet.ts"
import { refuse } from "./guard.ts"
import type { HcClient } from "./hc.ts"

interface Viewer {
  readonly terminal: string
  readonly cols: number
  readonly rows: number
  readonly observe: boolean
  hc?: HcClient | undefined
  channel?: number | undefined
  /** What arrived from the viewer before the attach answered. */
  early: Array<string | Buffer>
}

const port = Number(process.env.LASSO_PORT ?? 8290)
const uiDir = process.env.LASSO_UI_DIR ?? join(import.meta.dir, "../../ui/dist")
const fleet = new FleetWatch()
void fleet.start()

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  })

function fleetStream(request: Request): Response {
  const encoder = new TextEncoder()
  let stop = () => {}
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const unwatch = fleet.watch((value) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`))
      })
      const beat = setInterval(() => controller.enqueue(encoder.encode(": beat\n\n")), 15_000)
      stop = () => {
        unwatch()
        clearInterval(beat)
      }
      request.signal.addEventListener("abort", stop)
    },
    cancel() {
      stop()
    },
  })
  return new Response(body, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
  })
}

async function staticFile(pathname: string): Promise<Response> {
  const clean = normalize(pathname).replace(/^(\.\.[/\\])+/, "")
  const file = Bun.file(join(uiDir, clean === "/" ? "index.html" : clean))
  if (await file.exists()) return new Response(file)
  // The UI routes on the client, so an unknown path is the app.
  const index = Bun.file(join(uiDir, "index.html"))
  if (await index.exists()) return new Response(index)
  return new Response("the UI is not built", { status: 404 })
}

function onViewerMessage(viewer: Viewer, message: string | Buffer): void {
  const { hc, channel } = viewer
  if (!hc || channel === undefined) {
    viewer.early.push(message)
    return
  }
  if (typeof message !== "string") {
    if (!viewer.observe) hc.send(channel, 0, message)
    return
  }
  let control: TerminalControl
  try {
    control = JSON.parse(message)
  } catch {
    return
  }
  if (viewer.observe) return
  if (control.type === "resize") hc.resize(channel, control.cols, control.rows)
  else if (control.type === "focus") hc.focus(channel, control.focused)
}

const server = Bun.serve<Viewer>({
  hostname: "127.0.0.1",
  port,
  async fetch(request, bunServer) {
    const refusal = refuse(request)
    if (refusal) return refusal
    const url = new URL(request.url)

    if (url.pathname === "/ws/term") {
      const terminal = url.searchParams.get("t")
      if (!terminal) return new Response("no terminal", { status: 400 })
      const data: Viewer = {
        terminal,
        cols: Number(url.searchParams.get("cols") ?? 80),
        rows: Number(url.searchParams.get("rows") ?? 24),
        observe: url.searchParams.get("observe") === "1",
        early: [],
      }
      if (bunServer.upgrade(request, { data })) return undefined as unknown as Response
      return new Response("expected a websocket", { status: 400 })
    }
    if (url.pathname === "/api/fleet") {
      if (request.headers.get("accept")?.includes("text/event-stream")) {
        return fleetStream(request)
      }
      return json(fleet.snapshot())
    }
    if (url.pathname.startsWith("/api/")) return json({ error: "not found" }, 404)
    return staticFile(url.pathname)
  },
  websocket: {
    async open(ws) {
      const viewer = ws.data
      const hc = fleet.client()
      const closed = (reason: string) => {
        const notice: TerminalNotice = { type: "closed", reason }
        ws.send(JSON.stringify(notice))
        ws.close()
      }
      if (!hc) return closed("herdr-core is not connected")
      try {
        const attached = await hc.call<{ channel: number }>("terminal.attach", {
          terminal: viewer.terminal,
          cols: viewer.cols,
          rows: viewer.rows,
          observe: viewer.observe,
          history: 2000,
        })
        if (ws.readyState !== 1) {
          hc.close(attached.channel)
          return
        }
        viewer.hc = hc
        viewer.channel = attached.channel
        hc.open(attached.channel, {
          onData: (bytes) => {
            ws.send(bytes)
            hc.credit(attached.channel, bytes.byteLength)
          },
          onClose: (reason) => {
            viewer.channel = undefined
            const why = (reason as { reason?: string } | undefined)?.reason ?? "closed"
            if (ws.readyState === 1) closed(why)
          },
        })
        for (const message of viewer.early.splice(0)) onViewerMessage(viewer, message)
      } catch (error) {
        closed(error instanceof Error ? error.message : "attach failed")
      }
    },
    message(ws, message) {
      onViewerMessage(ws.data, message)
    },
    close(ws) {
      const { hc, channel } = ws.data
      if (hc && channel !== undefined) hc.close(channel)
    },
  },
})

console.log(`lasso listening on http://${server.hostname}:${server.port}`)
