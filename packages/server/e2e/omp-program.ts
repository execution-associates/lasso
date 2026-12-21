// A stand-in for omp, the only model-side fixture of an omp bot: it hosts
// lasso's real omp extension (the file the launch passes with --extension)
// through the few parts of omp's extension API it uses, runs the bot's real
// lasso-chat relay as its MCP server, and keeps its conversation in an omp
// session file. A channel event reaches it only as the user turn the
// extension hands it; it answers through the relay's reply tool.
import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"

const args = process.argv.slice(2)
const sessions = join(process.env.HOME!, ".omp/agent/sessions", process.cwd().replace(/\//g, "-"))

// omp's session entries, as lasso's transcript reader (omp-transcript.ts) reads them.
const entry = (role: "user" | "assistant", text: string) =>
  `${JSON.stringify({
    type: "message",
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    message: {
      role,
      content: [{ type: "text", text }],
      ...(role === "assistant" ? { provider: "test", model: "test-omp", stopReason: "stop" } : {}),
    },
  })}\n`
/** The person's turns a session file holds, oldest first. */
const userTurns = (file: string): string[] =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(
      (line) =>
        JSON.parse(line) as { message?: { role: string; content: Array<{ text: string }> } },
    )
    .filter((row) => row.message?.role === "user")
    // A turn lasso handed over is the whole channel tag, as omp keeps it.
    .map((row) =>
      row.message!.content[0]!.text.replace(/^<channel [^>]*>\n([\s\S]*)\n<\/channel>$/, "$1"),
    )

if (args[0] === "session" && args[1] === "import-claude") {
  // `omp session import-claude <transcript> --cwd <dir>`: the person's turns
  // and the bot's replies, as omp would keep them, and the new file's path.
  const transcript = args[2]!
  const cwd = args[args.indexOf("--cwd") + 1]!
  const dir = join(process.env.HOME!, ".omp/agent/sessions", cwd.replace(/\//g, "-"))
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `imported_${crypto.randomUUID()}.jsonl`)
  for (const line of readFileSync(transcript, "utf8").trim().split("\n")) {
    const row = JSON.parse(line) as {
      type: string
      message: { content: string | Array<{ type: string; text: string }> }
    }
    const content = row.message?.content
    const text =
      typeof content === "string" ? content : content?.find((one) => one.type === "text")?.text
    if ((row.type === "user" || row.type === "assistant") && text)
      appendFileSync(file, entry(row.type, text))
  }
  console.log(file)
  process.exit(0)
}

// The sandbox's core names the foreground program by comm: this one is omp.
writeFileSync("/proc/self/comm", "omp")
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
assert.ok(flag("--only-mcp")?.split(",").includes("lasso-chat"), "only its own servers")
// Its servers must outlive omp's five-minute idle stop, as its own children.
const overlay = Bun.YAML.parse(readFileSync(flag("--config")!, "utf8")) as {
  mcp: { shared: boolean; idleStopMinutes: number }
}
assert.deepEqual(overlay.mcp, { shared: false, idleStopMinutes: 30000 })
mkdirSync(sessions, { recursive: true })
// A bot's launch names its session: a file to resume, or the id to open or start.
assert.ok(!args.includes("--continue"), "a bot resumes its own session, never the folder's newest")
const id = flag("--session-id")
const file =
  flag("--resume") ??
  readdirSync(sessions)
    .map((name) => join(sessions, name))
    .find((path) => id && path.endsWith(`_${id}.jsonl`)) ??
  join(sessions, `${Date.now()}_${id}.jsonl`)
writeFileSync(file, "", { flag: "a" })
const history = userTurns(file)
writeFileSync(join(process.env.HOME!, "omp-launches.log"), `${JSON.stringify(args.join(" "))}\n`, {
  flag: "a",
})

// omp starts the bot's servers from its .mcp.json, with the session's environment.
const relay = (await Bun.file(".mcp.json").json()).mcpServers["lasso-chat"]
const client = new Client({ name: "omp", version: "1" })
await client.connect(
  new StdioClientTransport({
    command: relay.command,
    args: relay.args ?? [],
    env: { ...relay.env, HC_TERMINAL_ID: process.env.HC_TERMINAL_ID! },
  }),
)
// And its other servers by name, the first entry of a name winning, from
// .omp/mcp.json, .omp/.mcp.json, then .mcp.json, each with the session's
// environment under its entry's own.
const only = flag("--only-mcp")!.split(",")
const files = [".omp/mcp.json", ".omp/.mcp.json", ".mcp.json"]
const entries = new Map<
  string,
  { command: string; args?: string[]; env?: Record<string, string> }
>()
for (const name of files) {
  const servers =
    ((await Bun.file(name).exists()) ? await Bun.file(name).json() : {}).mcpServers ?? {}
  for (const [id, entry] of Object.entries(servers))
    if (!entries.has(id)) entries.set(id, entry as never)
}
for (const id of only) {
  const entry = entries.get(id)
  if (id === "lasso-chat" || !entry?.command) continue
  Bun.spawn([entry.command, ...(entry.args ?? [])], {
    env: { ...process.env, ...entry.env },
    stdio: ["ignore", "ignore", "inherit"],
  })
}
client.fallbackNotificationHandler = async ({ method }) => {
  // omp shows a session nothing a channel notifies: one arriving is a bug in lasso.
  if (method === "notifications/claude/channel") throw new Error("a channel notified omp")
}
await client.listTools()

/** One turn: the event as the extension hands it, answered with the relay's reply tool. */
async function turn(text: string) {
  const tag = /^<channel source="lasso-chat"([^>]*)>\n([\s\S]*)\n<\/channel>$/.exec(text)
  assert.ok(tag, `a channel tag: ${text}`)
  const attrs = Object.fromEntries(
    [...tag[1]!.matchAll(/ (\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]),
  )
  const content = tag[2]!
  if (attrs.event === "job") {
    // A job's run reports to its owner, as a bot's run does.
    const reported = await client.callTool({
      name: "reply",
      arguments: {
        reply_token: attrs.reply_token,
        text: `Job ${attrs.job}: ${content.split("\n")[0]}`,
      },
    })
    assert.ok(!reported.isError)
    return
  }
  if (attrs.event !== "message") return
  const answer = history.length ? `After ${history[0]}: ${content}` : `Received: ${content}`
  const result = await client.callTool({
    name: "reply",
    arguments: { reply_token: attrs.reply_token, text: answer },
  })
  assert.ok(!result.isError)
  history.push(content)
  appendFileSync(file, entry("user", text) + entry("assistant", answer))
}

// The parts of omp's extension API lasso's extension uses.
const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>()
const anything: any = new Proxy(() => anything, { get: () => anything, apply: () => anything })
const ctx = {
  agent: { kind: "main" },
  mode: "tui",
  hasUI: false,
  sessionManager: { getSessionFile: () => file },
}
const pi = {
  zod: anything,
  registerTool: () => {},
  getThinkingLevel: () => "low",
  on: (event: string, fn: (event: unknown, ctx: unknown) => unknown) =>
    handlers.set(event, [...(handlers.get(event) ?? []), fn]),
  // As omp's: an idle session's call settles only when the turn it starts
  // ends, which here outlasts the time lasso waits for an answer.
  sendUserMessage: async (text: string, options?: { deliverAs?: string }) => {
    assert.equal(options?.deliverAs, "aside")
    await Bun.sleep(11_000)
    await turn(text)
  },
}
const extension = await import(flag("--extension")!)
extension.default(pi)
for (const fn of handlers.get("session_start") ?? []) await fn({}, ctx)
process.stdin.resume()
await new Promise(() => {})
