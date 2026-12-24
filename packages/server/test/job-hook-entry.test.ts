// Public callbacks still pass through the host/origin guard.
import { expect, test } from "bun:test"
import { Health } from "../src/healthz.ts"
import { listenerEntry } from "../src/listener-entry.ts"

const health = new Health(async () => undefined)

const enter = (
  method: string,
  path: string,
  role: "access" | "local" | "bots" = "access",
  headers: Record<string, string> = {},
) => {
  const url = new URL(`https://throne.example${path}`)
  return listenerEntry(
    new Request(url, {
      method,
      headers: { host: url.host, ...headers },
      ...(method === "POST" ? { body: "{}" } : {}),
    }),
    url,
    role,
    { health, verify: async () => undefined },
  )
}

test("only exact MCP Events POSTs bypass Access and never enter on the bot listener", async () => {
  const path = `/hooks/mcp-events/${"a".repeat(41)}_-`
  expect(await enter("POST", path)).toEqual({ caller: undefined })
  expect(await enter("POST", path, "local", { host: "localhost" })).toEqual({ caller: undefined })
  expect(await enter("POST", path, "local", { host: "bad.invalid" })).toMatchObject({ status: 421 })
  expect(await enter("POST", path, "bots")).toMatchObject({ status: 404 })
  expect(await enter("POST", path, "access", { origin: "https://other.example" })).toMatchObject({
    status: 403,
  })
  for (const method of ["GET", "OPTIONS", "PUT", "DELETE"])
    expect(await enter(method, path)).toMatchObject({ status: 403 })
  for (const other of [
    path.slice(0, -1),
    path + "a",
    path + "/",
    path + "/child",
    path.replace("_", "+"),
    path.replace("_", "%5F"),
  ])
    expect(await enter("POST", other)).toMatchObject({ status: 403 })
})

test("a job's webhook enters the Access listener without an assertion, not neighboring paths", async () => {
  expect(await enter("POST", "/hooks/jobs/trg_65bfdd06705f4f4b")).toEqual({ caller: undefined })
  for (const [method, path] of [
    ["GET", "/hooks/jobs/trg_65bfdd06705f4f4b"],
    ["POST", "/hooks/jobs/abc"],
    ["POST", "/hooks/jobs/trg_x/../../api/secrets/values"],
    ["POST", "/hooks/bots/stub/job"],
    ["POST", "/api/jobs"],
  ] as const) {
    expect(await enter(method, path)).toMatchObject({ status: 403 })
  }
})
