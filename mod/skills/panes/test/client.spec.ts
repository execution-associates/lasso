import { afterEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { createServer, type Server } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { request, socketDir, stepsInput } from "../src/client.ts"
import { paneDir, panesRoot } from "../src/paths.ts"

const servers: Server[] = []
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close()
  }
})

const unique = () => `test-${process.pid}-${Math.random().toString(36).slice(2, 8)}`

test("request asks the canvas's socket one JSON line and resolves with its answer", async () => {
  const pane = unique()
  const dir = socketDir(pane)
  mkdirSync(dir, { recursive: true })
  // A socket file nobody listens on, as a canvas that quit leaves behind: it is cleared out.
  const stale = join(dir, "1.sock")
  writeFileSync(stale, "")
  const live = join(dir, "2.sock")
  const server = createServer((socket) =>
    socket.on("data", (chunk) => {
      const asked = JSON.parse(chunk.toString())
      socket.write(`${JSON.stringify({ echo: asked })}\n`)
    }),
  )
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(live, resolve))
  const answer = await request(pane, "act", { steps: [{ ref: "a.submit", action: "select" }] })
  expect(answer).toEqual({
    echo: { tool: "act", input: { steps: [{ ref: "a.submit", action: "select" }] } },
  })
  expect(existsSync(live)).toBe(true)
})

test("request fails plainly when no canvas of that pane runs", async () => {
  await expect(request(unique(), "snapshot")).rejects.toThrow("no running canvas")
})

test("act takes a bare steps array or {steps}", () => {
  expect(stepsInput('[{"ref":"x","action":"select"}]')).toEqual({
    steps: [{ ref: "x", action: "select" }],
  })
  expect(stepsInput('{"steps":[]}')).toEqual({ steps: [] })
})

test("a pane is a name under the panes root, or a path", () => {
  const root = mkdtempSync(join(tmpdir(), "panes-root-"))
  const env = { LASSO_PANES_DIR: root }
  expect(panesRoot(env)).toBe(root)
  expect(paneDir("build", env)).toBe(join(root, "build"))
  expect(existsSync(join(root, "build"))).toBe(true)
  expect(paneDir(join(root, "elsewhere"), env)).toBe(join(root, "elsewhere"))
  expect(() => paneDir("no spaces", env)).toThrow("a pane's name")
  expect(panesRoot({ XDG_CACHE_HOME: "/c" })).toBe("/c/lasso/panes")
})
