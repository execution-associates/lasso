import { expect, test } from "bun:test"
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BotSpec } from "@lasso/protocol"
import { connectBot, ProvisionError, type ProvisionSettings } from "../src/provision.ts"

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

/** Gate's admin API, faked; parley's inbox, an in-process function. */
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
    if (method === "POST" && pathname.endsWith("/agents")) {
      const key = `${port}:${JSON.parse(String(init?.body)).name}`
      if (known.has(key)) return Response.json({ error: "exists" }, { status: 409 })
      known.add(key)
      return Response.json({ agent: { name: "jess", token: `gtok-${++minted}` } })
    }
    if (method === "POST" && pathname.endsWith("/token")) {
      return Response.json({ token: `gtok-${++minted}` })
    }
    return Response.json({ ok: true })
  }
  const inboxes: Array<{ name: string; keep: string | undefined }> = []
  const valid = new Set<string>()
  let tokens = 0
  const inbox = (name: string, keep?: string) => {
    inboxes.push({ name, keep })
    if (keep && valid.has(keep)) return keep
    const token = `pb_${++tokens}`
    valid.add(token)
    return token
  }
  return { calls, fetcher, known, inbox, inboxes, valid }
}

const settings = (
  relay: string,
  inbox: (name: string, keep?: string) => string,
  sandboxUrl?: string,
): ProvisionSettings => ({
  parley: { inbox, url: "http://127.0.0.1:8390", sandboxUrl, relay },
  gate: {
    admin: "http://127.0.0.1:8731/admin/v1",
    token: "ga_admin",
    url: "http://127.0.0.1:8730/mcp",
  },
})

test("connecting writes both entries, keeps the bot's own, and points the relay at lasso", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-provision-"))
  await writeFile(
    join(folder, ".mcp.json"),
    JSON.stringify({ mcpServers: { mine: { command: "x" } }, other: 1 }),
  )
  const { calls, fetcher, inbox, inboxes } = services()
  const done = await connectBot(bot(folder), settings("/opt/lasso/parley-relay", inbox), fetcher)
  expect(done).toEqual({ parley: true, gate: true, forwards: [8390, 8730] })

  const file = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect(file.other).toBe(1)
  expect(file.mcpServers.mine).toEqual({ command: "x" })
  expect(file.mcpServers.parley).toEqual({
    command: "/opt/lasso/parley-relay",
    args: [],
    env: { PARLEY_URL: "http://127.0.0.1:8390", PARLEY_BOT_TOKEN: "pb_1" },
  })
  expect(file.mcpServers.gate).toEqual({
    type: "http",
    url: "http://127.0.0.1:8730/mcp",
    headers: { Authorization: "Bearer gtok-1" },
  })
  expect((await stat(join(folder, ".mcp.json"))).mode & 0o777).toBe(0o600)
  expect(inboxes).toEqual([{ name: "jess", keep: undefined }])
  expect(calls.every((call) => !call.includes("tok-"))).toBe(true)
})

test("connecting again keeps both tokens and changes nothing", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-provision-"))
  const { calls, fetcher, inbox, inboxes } = services()
  await connectBot(bot(folder), settings("/x", inbox), fetcher)
  const before = await readFile(join(folder, ".mcp.json"), "utf8")
  const count = calls.length
  await connectBot(bot(folder), settings("/x", inbox), fetcher)
  expect(await readFile(join(folder, ".mcp.json"), "utf8")).toBe(before)
  expect(calls.length).toBe(count)
  expect(inboxes.at(-1)).toEqual({ name: "jess", keep: "pb_1" })
})

test("a relay that pointed at a standalone parley is moved to lasso, with its token", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-provision-"))
  const { fetcher, inbox, valid } = services()
  valid.add("pb_imported")
  await writeFile(
    join(folder, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        parley: {
          command: "/usr/local/bin/parley-relay",
          env: { PARLEY_URL: "http://127.0.0.1:8787", PARLEY_BOT_TOKEN: "pb_imported" },
        },
      },
    }),
  )
  await connectBot(bot(folder), settings("/opt/lasso/parley-relay", inbox), fetcher)
  const file = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect(file.mcpServers.parley).toEqual({
    command: "/opt/lasso/parley-relay",
    args: [],
    env: { PARLEY_URL: "http://127.0.0.1:8390", PARLEY_BOT_TOKEN: "pb_imported" },
  })
})

test("a token that is no longer the bot's is replaced, and gate's too when its entry is missing", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-provision-"))
  const { fetcher, known, inbox } = services()
  known.add("8731:jess")
  await writeFile(
    join(folder, ".mcp.json"),
    JSON.stringify({ mcpServers: { parley: { env: { PARLEY_BOT_TOKEN: "pb_stale" } } } }),
  )
  await connectBot(bot(folder), settings("/x", inbox), fetcher)
  const file = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect(file.mcpServers.parley.env.PARLEY_BOT_TOKEN).toBe("pb_1")
  expect(file.mcpServers.gate.headers.Authorization).toBe("Bearer gtok-1")
})

test("a sandboxed bot carries the relay in its folder and reaches lasso's bots listener", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-provision-"))
  const relay = join(folder, "fake-relay")
  await writeFile(relay, "#!/bin/sh\n")
  const { fetcher, inbox } = services()
  const done = await connectBot(
    bot(folder, { sandbox: true }),
    settings(relay, inbox, "http://127.0.0.1:8397"),
    fetcher,
  )
  expect(done.forwards).toEqual([8397, 8730])
  const file = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect(file.mcpServers.parley.command).toBe("/home/dev/bot/.lasso/parley-relay")
  expect(file.mcpServers.parley.env.PARLEY_URL).toBe("http://127.0.0.1:8397")
  expect((await stat(join(folder, ".lasso", "parley-relay"))).mode & 0o111).not.toBe(0)
})

test("a sandboxed bot is never given lasso's local listener", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-provision-"))
  const { fetcher, inbox, inboxes } = services()
  await expect(
    connectBot(bot(folder, { sandbox: true }), settings("/x", inbox), fetcher),
  ).rejects.toThrow(ProvisionError)
  expect(inboxes).toEqual([])
})

test("only what is configured is connected", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-provision-"))
  const { fetcher, inbox } = services()
  const { gate } = settings("/x", inbox)
  expect(await connectBot(bot(folder), { gate }, fetcher)).toEqual({
    parley: false,
    gate: true,
    forwards: [8730],
  })
})
