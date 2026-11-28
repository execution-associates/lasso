import { expect, test } from "bun:test"
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BotSpec } from "@lasso/protocol"
import { localFolder } from "../src/folder.ts"
import { connectBot, ProvisionError, type ProvisionSettings } from "../src/provision.ts"

const bot = (folder: string, more: Partial<BotSpec> = {}): BotSpec => ({
  name: "jess",
  folder,
  machine: null,
  model: null,
  channel: null,
  args: [],
  ownMcpOnly: true,
  autostart: true,
  ...more,
})

/** Gate's admin API, faked; chat's inbox, an in-process function. */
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
  remoteUrl?: string,
): ProvisionSettings => ({
  chat: { inbox, url: "http://127.0.0.1:8390", remoteUrl, relay },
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
  const done = await connectBot(
    bot(folder),
    settings("/opt/lasso/lasso-chat-relay", inbox),
    localFolder(folder),
    fetcher,
  )
  expect(done).toEqual({ chat: true, gate: true })

  const file = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect(file.other).toBe(1)
  expect(file.mcpServers.mine).toEqual({ command: "x" })
  expect(file.mcpServers["lasso-chat"]).toEqual({
    command: "/opt/lasso/lasso-chat-relay",
    args: [],
    env: { LASSO_CHAT_URL: "http://127.0.0.1:8390", LASSO_CHAT_TOKEN: "pb_1" },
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
  await connectBot(bot(folder), settings("/x", inbox), localFolder(folder), fetcher)
  const before = await readFile(join(folder, ".mcp.json"), "utf8")
  const count = calls.length
  await connectBot(bot(folder), settings("/x", inbox), localFolder(folder), fetcher)
  expect(await readFile(join(folder, ".mcp.json"), "utf8")).toBe(before)
  expect(calls.length).toBe(count)
  expect(inboxes.at(-1)).toEqual({ name: "jess", keep: "pb_1" })
})

test("an entry under the chat's former name is moved to lasso-chat, with its token", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-provision-"))
  const { fetcher, inbox, valid } = services()
  valid.add("pb_kept")
  await writeFile(
    join(folder, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        parley: {
          command: "/usr/local/bin/parley-relay",
          env: { PARLEY_URL: "http://127.0.0.1:8787", PARLEY_BOT_TOKEN: "pb_kept" },
        },
        mine: { command: "my-server" },
      },
    }),
  )
  await connectBot(
    bot(folder),
    settings("/opt/lasso/lasso-chat-relay", inbox),
    localFolder(folder),
    fetcher,
  )
  const file = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect(file.mcpServers.parley).toBeUndefined()
  expect(file.mcpServers.mine).toEqual({ command: "my-server" })
  expect(file.mcpServers["lasso-chat"]).toEqual({
    command: "/opt/lasso/lasso-chat-relay",
    args: [],
    env: { LASSO_CHAT_URL: "http://127.0.0.1:8390", LASSO_CHAT_TOKEN: "pb_kept" },
  })
})

test("a token that is no longer the bot's is replaced, and gate's too when its entry is missing", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-provision-"))
  const { fetcher, known, inbox } = services()
  known.add("8731:jess")
  await writeFile(
    join(folder, ".mcp.json"),
    JSON.stringify({ mcpServers: { "lasso-chat": { env: { LASSO_CHAT_TOKEN: "pb_stale" } } } }),
  )
  await connectBot(bot(folder), settings("/x", inbox), localFolder(folder), fetcher)
  const file = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect(file.mcpServers["lasso-chat"].env.LASSO_CHAT_TOKEN).toBe("pb_1")
  expect(file.mcpServers.gate.headers.Authorization).toBe("Bearer gtok-1")
})

test("a bot on another machine carries the relay in its folder there and reaches lasso's bots listener", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-provision-"))
  const relay = join(folder, "fake-relay")
  await writeFile(relay, "#!/bin/sh\n")
  const { fetcher, inbox } = services()
  // The folder as another machine's: here it is written locally, under that machine's name.
  const there = { ...localFolder(folder), machine: "box" }
  const done = await connectBot(
    bot(folder, { machine: "box" }),
    settings(relay, inbox, "http://127.0.0.1:8397"),
    there,
    fetcher,
  )
  expect(done).toEqual({ chat: true, gate: true })
  const file = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect(file.mcpServers["lasso-chat"].command).toBe(`${folder}/.lasso/lasso-chat-relay`)
  expect(file.mcpServers["lasso-chat"].env.LASSO_CHAT_URL).toBe("http://127.0.0.1:8397")
  expect((await stat(join(folder, ".lasso", "lasso-chat-relay"))).mode & 0o111).not.toBe(0)
  expect((await stat(join(folder, ".mcp.json"))).mode & 0o777).toBe(0o600)
})

test("a bot on another machine is never given lasso's local listener", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-provision-"))
  const { fetcher, inbox, inboxes } = services()
  await expect(
    connectBot(
      bot(folder, { machine: "box" }),
      settings("/x", inbox),
      { ...localFolder(folder), machine: "box" },
      fetcher,
    ),
  ).rejects.toThrow(ProvisionError)
  expect(inboxes).toEqual([])
})

test("only what is configured is connected", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lasso-provision-"))
  const { fetcher, inbox } = services()
  const { gate } = settings("/x", inbox)
  expect(await connectBot(bot(folder), { gate }, localFolder(folder), fetcher)).toEqual({
    chat: false,
    gate: true,
  })
})
