import { expect, test } from "bun:test"
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BotSpec } from "@lasso/protocol"
import { connectBot, type ProvisionSettings } from "../src/provision.ts"

const bot = (folder: string, more: Partial<BotSpec> = {}): BotSpec => ({
  name: "jess",
  folder,
  machine: null,
  model: null,
  channel: null,
  args: [],
  ownMcpOnly: true,
  shellSandbox: false,
  shellHosts: [],
  autostart: true,
  sandbox: false,
  forwards: [],
  env: {},
  ...more,
})

function services() {
  const calls: Array<string> = []
  const known = new Set<string>()
  let minted = 0
  const fetcher = async (url: string, init?: RequestInit) => {
    const { pathname, port } = new URL(url)
    const method = init?.method ?? "GET"
    calls.push(
      `${port} ${method} ${pathname} ${init?.headers ? (init.headers as Record<string, string>).authorization : ""}`,
    )
    const collection = pathname.includes("/bots") ? "bot" : "agent"
    if (method === "POST" && (pathname.endsWith("/bots") || pathname.endsWith("/agents"))) {
      const key = `${port}:${JSON.parse(String(init?.body)).name}`
      if (known.has(key)) return Response.json({ error: "exists" }, { status: 409 })
      known.add(key)
      return Response.json({ [collection]: { name: "jess", token: `tok-${++minted}` } })
    }
    if (method === "POST" && pathname.endsWith("/token")) {
      return Response.json({ token: `tok-${++minted}` })
    }
    return Response.json({ ok: true })
  }
  return { calls, fetcher, known }
}

const settings = (channel: string): ProvisionSettings => ({
  parley: {
    admin: "http://127.0.0.1:8788/admin/v1",
    token: "pa_admin",
    url: "http://127.0.0.1:8787",
    channel,
    owner: "Stephan",
  },
  gate: {
    admin: "http://127.0.0.1:8731/admin/v1",
    token: "ga_admin",
    url: "http://127.0.0.1:8730/mcp",
  },
})

test("connecting writes both entries, keeps the bot's own, and is the owner's", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-provision-"))
  await writeFile(
    join(folder, ".mcp.json"),
    JSON.stringify({ mcpServers: { mine: { command: "x" } }, other: 1 }),
  )
  const { calls, fetcher } = services()
  const done = await connectBot(bot(folder), settings("/usr/local/bin/parley-channel"), fetcher)
  expect(done).toEqual({ parley: true, gate: true, forwards: [8787, 8730] })

  const file = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect(file.other).toBe(1)
  expect(file.mcpServers.mine).toEqual({ command: "x" })
  expect(file.mcpServers.parley).toEqual({
    command: "/usr/local/bin/parley-channel",
    args: [],
    env: { PARLEY_URL: "http://127.0.0.1:8787", PARLEY_BOT_TOKEN: "tok-1" },
  })
  expect(file.mcpServers.gate).toEqual({
    type: "http",
    url: "http://127.0.0.1:8730/mcp",
    headers: { Authorization: "Bearer tok-2" },
  })
  expect((await stat(join(folder, ".mcp.json"))).mode & 0o777).toBe(0o600)
  expect(calls).toContain("8788 PUT /admin/v1/grants/Stephan/jess Bearer pa_admin")
  expect(calls.every((call) => !call.includes("tok-"))).toBe(true)
})

test("connecting again changes nothing and replaces no token", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-provision-"))
  const { calls, fetcher } = services()
  await connectBot(bot(folder), settings("/x"), fetcher)
  const before = await readFile(join(folder, ".mcp.json"), "utf8")
  const count = calls.length
  await connectBot(bot(folder), settings("/x"), fetcher)
  expect(await readFile(join(folder, ".mcp.json"), "utf8")).toBe(before)
  expect(calls.length).toBe(count)
})

test("a bot the service already knows, with no entry in the folder, gets a replaced token", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-provision-"))
  const { fetcher, known } = services()
  known.add("8788:jess")
  known.add("8731:jess")
  await connectBot(bot(folder), settings("/x"), fetcher)
  const file = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect(file.mcpServers.parley.env.PARLEY_BOT_TOKEN).toBe("tok-1")
  expect(file.mcpServers.gate.headers.Authorization).toBe("Bearer tok-2")
})

test("a sandboxed bot carries the channel in its folder", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-provision-"))
  const channel = join(folder, "fake-channel")
  await writeFile(channel, "#!/bin/sh\n")
  const { fetcher } = services()
  await connectBot(bot(folder, { sandbox: true }), settings(channel), fetcher)
  const file = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect(file.mcpServers.parley.command).toBe("/home/dev/bot/.lasso/parley-channel")
  expect((await stat(join(folder, ".lasso", "parley-channel"))).mode & 0o111).not.toBe(0)
})

test("only what is configured is connected", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-provision-"))
  const { fetcher } = services()
  const { gate } = settings("/x")
  expect(await connectBot(bot(folder), { ...(gate ? { gate } : {}) }, fetcher)).toEqual({
    parley: false,
    gate: true,
    forwards: [8730],
  })
})
