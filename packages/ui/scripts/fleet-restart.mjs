// Run with node --test scripts/fleet-restart.mjs in the UI sandbox.
import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer as http } from "node:http"
import { once } from "node:events"
import { createServer } from "vite"

test("a backend restart closes the proxied event stream so EventSource can reconnect", async () => {
  const backend = http((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.write("data: ready\n\n")
  })
  backend.listen(0, "127.0.0.1")
  await once(backend, "listening")
  process.env.THRONE_BACKEND = `http://127.0.0.1:${backend.address().port}`
  const vite = await createServer({
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  try {
    await vite.listen()
    const response = await fetch(`http://127.0.0.1:${vite.httpServer.address().port}/api/fleet`, {
      headers: { accept: "text/event-stream" },
      signal: AbortSignal.timeout(3000),
    })
    const reader = response.body.getReader()
    assert.equal(new TextDecoder().decode((await reader.read()).value), "data: ready\n\n")
    backend.closeAllConnections()
    try {
      assert.equal((await reader.read()).done, true)
    } catch (error) {
      if (error.cause?.code !== "UND_ERR_SOCKET") throw error
    }
  } finally {
    backend.closeAllConnections()
    backend.close()
    await vite.close()
  }
})
