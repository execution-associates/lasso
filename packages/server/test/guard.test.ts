import { expect, test } from "bun:test"
import { refuse } from "../src/guard.ts"

const request = (path: string, headers: Record<string, string>, method = "GET") =>
  new Request(`http://localhost${path}`, { method, headers })

test("an unknown host is refused, a known one goes on", () => {
  expect(refuse(request("/", { host: "evil.example" }))?.status).toBe(421)
  expect(refuse(request("/", {}))?.status).toBe(421)
  expect(refuse(request("/", { host: "localhost:8290" }))).toBeUndefined()
  expect(refuse(request("/", { host: "127.0.0.1:8290" }))).toBeUndefined()
})

test("on the access listener any host goes on, but one must be named", () => {
  expect(refuse(request("/", { host: "throne.example.com" }), false)).toBeUndefined()
  expect(refuse(request("/", {}), false)?.status).toBe(421)
})

test("an origin must be the page's own", () => {
  const host = "localhost:8290"
  expect(refuse(request("/api/fleet", { host, origin: "http://localhost:8290" }))).toBeUndefined()
  expect(refuse(request("/api/fleet", { host, origin: "https://evil.example" }))?.status).toBe(403)
  expect(refuse(request("/api/fleet", { host, origin: "http://localhost:9999" }))?.status).toBe(403)
  expect(refuse(request("/api/fleet", { host, origin: "null" }))?.status).toBe(403)
})

test("a link from another site opens a page and nothing else", () => {
  const cross = { host: "localhost:8290", "sec-fetch-site": "cross-site" }
  const navigate = { ...cross, "sec-fetch-mode": "navigate" }
  expect(refuse(request("/", navigate))).toBeUndefined()
  expect(refuse(request("/api/fleet", navigate))?.status).toBe(403)
  expect(refuse(request("/ws/term", navigate))?.status).toBe(403)
  expect(refuse(request("/", { ...navigate, upgrade: "websocket" }))?.status).toBe(403)
  expect(refuse(request("/", navigate, "POST"))?.status).toBe(403)
  expect(refuse(request("/app.js", { ...cross, "sec-fetch-mode": "no-cors" }))?.status).toBe(403)
})
