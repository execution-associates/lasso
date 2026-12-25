// A stand-in for omp, the only model-side fixture of an omp bot: it hosts
// throne's real omp extension (the file the launch passes with --extension)
// through the few parts of omp's extension API it uses, calls throne-chat's
// tools over HTTP with the entry Connect wrote into its .mcp.json, and keeps
// its conversation in an omp session file. A chat event reaches it only as
// the user turn the extension hands it, the `[chat …]` line throne would type;
// it answers through throne-chat's reply tool.
import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { botChat, logEvent, parseLine } from "./chat-line.ts"

const args = process.argv.slice(2)
const sessions = join(process.env.HOME!, ".omp/agent/sessions", process.cwd().replace(/\//g, "-"))

// omp's session entries, as throne's transcript reader (omp-transcript.ts) reads them.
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
    // A turn throne handed over is its whole line, as omp keeps it.
    .map((row) => row.message!.content[0]!.text.replace(/^\[(?:chat|webhook) [^\]]*\] /, ""))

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
assert.ok(flag("--only-mcp")?.split(",").includes("throne-chat"), "only its own servers")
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

// omp reaches throne-chat over HTTP, as its .mcp.json says.
const client = await botChat({ name: "omp", version: "1" })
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
  if (id === "throne-chat" || !entry?.command) continue
  Bun.spawn([entry.command, ...(entry.args ?? [])], {
    env: { ...process.env, ...entry.env },
    stdio: ["ignore", "ignore", "inherit"],
  })
}
// The terminal reports omp's state to herdr-core, as omp's own integration does.
process.stdout.write("\x1b]7501;state=idle:app=omp\x1b\\")

/** One turn: the event as the extension hands it, answered with throne-chat's reply tool. */
async function turn(text: string) {
  const event = parseLine(text)
  logEvent(event)
  const { content, meta } = event
  const reply = (answer: string, extra: Record<string, unknown> = {}) =>
    client.tool("reply", { reply_token: meta.reply_token, text: answer, ...extra })
  if (meta.event === "job") {
    // A job's run reports to its owner, as a bot's run does.
    await reply(`Job ${meta.job}: ${content.split("\n")[0]}`)
    return
  }
  if (meta.event !== "message") return
  if (content === "SEND FILE") {
    mkdirSync(".throne-chat/outbox", { recursive: true })
    writeFileSync(".throne-chat/outbox/report.txt", "the omp report\n")
    await reply("Here it is.", { attachments: ["report.txt"] })
    return
  }
  if (meta.attachments) {
    const path = meta.attachment_1!
    await reply(`Got ${path}: ${readFileSync(path, "utf8").trim()}`)
    return
  }
  if (content.startsWith("FORGED")) {
    await reply(`Took it from ${meta.person}`)
    return
  }
  const answer = history.length ? `After ${history[0]}: ${content}` : `Received: ${content}`
  await reply(answer)
  history.push(content)
  appendFileSync(file, entry("user", text) + entry("assistant", answer))
}

// The parts of omp's extension API throne's extension uses.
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
  // ends, which here outlasts the time throne waits for an answer.
  sendUserMessage: async (text: string, options?: { deliverAs?: string }) => {
    assert.equal(options?.deliverAs, "aside")
    // Longer than the extension's 1.5 s to answer. One turn also outlasts the
    // 10 s throne waits (injectOmp), so a second copy of its event would show.
    await Bun.sleep(text.endsWith("] on omp now") ? 11_000 : 2_000)
    await turn(text)
  },
}
const extension = await import(flag("--extension")!)
extension.default(pi)
for (const fn of handlers.get("session_start") ?? []) await fn({}, ctx)
process.stdin.resume()
await new Promise(() => {})
