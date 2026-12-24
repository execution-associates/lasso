import { expect, test } from "bun:test"
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BotMcpServer } from "@throne/protocol"
import { carriesOf, classify, probe, runsIn, sourcesOf } from "../src/botchannels.ts"
import { localFolder } from "../src/folder.ts"

const stdio = (name: string, command: string, args: Array<string> = []): BotMcpServer => ({
  name,
  kind: "stdio",
  command,
  args,
  url: null,
  env: {},
  headers: {},
  managed: false,
})

// flaco's servers as its .mcp.json has them.
const servers = [
  stdio("whatsapp-channel", "bun", ["run", "/x/flaco/whatsapp-channel.ts"]),
  stdio("gmail-channel", "bun", ["run", "/x/gmail-channel/src/shim/server.ts"]),
  stdio("flaco-mom-computer", "/x/shims/uv", ["run", "-q", "--script", "/x/flaco/mom-cua-mcp.py"]),
  stdio("mattermost-flaco", "/x/mattermost-agents/adapters/bin/mattermost-mcp"),
  { ...stdio("throne-chat", ""), kind: "http", command: null, url: "http://127.0.0.1:8390/mcp" },
  { ...stdio("throne", ""), kind: "http", command: null, url: "http://127.0.0.1:8390/bot-mcp" },
]

test("the launch decides what is a channel; a server that can be one but is off is said so", () => {
  const rows = classify(
    { channel: "throne-chat", channels: ["whatsapp-channel", "mattermost-channel"] },
    servers,
    {
      declaring: new Set(["/x/flaco/whatsapp-channel.ts", "/x/gmail-channel/src/shim/server.ts"]),
      looked: new Set([
        "/x/flaco/whatsapp-channel.ts",
        "/x/gmail-channel/src/shim/server.ts",
        "/x/shims/uv",
        "/x/flaco/mom-cua-mcp.py",
      ]),
      children: [
        "bun run /x/flaco/whatsapp-channel.ts",
        "/x/shims/uv run -q --script /x/flaco/mom-cua-mcp.py",
      ],
    },
    true,
    5000,
  )
  const by = Object.fromEntries(rows.map((one) => [one.name, one]))
  // throne-chat first, then the channels, then the tool servers.
  expect(rows.map((one) => one.name)).toEqual([
    "throne-chat",
    "whatsapp-channel",
    "mattermost-channel",
    "gmail-channel",
    "flaco-mom-computer",
    "mattermost-flaco",
    "throne",
  ])
  expect(by["throne-chat"]).toMatchObject({
    role: "channel",
    launched: true,
    live: null,
    note: "throne reached its terminal 5 s ago",
  })
  expect(by["whatsapp-channel"]).toMatchObject({
    role: "channel",
    launched: true,
    capability: "declared",
    carries: "WhatsApp messages",
    live: "up",
    note: null,
  })
  // Declares the capability, not launched: a channel that is off.
  expect(by["gmail-channel"]).toMatchObject({
    role: "channel",
    launched: false,
    carries: "Gmail mail",
  })
  expect(by["gmail-channel"]!.note).toContain("can be a channel — off")
  // Launched but missing from the file.
  expect(by["mattermost-channel"]).toMatchObject({ launched: true, server: null })
  expect(by["mattermost-channel"]!.note).toContain("has no such server")
  // Read and found plain: tools.
  expect(by["flaco-mom-computer"]).toMatchObject({
    role: "tools",
    capability: "absent",
    live: "up",
  })
  // Not readable: unknown, still tools; not running.
  expect(by["mattermost-flaco"]).toMatchObject({
    role: "tools",
    capability: "unknown",
    live: "down",
    carries: null,
  })
  expect(by.throne).toMatchObject({ role: "tools", live: null })
})

test("a stopped bot has nothing live; an unknown process table knows nothing", () => {
  const rows = classify(
    { channel: "throne-chat", channels: [] },
    servers,
    { declaring: new Set(), looked: new Set(), children: null },
    false,
    null,
  )
  expect(rows.every((one) => one.live === null)).toBe(true)
  expect(rows.find((one) => one.name === "throne-chat")!.note).toBeNull()
})

test("sources are the command and path arguments, never flags or URLs", () => {
  expect(
    sourcesOf(stdio("c", "/bin/chrome-mcp", ["--browserUrl", "http://h:1/x", "./local.js"])),
  ).toEqual(["/bin/chrome-mcp", "./local.js"])
  expect(sourcesOf(stdio("b", "bun", ["run", "/a/b.ts"]))).toEqual(["/a/b.ts"])
  expect(runsIn(stdio("c", "/opt/chrome-devtools-mcp", ["--x"]), ["chrome-devtools-mcp"])).toBe(
    true,
  )
  expect(runsIn(stdio("b", "bun", ["run", "/a/b.ts"]), ["bun run /a/c.ts"])).toBe(false)
  expect(carriesOf("imessage-channel", null)).toBe("iMessage messages")
  expect(carriesOf("mattermost-exa", stdio("m", "bun", ["mm-gateway-shim.js"]))).toBe(
    "Mattermost messages",
  )
})

test("the probe reads which sources declare claude/channel, in the bot's folder", async () => {
  const dir = mkdtempSync(join(tmpdir(), "botchannels-"))
  writeFileSync(join(dir, "chan.ts"), 'capabilities: { experimental: { "claude/channel": {} } }')
  writeFileSync(join(dir, "tools.py"), "def tool(): pass")
  const found = await probe(localFolder(dir), ["./chan.ts", "./tools.py", "./gone.ts"])
  expect([...found.declaring]).toEqual(["./chan.ts"])
  expect([...found.looked].sort()).toEqual(["./chan.ts", "./tools.py"])
  // No claude runs in a fresh folder: the table is read, and empty.
  if (process.platform === "linux") expect(found.children).toEqual([])
})

test("the probe reads where each process under the bot's session pushes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "botchannels-"))
  // A session as the probe finds one: a process named claude, in the bot's folder.
  symlinkSync("/bin/sh", join(dir, "claude"))
  const session = Bun.spawn(
    [
      "./claude",
      "-c",
      "THRONE_URL=http://127.0.0.1:8090 sleep 5 & env -u THRONE_URL sh -c 'sleep 6; true' & wait",
    ],
    { cwd: dir, env: { PATH: process.env.PATH ?? "", THRONE_BOT: "echo" } },
  )
  try {
    let found = await probe(localFolder(dir), [])
    const ready = () =>
      (found.processes?.length ?? 0) >= 2 &&
      found.processes!.some((one) => (one.descendants?.length ?? 0) > 0)
    for (let i = 0; i < 50 && !ready(); i++) {
      await Bun.sleep(50)
      found = await probe(localFolder(dir), [])
    }
    const byArgs = new Map(found.processes!.map((one) => [one.args, one]))
    expect(byArgs.get("sleep 5")?.pushUrl).toBe("http://127.0.0.1:8090")
    const wrapper = found.processes!.find((one) => one.args.startsWith("sh -c"))!
    expect(wrapper.pushUrl).toBeNull()
    // The wrapper's child, which a wrapped server checks in as.
    expect(wrapper.descendants).toHaveLength(1)
    expect(byArgs.get("sleep 5")?.session).toBe("echo")
    expect(byArgs.get("sleep 5")?.pid).toBeGreaterThan(1)
    expect(found.children).toEqual(expect.arrayContaining(["sleep 5"]))
  } finally {
    session.kill()
  }
})
