/** The admin CLI as a process: the admin token and removing a bot. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { join } from "node:path"
import { hashToken } from "../src/index.ts"
import { type Harness, harness } from "./helpers.ts"

const root = join(import.meta.dir, "..", "..")
let h: Harness
beforeEach(async () => {
  h = await harness({ adminPort: 0 })
})
afterEach(() => h.close())

async function cli(...args: string[]) {
  const p = Bun.spawn([process.execPath, "cli/src/main.ts", ...args], {
    cwd: root,
    env: {
      PATH: process.env.PATH ?? "",
      THRONE_DATABASE_URL: h.address,
      THRONE_CHAT_DATA: join(h.dir, "chat-data"),
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ])
  return { out, err, code }
}

describe("chat admin-token and bot rm", () => {
  test("the token is printed once, opens the Admin API, and the next one replaces it", async () => {
    const first = await cli("admin-token")
    const token = /^THRONE_CHAT_ADMIN_TOKEN=(pa_\S+)\n$/.exec(first.out)?.[1] as string
    expect(token).toBeDefined()
    expect(first.err).toContain("shown once")
    expect(await h.store.setting("admin_token_hash")).toBe(hashToken(token))
    const overview = (bearer: string) =>
      fetch(`${h.adminUrl}/admin/v1/overview`, { headers: { Authorization: `Bearer ${bearer}` } })
    expect((await overview(token)).status).toBe(200)

    const second = await cli("admin-token")
    const next = /THRONE_CHAT_ADMIN_TOKEN=(pa_\S+)/.exec(second.out)?.[1] as string
    expect(next).not.toBe(token)
    expect((await overview(token)).status).toBe(401)
    expect((await overview(next)).status).toBe(200)
    // No listing shows it.
    expect((await cli("list")).out).not.toContain("pa_")

    await h.store.addBot("jess")
    expect((await cli("bot", "rm", "jess")).out).toBe("bot jess deleted\n")
    expect((await cli("bot", "rm", "jess")).code).toBe(1)
    expect(JSON.parse((await cli("list")).out).bots).toEqual([])
  })
})
