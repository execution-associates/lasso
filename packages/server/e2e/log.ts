import assert from "node:assert/strict"
import { join } from "node:path"
import type { System } from "./system.ts"

interface Hit {
  id: number
  from: string
  to: string
  title?: string
  state: string
  snippet: string
}
interface Whole extends Hit {
  untrusted: boolean
  text: string
  data?: { arguments?: { query?: string } }
}

/** An agent's calls through the gateway are kept, found by another program and in the app, by the settings made there. */
export async function run(s: System) {
  const { base, page } = s
  const add = (id: string) =>
    s.tool("set_gateway_server", {
      id,
      name: `Trees of ${id}`,
      description: "Trees",
      enabled: true,
      transport: "stdio",
      command: process.execPath,
      args: [join(import.meta.dir, "log-peer.ts")],
      auth: "none",
      mode: "shared",
    })
  const call = (id: string, tool: string, query: string) =>
    s.tool("call_gateway_tool", { id, tool, arguments: { query } })
  const find = async (query: string) =>
    (await s.tool<{ entries: Hit[] }>("search_log", { query })).entries
  const found = (query: string) =>
    s.until(async () => {
      const entries = await find(query)
      return entries.length > 0 && entries
    }, `${query} in the log`)

  await add("north")
  await call("north", "find_tree", "sequoia")
  const [first] = await found("sequoia")
  assert.equal(first!.to, "server:north")
  const whole = await s.tool<Whole>("read_log", { id: first!.id })
  assert.equal(whole.untrusted, true)
  assert.equal(whole.text, '{"find_tree":"sequoia grows here"}')
  assert.equal(whole.data?.arguments?.query, "sequoia")

  // A credential tool leaves its name, and nothing it was asked or said.
  await call("north", "secret_get", "mangrove")
  const [named] = await found("secret_get")
  assert.equal(named!.state, "names")
  assert.deepEqual(await find("mangrove"), [])

  // In the app: found by its words, opened in place.
  await page.goto(`${base}/jobs`)
  await page.click('.jobs-tabs a[href="/log"]')
  await page.waitForSelector(".log-entry")
  await page.type(".log-search", "sequoia")
  await page.waitForFunction(() => document.querySelectorAll(".log-entry").length === 1)
  await page.click(".log-open")
  await page.waitForFunction(() =>
    document.querySelector(".log-detail")?.textContent?.includes("sequoia grows here"),
  )

  // Settings: one server off, something kept out. Both hold from the next call.
  const choose = (server: string, label: string) =>
    page.evaluate(
      (server, label) => {
        const row = [...document.querySelectorAll(".log-server")].find((one) =>
          one.textContent?.includes(server),
        )
        const button = [...(row?.querySelectorAll("button") ?? [])].find(
          (one) => one.textContent === label,
        )
        if (!button) throw new Error(`no ${label} for ${server}`)
        button.click()
      },
      server,
      label,
    )
  await page.goto(`${base}/settings/server/log`)
  await page.waitForSelector(".log-server")
  await choose("Trees of north", "Off")
  await page.type('.log-exclusions [aria-label="What to keep out"]', "redwood")
  await page.click('.log-exclusions button[type="submit"]')
  await page.waitForSelector('[aria-label="Remove redwood"]')
  await s.until(
    async () =>
      (await s.tool<{ servers: Record<string, string> }>("get_log_settings", {})).servers.north ===
      "off",
    "north switched off",
  )
  await call("north", "find_tree", "cypress")
  // A server added now is kept without being asked for.
  await add("south")
  await call("south", "find_tree", "redwood")
  await call("south", "find_tree", "juniper")
  await found("juniper")
  assert.deepEqual(await find("cypress"), [])
  assert.deepEqual(await find("redwood"), [])
  const { entries } = await s.tool<{ entries: Hit[] }>("search_log", { source: "mcp:south" })
  assert.deepEqual(
    entries.map((one) => one.state),
    ["full", "excluded"],
  )

  // It is all still there for a new process.
  await s.restart()
  assert.equal((await find("sequoia")).length, 1)
}
