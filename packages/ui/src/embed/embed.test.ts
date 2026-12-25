import { describe, expect, it } from "vitest"
import { Bridge } from "./bridge.ts"
import type { ToolAnswer } from "./host.ts"
import { outside } from "./links.ts"
import { bridgedFetch, bridgedWebSocket, readEvents } from "./shims.ts"

const told = (value: unknown): ToolAnswer => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
})

describe("throne's page inside Claude", () => {
  it("reads events split anywhere, their names and ids, and keeps an unfinished one", () => {
    const { events, rest } = readEvents("id: 4\nevent: ask\ndata: a\ndata: b\n\n: ping\n\ndata: c")
    expect(events).toEqual([{ type: "ask", id: "4", data: "a\nb" }])
    expect(readEvents(`${rest}\r\n\r\n`).events).toEqual([{ type: "message", id: "", data: "c" }])
  })

  it("gives links that leave the panel throne's own address", () => {
    const here = "https://x.claudemcpcontent.com/mcp_apps?a=1#/now"
    const origin = "https://throne.example.test"
    expect(outside("#/agent/t7", origin, here)).toBe(`${origin}/agent/t7`)
    expect(outside("/api/file/raw?path=a", origin, here)).toBe(`${origin}/api/file/raw?path=a`)
    expect(outside("https://example.com/x", origin, here)).toBe("https://example.com/x")
    expect(outside("javascript:alert(1)", origin, here)).toBe("")
  })

  it("asks once for what changes something, and again for what only reads", async () => {
    const calls: string[] = []
    const bridge = new Bridge(
      "t",
      () => {},
      async (args) => {
        calls.push(String(args.method ?? args.op))
        if (calls.length % 2 === 1) throw new Error("lost")
        return told({
          status: 200,
          headers: [["content-type", "application/json"]],
          size: 2,
          text: "{}",
        })
      },
    )
    const ask = bridgedFetch(bridge, fetch)
    expect((await ask("/api/fleet")).status).toBe(200)
    expect(calls).toEqual(["GET", "GET"])
    await expect(ask("/api/agents", { method: "DELETE" })).rejects.toThrow("lost")
    expect(calls).toHaveLength(3)
  })

  it("closes every socket when throne has let the page go, so each is opened anew", async () => {
    let polls = 0
    const bridge = new Bridge(
      "t",
      () => {},
      async (args) => {
        if (args.op !== "poll") return told({})
        polls++
        if (polls === 1) return told({ events: [{ seq: 1, id: opened, type: "open" }] })
        if (polls === 2) return told({ gone: true })
        return new Promise(() => {})
      },
    )
    let opened = ""
    const open = bridge.open.bind(bridge)
    bridge.open = (path, hear) => {
      const real = crypto.randomUUID
      crypto.randomUUID = () => (opened = real.call(crypto))
      try {
        return open(path, hear)
      } finally {
        crypto.randomUUID = real
      }
    }
    const Socket = bridgedWebSocket(bridge, WebSocket)
    const socket = new Socket(`ws://${location.host}/ws/term?t=t1`)
    const seen: string[] = []
    // Heard by listener: happy-dom calls an `on…` property itself, as no browser does.
    socket.addEventListener("open", () => seen.push("open"))
    await new Promise<void>((resolve) => {
      socket.addEventListener("close", ({ code }) => {
        seen.push(`close ${code}`)
        resolve()
      })
    })
    expect(seen).toEqual(["open", "close 1006"])
  })

  it("keeps a listener's mistake to itself: the others still hear", async () => {
    const reported: unknown[] = []
    const real = globalThis.reportError
    globalThis.reportError = (error) => void reported.push(error)
    try {
      const bridge = new Bridge(
        "t",
        () => {},
        async (args) => (args.op === "poll" ? told({ gone: true }) : told({})),
      )
      const heard = await new Promise<string>((resolve) => {
        bridge.open("/ws/mods?t=t1", () => {
          throw new Error("mine")
        })
        bridge.open("/ws/term?t=t1", (event) => resolve(event.type))
      })
      expect(heard).toBe("close")
      expect(reported).toHaveLength(1)
    } finally {
      globalThis.reportError = real
    }
  })
})
