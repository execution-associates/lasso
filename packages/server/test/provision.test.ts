import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type BotSpec, FORMER_NAME } from "@throne/protocol"
import { localFolder } from "../src/folder.ts"
import { entries } from "../src/gateway-handoff.ts"
import { removeStaleBrowserEntries } from "../src/stale-browser-entries.ts"
import { Gateway } from "../src/gateway/catalog.ts"
import { memoryStore } from "../src/store.ts"
import {
  startBotGateway,
  connectBot,
  ProvisionError,
  refreshChat,
  type ProvisionSettings,
} from "../src/provision.ts"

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

/** A token source like chat's inbox and throne's tool tokens: keeps one still valid. */
function issuer(prefix: string) {
  const asked: Array<{ name: string; keep: string | undefined }> = []
  const valid = new Set<string>()
  let minted = 0
  const issue = (name: string, keep?: string) => {
    asked.push({ name, keep })
    if (keep && valid.has(keep)) return keep
    const token = `${prefix}${++minted}`
    valid.add(token)
    return token
  }
  return { issue, asked, valid }
}

function services() {
  const chat = issuer("pb_")
  const tools = issuer("lbt_")
  return { chat, tools }
}

const settings = (s: ReturnType<typeof services>, remote?: string): ProvisionSettings => ({
  chat: {
    inbox: async (name, keep) => s.chat.issue(name, keep),
    url: "http://127.0.0.1:8390",
    remoteUrl: remote,
  },
  tools: {
    token: s.tools.issue,
    url: "http://127.0.0.1:8390/bot-mcp",
    remoteUrl: remote ? `${remote}/bot-mcp` : undefined,
  },
})

test("connecting writes chat and throne's tools, keeps the bot's own, and drops gate", async () => {
  const folder = await mkdtemp(join(tmpdir(), "throne-provision-"))
  await writeFile(
    join(folder, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        mine: { command: "x" },
        gate: { type: "http", url: "http://127.0.0.1:8730/mcp" },
      },
      other: 1,
    }),
  )
  const s = services()
  const done = await connectBot(bot(folder), settings(s), localFolder(folder))
  expect(done).toEqual({ chat: true, tools: true })

  const file = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect(file.other).toBe(1)
  expect(file.mcpServers.mine).toEqual({ command: "x" })
  expect(file.mcpServers.gate).toBeUndefined()
  expect(file.mcpServers["throne-chat"]).toEqual({
    type: "http",
    url: "http://127.0.0.1:8390/mcp",
    headers: { Authorization: "Bearer pb_1" },
  })
  expect(file.mcpServers.throne).toEqual({
    type: "http",
    url: "http://127.0.0.1:8390/bot-mcp",
    headers: { Authorization: "Bearer lbt_1" },
  })
  expect((await stat(join(folder, ".mcp.json"))).mode & 0o777).toBe(0o600)
  expect(s.chat.asked).toEqual([{ name: "jess", keep: undefined }])
  expect(s.tools.asked).toEqual([{ name: "jess", keep: undefined }])
})

test("connecting again keeps both tokens and changes nothing", async () => {
  const folder = await mkdtemp(join(tmpdir(), "throne-provision-"))
  const s = services()
  await connectBot(bot(folder), settings(s), localFolder(folder))
  const before = await readFile(join(folder, ".mcp.json"), "utf8")
  await connectBot(bot(folder), settings(s), localFolder(folder))
  expect(await readFile(join(folder, ".mcp.json"), "utf8")).toBe(before)
  expect(s.chat.asked.at(-1)).toEqual({ name: "jess", keep: "pb_1" })
  expect(s.tools.asked.at(-1)).toEqual({ name: "jess", keep: "lbt_1" })
})

test("a `throne` server of the bot's own stays, and throne's tools take throne-tools", async () => {
  const folder = await mkdtemp(join(tmpdir(), "throne-provision-"))
  await writeFile(
    join(folder, ".mcp.json"),
    JSON.stringify({ mcpServers: { throne: { type: "http", url: "https://elsewhere/mcp" } } }),
  )
  const s = services()
  await connectBot(bot(folder), settings(s), localFolder(folder))
  await connectBot(bot(folder), settings(s), localFolder(folder))
  const file = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect(file.mcpServers.throne).toEqual({ type: "http", url: "https://elsewhere/mcp" })
  expect(file.mcpServers["throne-tools"].url).toBe("http://127.0.0.1:8390/bot-mcp")
  expect(file.mcpServers["throne-tools"].headers.Authorization).toBe("Bearer lbt_1")
})

test("an entry under the chat's former name is moved to throne-chat, with its token", async () => {
  const folder = await mkdtemp(join(tmpdir(), "throne-provision-"))
  const s = services()
  s.chat.valid.add("pb_kept")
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
  await connectBot(bot(folder), settings(s), localFolder(folder))
  const file = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect(file.mcpServers.parley).toBeUndefined()
  expect(file.mcpServers.mine).toEqual({ command: "my-server" })
  expect(file.mcpServers["throne-chat"]).toEqual({
    type: "http",
    url: "http://127.0.0.1:8390/mcp",
    headers: { Authorization: "Bearer pb_kept" },
  })
})

test("a relay entry throne wrote before keeps its token as the bot's bearer", async () => {
  const folder = await mkdtemp(join(tmpdir(), "throne-provision-"))
  const s = services()
  s.chat.valid.add("pb_kept")
  await writeFile(
    join(folder, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        "throne-chat": {
          command: "/opt/throne/throne-chat-relay",
          env: { THRONE_CHAT_URL: "http://127.0.0.1:8390", THRONE_CHAT_TOKEN: "pb_kept" },
        },
      },
    }),
  )
  await connectBot(bot(folder), settings(s), localFolder(folder))
  const file = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect(file.mcpServers["throne-chat"]).toEqual({
    type: "http",
    url: "http://127.0.0.1:8390/mcp",
    headers: { Authorization: "Bearer pb_kept" },
  })
})

test("a token that is no longer the bot's is replaced", async () => {
  const folder = await mkdtemp(join(tmpdir(), "throne-provision-"))
  await writeFile(
    join(folder, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        "throne-chat": { env: { THRONE_CHAT_TOKEN: "pb_stale" } },
        throne: {
          type: "http",
          url: "http://127.0.0.1:8390/bot-mcp",
          headers: { Authorization: "Bearer lbt_stale" },
        },
      },
    }),
  )
  const s = services()
  await connectBot(bot(folder), settings(s), localFolder(folder))
  const file = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect(file.mcpServers["throne-chat"].headers.Authorization).toBe("Bearer pb_1")
  expect(s.tools.asked).toEqual([{ name: "jess", keep: "lbt_stale" }])
  expect(file.mcpServers.throne.headers.Authorization).toBe("Bearer lbt_1")
})

test("a bot on another machine reaches throne's bots listener, its token as its bearer", async () => {
  const folder = await mkdtemp(join(tmpdir(), "throne-provision-"))
  const s = services()
  // The folder as another machine's: here it is written locally, under that machine's name.
  const there = { ...localFolder(folder), machine: "box" }
  const done = await connectBot(
    bot(folder, { machine: "box" }),
    settings(s, "http://127.0.0.1:8397"),
    there,
  )
  expect(done).toEqual({ chat: true, tools: true })
  const file = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect(file.mcpServers["throne-chat"]).toEqual({
    type: "http",
    url: "http://127.0.0.1:8397/mcp",
    headers: { Authorization: "Bearer pb_1" },
  })
  expect(file.mcpServers.throne.url).toBe("http://127.0.0.1:8397/bot-mcp")
  expect((await stat(join(folder, ".mcp.json"))).mode & 0o777).toBe(0o600)
})

test("a bot on another machine is never given throne's local listener", async () => {
  const folder = await mkdtemp(join(tmpdir(), "throne-provision-"))
  const s = services()
  await expect(
    connectBot(bot(folder, { machine: "box" }), settings(s), {
      ...localFolder(folder),
      machine: "box",
    }),
  ).rejects.toThrow(ProvisionError)
  expect(s.chat.asked).toEqual([])
})

test("only what is configured is connected", async () => {
  const folder = await mkdtemp(join(tmpdir(), "throne-provision-"))
  const s = services()
  const { tools } = settings(s)
  expect(await connectBot(bot(folder), { tools }, localFolder(folder))).toEqual({
    chat: false,
    tools: true,
  })
})

test("remote bot starts reuse the forwarded tools listener, rotate the bearer and reconcile disabled, removed and revoked servers", async () => {
  const folder = await mkdtemp(join(tmpdir(), "throne-provision-"))
  const there = { ...localFolder(folder), machine: "box" }
  const spec = bot(folder, { machine: "box" })
  const gateway = new Gateway(await memoryStore(), {
    origins: () => [],
    stateDir: folder,
  })
  const { registry } = gateway
  const s = services()
  const tools = settings(s, "http://127.0.0.1:8397").tools!
  const read = async () => JSON.parse((await there.read(".mcp.json"))!).mcpServers
  const grant = (target: string) => ({
    principal: `bot:${spec.name}`,
    kind: "server" as const,
    target,
    tools: null,
  })
  for (const id of ["docs", "notion", "cal", "keep"]) {
    await registry.save(
      {
        id,
        name: id,
        url: `https://${id}.example`,
        description: "",
        auth: "none",
        mode: "shared",
        enabled: true,
      },
      "owner",
    )
    await registry.set(grant(id))
  }
  await there.write(".mcp.json", JSON.stringify({ mcpServers: { throne: { command: "mine" } } }))
  await connectBot(spec, { tools }, there, gateway)
  const file = await read()
  expect(file.notion).toEqual({
    type: "http",
    url: "http://127.0.0.1:8397/gw/s/notion/mcp",
    headers: file["throne-tools"].headers,
  })
  expect(file.notion.headers.Authorization).toBe("Bearer lbt_1")
  await registry.remove("docs")
  await registry.save({ ...registry.get("notion"), enabled: false }, "owner")
  await registry.revoke(grant("cal"))
  s.tools.valid.clear()
  expect(await startBotGateway(spec, there, gateway, tools)).toEqual(["keep"])
  const started = await read()
  expect(Object.keys(started)).toEqual(["throne", "throne-tools", "keep"])
  expect(started.keep.headers.Authorization).toBe("Bearer lbt_2")
  expect(started.keep.headers).toEqual(started["throne-tools"].headers)
  await registry.revoke(grant("keep"))
  expect(await startBotGateway(spec, there, gateway, tools)).toEqual([])
  expect(await read()).toEqual({
    throne: { command: "mine" },
    "throne-tools": started["throne-tools"],
  })
})

test("explicit connect backs up invalid MCP files and refuses occupied tools slots", async () => {
  const folder = await mkdtemp(join(tmpdir(), "throne-repair-"))
  const here = localFolder(folder)
  await here.write(".mcp.json.bak", "existing")
  for (const text of [
    '{"mcpServers":{"keep":{},}}',
    "{",
    '{"mcpServers":null}',
    '{"mcpServers":42}',
    '{"mcpServers":[]}',
  ]) {
    await here.write(".mcp.json", text)
    await removeStaleBrowserEntries(here)
    expect(await here.read(".mcp.json")).toBe(text)
    const { backup } = await connectBot(bot(folder), settings(services()), here)
    expect(await here.read(backup!)).toBe(text)
    expect((await stat(join(folder, backup!))).mode & 0o777).toBe(0o600)
    expect(await here.read(".mcp.json.bak")).toBe("existing")
    expect(JSON.parse((await here.read(".mcp.json"))!).mcpServers.throne.url).toEndWith("/bot-mcp")
  }
  await here.write(
    ".mcp.json",
    JSON.stringify({
      mcpServers: { throne: { command: "mine" }, "throne-tools": { command: "other" } },
    }),
  )
  const before = await here.read(".mcp.json")
  await expect(connectBot(bot(folder), settings(services()), here)).rejects.toThrow(
    "Both throne and throne-tools",
  )
  expect(await here.read(".mcp.json")).toBe(before)
  await here.write(
    ".mcp.json",
    JSON.stringify({
      mcpServers: {
        throne: { command: "mine" },
        "throne-tools": { url: "https://external.example/bot-mcp" },
      },
    }),
  )
  await expect(connectBot(bot(folder), settings(services()), here)).rejects.toThrow(
    "Both throne and throne-tools",
  )
})

test("default bot starts write stable enabled entries once and refresh every gateway URL on port changes", async () => {
  const folder = await mkdtemp(join(tmpdir(), "throne-ports-"))
  const local = localFolder(folder)
  let writes = 0
  const here = {
    ...local,
    write: async (...args: Parameters<typeof local.write>) => {
      writes++
      await local.write(...args)
    },
  }
  const gateway = new Gateway(await memoryStore(), {
    origins: () => [],
    stateDir: folder,
  })
  for (let i = 37; i >= 0; i--) {
    const id = `remote${i}`
    await gateway.registry.save(
      {
        id,
        name: id,
        url: `https://${id}.example`,
        description: "",
        mode: "shared",
        enabled: i !== 0,
        auth: "none",
      },
      "owner",
    )
  }
  const tools = settings(services()).tools!
  const start = (url: string) => startBotGateway(bot(folder), here, gateway, { ...tools, url })
  const names = await start(tools.url)
  expect(names).toHaveLength(37)
  expect(names).toEqual(names.toSorted())
  expect(await start(tools.url)).toEqual(names)
  expect(writes).toBe(1)
  await start("http://127.0.0.1:9123/bot-mcp")
  expect(writes).toBe(2)
  const file = JSON.parse((await local.read(".mcp.json"))!)
  for (const id of names)
    expect(file.mcpServers[id].url).toBe(`http://127.0.0.1:9123/gw/s/${id}/mcp`)
})

test("a legacy skills upstream and the local skill endpoint both survive handoff", () => {
  const map = entries(
    { servers: ["skills", "throne-skills"], hasSkills: true },
    "http://127.0.0.1:8390",
  )
  expect(map.skills?.url).toEndWith("/gw/s/skills/mcp")
  expect(map["throne-skills"]?.url).toEndWith("/gw/s/throne-skills/mcp")
  expect(map["throne-throne-skills"]?.url).toEndWith("/gw/skills/mcp")
})

test("a start moves a relay entry to HTTP with its token, in every file the harness reads", async () => {
  const folder = await mkdtemp(join(tmpdir(), "throne-provision-"))
  await mkdir(join(folder, ".omp"))
  const s = services()
  s.chat.valid.add("pb_kept")
  const relay = {
    command: "/opt/throne/throne-chat-relay",
    env: { THRONE_CHAT_TOKEN: "pb_kept" },
  }
  const files = [".mcp.json", ".omp/mcp.json"]
  for (const file of files)
    await writeFile(
      join(folder, file),
      JSON.stringify({ mcpServers: { "throne-chat": relay, mine: { command: "my-server" } } }),
    )
  const chat = settings(s).chat
  expect(await refreshChat(bot(folder, { harness: "omp" }), chat, localFolder(folder))).toBe(true)
  for (const file of files) {
    const written = JSON.parse(await readFile(join(folder, file), "utf8"))
    expect(written.mcpServers).toEqual({
      "throne-chat": {
        type: "http",
        url: "http://127.0.0.1:8390/mcp",
        headers: { Authorization: "Bearer pb_kept" },
      },
      mine: { command: "my-server" },
    })
  }
})

test("a start connects no bot that was not, and takes over no server of its own", async () => {
  const folder = await mkdtemp(join(tmpdir(), "throne-provision-"))
  const chat = settings(services()).chat
  const refresh = () => refreshChat(bot(folder), chat, localFolder(folder))
  expect(await refresh()).toBe(false)
  const own = JSON.stringify({ mcpServers: { "throne-chat": { command: "my-own" } } })
  await writeFile(join(folder, ".mcp.json"), own)
  expect(await refresh()).toBe(false)
  expect(await readFile(join(folder, ".mcp.json"), "utf8")).toBe(own)
})

test("a bot connected before throne had its name keeps its tokens under the present ones", async () => {
  const folder = await mkdtemp(join(tmpdir(), "former-name-"))
  const s = services()
  s.chat.valid.add("pb_old")
  s.tools.valid.add("lbt_old")
  const own = { type: "http", url: "https://example.test/mcp" }
  const entry = (path: string, token: string) => ({
    type: "http",
    url: `http://127.0.0.1:8390${path}`,
    headers: { Authorization: `Bearer ${token}` },
  })
  const file = join(folder, ".mcp.json")
  const read = async () => JSON.parse(await readFile(file, "utf8")).mcpServers
  await writeFile(
    file,
    JSON.stringify({
      mcpServers: {
        [`${FORMER_NAME}-chat`]: entry("/mcp", "pb_old"),
        [FORMER_NAME]: entry("/bot-mcp", "lbt_old"),
        mine: own,
      },
    }),
  )
  expect(await refreshChat(bot(folder), settings(s).chat, localFolder(folder))).toBe(true)
  expect(await read()).toEqual({
    "throne-chat": entry("/mcp", "pb_old"),
    throne: entry("/bot-mcp", "lbt_old"),
    mine: own,
  })
  // A server of the bot's own by the former name is left to it.
  await writeFile(file, JSON.stringify({ mcpServers: { [FORMER_NAME]: own } }))
  await connectBot(bot(folder), settings(s), localFolder(folder))
  expect((await read())[FORMER_NAME]).toEqual(own)
})
