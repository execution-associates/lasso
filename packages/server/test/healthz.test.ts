import { expect, test } from "bun:test"
import type { AccessIdentity } from "../src/access.ts"
import { gateAccess, Health, serveHealth } from "../src/healthz.ts"

const header = "cf-access-jwt-assertion"
const person: AccessIdentity = { email: "admin@example.com", commonName: "" }
// Admits only the one good token, as the real verifier admits only a signed one.
const verify = async (token: string | null) => (token === "good" ? person : undefined)
const up = () => new Health(async () => undefined)

const through = (path: string, method = "GET", headers: Record<string, string> = {}) => {
  const request = new Request(`http://throne.example.com${path}`, { method, headers })
  return gateAccess(request, new URL(request.url), verify, up(), header)
}

test("on the access listener /healthz answers without an assertion", async () => {
  const answer = await through("/healthz")
  expect(answer).toBeInstanceOf(Response)
  const response = answer as Response
  expect(response.status).toBe(200)
  expect(await response.text()).toBe("ok")
  expect(response.headers.get("cache-control")).toBe("no-store")
  const head = (await through("/healthz", "HEAD")) as Response
  expect(head.status).toBe(200)
  expect(await head.text()).toBe("")
  expect(((await through("/healthz?probe=1")) as Response).status).toBe(200)
})

test("every other path, method or spelling still needs an assertion", async () => {
  for (const path of [
    "/",
    "/api/fleet",
    "/mcp",
    "/healthzX",
    "/healthz/",
    "/healthz/../api/fleet",
    "/healthz/%2e%2e/api/fleet",
    "/healthz%2f",
    "/HEALTHZ",
    "//healthz",
  ]) {
    const answer = await through(path)
    expect(answer).toBeInstanceOf(Response)
    expect((answer as Response).status).toBe(403)
  }
  for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
    expect(((await through("/healthz", method)) as Response).status).toBe(403)
  }
})

test("a verified assertion still reaches everything, /healthz included", async () => {
  expect(await through("/api/fleet", "GET", { [header]: "good" })).toEqual(person)
  expect(await through("/api/fleet", "GET", { [header]: "forged" })).toBeInstanceOf(Response)
  expect(((await through("/healthz", "GET", { [header]: "good" })) as Response).status).toBe(200)
})

test("503 when herdr-core is not reached, and the body never says ok", async () => {
  const down = new Health(() => Promise.reject(new Error("not connected")))
  const request = new Request("http://localhost/healthz")
  const response = (await serveHealth(request, new URL(request.url), down))!
  expect(response.status).toBe(503)
  expect(await response.text()).not.toContain("ok")
})

test("a hung herdr-core times out to unhealthy", async () => {
  const hung = new Health(() => new Promise(() => {}), Date.now, 20)
  expect(await hung.check()).toBe(false)
})

test("the probe runs at most once per few seconds however often it is asked", async () => {
  let calls = 0
  let clock = 1_000_000
  const health = new Health(
    async () => {
      calls++
    },
    () => clock,
  )
  await Promise.all([health.check(), health.check(), health.check()])
  expect(calls).toBe(1)
  clock += 1_000
  await health.check()
  expect(calls).toBe(1)
  clock += 10_000
  await health.check()
  expect(calls).toBe(2)
})
