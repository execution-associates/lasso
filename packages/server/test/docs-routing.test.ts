import { expect, test } from "bun:test"
import { listenerEntry } from "../src/listener-entry.ts"
import { Health } from "../src/healthz.ts"
import { accessHeader } from "../src/access.ts"

const identity = { email: "member@example.test", commonName: "" }
const health = new Health(async () => undefined)
async function route(
  role: "bots" | "access" | "local",
  headers: Record<string, string> = {},
  path = "/ws/docs/doc_A",
) {
  const url = new URL(path, "http://localhost:8290")
  const request = new Request(url, {
    headers: { host: url.host, upgrade: "websocket", origin: url.origin, ...headers },
  })
  return listenerEntry(request, url, role, {
    health,
    verify: async (token) => (token === "valid" ? identity : undefined),
  })
}

test("Docs upgrades use the listener's origin guard and Access identity and never enter through bots", async () => {
  for (const path of ["/ws/docs/", "/ws/docs/doc_A"]) {
    expect(await route("bots", {}, path)).toMatchObject({ status: 404 })
    expect(await route("access", {}, path)).toMatchObject({ status: 403 })
    expect(await route("local", { origin: "https://elsewhere.example" }, path)).toMatchObject({
      status: 403,
    })
    expect(
      await route("access", { origin: "https://elsewhere.example", [accessHeader]: "valid" }, path),
    ).toMatchObject({ status: 403 })
  }
  expect(await route("access", { [accessHeader]: "valid" })).toMatchObject({
    socket: { doc: "doc_A", caller: identity.email },
  })
  expect(await route("local")).toMatchObject({ socket: { doc: "doc_A", caller: "owner" } })
})
