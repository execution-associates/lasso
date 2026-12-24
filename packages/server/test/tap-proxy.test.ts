import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ensureCertificates, routeOf } from "../src/tap-proxy.ts"

test("a CONNECT names where its tunnel goes", () => {
  expect(routeOf("CONNECT api.anthropic.com:443 HTTP/1.1\r\nHost: x\r\n\r\n")).toEqual({
    kind: "connect",
    host: "api.anthropic.com",
    port: 443,
  })
  expect(routeOf("CONNECT [::1]:8080 HTTP/1.1\r\n\r\n")).toEqual({
    kind: "connect",
    host: "::1",
    port: 8080,
  })
})

test("a plain http:// request is passed on in origin form, without the proxy's own headers", () => {
  const route = routeOf(
    "GET http://example.com:8081/a?b=1 HTTP/1.1\r\nHost: example.com\r\nProxy-Connection: keep-alive\r\nProxy-Authorization: x\r\n\r\n",
  )
  expect(route).toEqual({
    kind: "http",
    host: "example.com",
    port: 8081,
    head: "GET /a?b=1 HTTP/1.1\r\nHost: example.com\r\n\r\n",
  })
  expect(routeOf("GET http://example.com HTTP/1.1\r\n\r\n")).toMatchObject({
    port: 80,
    head: "GET / HTTP/1.1\r\n\r\n",
  })
})

test("anything else is not a proxy request", () => {
  expect(routeOf("GET /healthz HTTP/1.1\r\n\r\n")).toBeUndefined()
  expect(routeOf("CONNECT nowhere HTTP/1.1\r\n\r\n")).toBeUndefined()
})

const hasOpenssl = Bun.which("openssl") !== null

test.if(hasOpenssl)(
  "throne's authority may sign for api.anthropic.com only, and its keys stay private",
  () => {
    const dir = join(mkdtempSync(join(tmpdir(), "tap-")), "tap")
    try {
      const certs = ensureCertificates(dir)
      const run = (args: Array<string>) =>
        Bun.spawnSync(["openssl", ...args], { stdout: "pipe", stderr: "pipe" })
      const constraints = run(["x509", "-in", certs.ca, "-noout", "-ext", "nameConstraints"])
      expect(constraints.stdout.toString()).toContain("DNS:api.anthropic.com")
      expect(run(["verify", "-CAfile", certs.ca, certs.cert]).exitCode).toBe(0)
      expect(statSync(dir).mode & 0o777).toBe(0o700)
      expect(statSync(join(dir, "ca.key")).mode & 0o777).toBe(0o600)
      expect(statSync(certs.key).mode & 0o777).toBe(0o600)
      // Started again, it keeps the authority agents already trust.
      const before = readFileSync(certs.ca, "utf8")
      const again = ensureCertificates(dir)
      expect(readFileSync(again.ca, "utf8")).toBe(before)
      expect(run(["verify", "-CAfile", again.ca, again.cert]).exitCode).toBe(0)
    } finally {
      rmSync(join(dir, ".."), { recursive: true, force: true })
    }
  },
)
