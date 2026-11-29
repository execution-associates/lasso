import { expect, test } from "bun:test"
import { reachable } from "../src/api-browsers.ts"

test("a remote browser is reachable when its DevTools address answers /json/version", async () => {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) =>
      new URL(request.url).pathname === "/json/version"
        ? Response.json({ Browser: "Chrome/140" })
        : new Response("no", { status: 404 }),
  })
  try {
    expect(await reachable(`http://127.0.0.1:${server.port}`)).toBe(true)
    expect(await reachable(`ws://127.0.0.1:${server.port}/devtools/browser/x`)).toBe(true)
  } finally {
    server.stop(true)
  }
  expect(await reachable("http://127.0.0.1:9")).toBe(false)
  expect(await reachable(null)).toBe(false)
})
