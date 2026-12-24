import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HcClient, HcError, isFocusReport, Kind } from "../src/hc.ts"

// A stand-in core: plain-mode hello, then frames.
const dir = mkdtempSync(join(tmpdir(), "throne-hc-"))
const path = join(dir, "core.sock")
const sent: Array<{ channel: number; kind: number; payload: Buffer }> = []
let peer: Socket | undefined

const frame = (channel: number, kind: number, payload: Buffer | string) => {
  const body = Buffer.from(payload)
  const header = Buffer.alloc(9)
  header.writeUInt32LE(channel, 0)
  header.writeUInt8(kind, 4)
  header.writeUInt32LE(body.length, 5)
  return Buffer.concat([header, body])
}

const server = createServer((socket) => {
  peer = socket
  let framed = false
  let buffer = Buffer.alloc(0)
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    if (!framed) {
      const newline = buffer.indexOf(0x0a)
      if (newline < 0) return
      buffer = buffer.subarray(newline + 1)
      framed = true
      const hello = { version: "test", core: { id: "c", name: "fake" }, features: [], framed: true }
      // The reply and the first frame in one write: the client must split them.
      socket.write(
        Buffer.concat([
          Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id: 0, result: hello })}\n`),
          frame(7, Kind.Data, "early"),
        ]),
      )
    }
    while (buffer.length >= 9) {
      const length = buffer.readUInt32LE(5)
      if (buffer.length < 9 + length) return
      const channel = buffer.readUInt32LE(0)
      const kind = buffer.readUInt8(4)
      const payload = Buffer.from(buffer.subarray(9, 9 + length))
      buffer = buffer.subarray(9 + length)
      sent.push({ channel, kind, payload })
      if (channel !== 0 || kind !== Kind.Data) continue
      const call = JSON.parse(payload.toString()) as { id: number; method: string }
      const reply =
        call.method === "fail"
          ? {
              error: {
                code: -32000,
                message: "no terminal t9",
                data: { kind: "not_found", hint: "h" },
              },
            }
          : { result: { echoed: call.method } }
      const bytes = frame(0, Kind.Data, JSON.stringify({ jsonrpc: "2.0", id: call.id, ...reply }))
      // Split mid-frame, to prove reassembly.
      socket.write(bytes.subarray(0, 5))
      setTimeout(() => socket.write(bytes.subarray(5)), 5)
    }
  })
})
await new Promise<void>((resolve) => server.listen(path, resolve))

afterAll(() => {
  server.close()
  rmSync(dir, { recursive: true, force: true })
})

test("hello, calls, errors, streams and control frames", async () => {
  const hc = await HcClient.connect(path)
  expect(hc.hello.core.name).toBe("fake")

  expect(await hc.call("terminal.list")).toEqual({ echoed: "terminal.list" })
  const failure = await hc.call("fail").catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(HcError)
  expect((failure as HcError).kind).toBe("not_found")

  // A frame that arrived before anyone listened on its channel is kept.
  const got: Array<string> = []
  let closed: unknown
  hc.open(7, {
    onData: (bytes) => got.push(Buffer.from(bytes).toString()),
    onClose: (reason) => (closed = reason),
  })
  expect(got).toEqual(["early"])
  peer?.write(frame(7, Kind.Data, "later"))
  peer?.write(frame(7, Kind.Close, JSON.stringify({ reason: "exited" })))
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(got).toEqual(["early", "later"])
  expect(closed).toEqual({ reason: "exited" })

  hc.resize(7, 120, 40)
  hc.credit(7, 1024)
  hc.focus(7, true)
  await new Promise((resolve) => setTimeout(resolve, 30))
  const resize = sent.find((one) => one.kind === Kind.Resize)
  expect([resize?.payload.readUInt16LE(0), resize?.payload.readUInt16LE(2)]).toEqual([120, 40])
  expect(sent.find((one) => one.kind === Kind.Credit)?.payload.readUInt32LE(0)).toBe(1024)
  expect(sent.find((one) => one.kind === Kind.Focus)?.payload[0]).toBe(1)

  // When the core goes, calls in flight fail and streams close.
  let dropped = false
  hc.open(8, { onData: () => {}, onClose: () => (dropped = true) })
  let disconnected = false
  hc.onDisconnect = () => (disconnected = true)
  peer?.destroy()
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(dropped).toBe(true)
  expect(disconnected).toBe(true)
  expect(hc.call("terminal.list")).rejects.toThrow()
})

test("a viewer's focus reports are told from what a person types", () => {
  const bytes = (text: string) => new TextEncoder().encode(text)
  expect(isFocusReport(bytes("\x1b[I"))).toBe(true)
  expect(isFocusReport(bytes("\x1b[O"))).toBe(true)
  expect(isFocusReport(bytes("I"))).toBe(false)
  expect(isFocusReport(bytes("\x1b[A"))).toBe(false)
  expect(isFocusReport(bytes("\x1b[Ia"))).toBe(false)
  expect(isFocusReport(bytes("\x1b"))).toBe(false)
})
