// The Access listener's one door without an Access assertion: a job's
// webhook, which Cloudflare Access bypasses so outside services can call it.
import { expect, test } from "bun:test"
import { Health } from "../src/healthz.ts"
import { listenerEntry } from "../src/listener-entry.ts"

const health = new Health(async () => undefined)

const enter = (method: string, path: string) => {
  const url = new URL(`https://lasso.example${path}`)
  return listenerEntry(
    new Request(url, {
      method,
      headers: { host: url.host },
      ...(method === "POST" ? { body: "{}" } : {}),
    }),
    url,
    "access",
    { health, verify: async () => undefined },
  )
}

test("a job's webhook enters the Access listener without an assertion, and nothing else does", async () => {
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
