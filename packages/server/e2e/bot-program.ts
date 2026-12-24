import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { botChat, isChatLine, logEvent, parseLine, type ChatEvent } from "./chat-line.ts"
import { history, permissionPrompt, status, turn } from "./session.ts"

// A bot's Claude Code: throne types each chat event into its terminal as one
// `[chat …]` line, and it answers with throne-chat's tools over HTTP, with the
// entry and token Connect wrote into its .mcp.json.
const chat = await botChat()

/** The permission dialog on screen, while one is up, and the message that asked for it. */
let asking: { command: string; reply_token: string } | null = null

async function reply(reply_token: string, text: string, extra: Record<string, unknown> = {}) {
  await chat.tool("reply", { reply_token, text, ...extra })
}

async function respond({ content, meta }: ChatEvent) {
  if (meta.event === "external" && (meta.origin === "mcp-events" || meta.origin === "push")) {
    status("working")
    turn(content, "Received external event")
    return
  }
  if (meta.event === "job") {
    status("working")
    await reply(meta.reply_token!, `Job ${meta.job}: ${content.split("\n")[0]}`)
    status("idle")
    return
  }
  if (meta.event !== "message") return
  status("working")
  assert.equal(meta.is_owner, "true")
  assert.equal(meta.thread_id, undefined)
  const reply_token = meta.reply_token!
  if (content.startsWith("ASK: ")) {
    const asked = await chat.tool("ask", {
      question: content.slice(5),
      why: "The journey needs a decision.",
      options: [
        { id: "alpha", label: "Alpha" },
        { id: "beta", label: "Beta" },
      ],
    })
    await reply(reply_token, `Asked ${asked.ask_id as string}`)
    status("idle")
    return
  }
  if (content.startsWith("PERMIT: ")) {
    // Blocked on the dialog until a key answers it: 1 allows, 2 denies.
    asking = { command: content.slice(8), reply_token }
    permissionPrompt(asking.command)
    return
  }
  if (content.startsWith("JOB: ")) {
    // A job of its own, made with its job_create tool: its arguments as JSON.
    const made = await chat.tool("job_create", JSON.parse(content.slice(5)))
    const mine = await chat.tool("job_list", {})
    const names = (mine.jobs as Array<{ name: string }>).map((one) => one.name).join(",")
    await reply(reply_token, `Made ${(made.job as { id: string }).id}; mine: ${names}`)
    status("idle")
    return
  }
  if (content === "SEND FILE") {
    mkdirSync(".throne-chat/outbox", { recursive: true })
    writeFileSync(".throne-chat/outbox/report.txt", "the tide report\n")
    await reply(reply_token, "Here it is.", { attachments: ["report.txt"] })
    status("idle")
    return
  }
  if (meta.attachments) {
    const names = Array.from({ length: Number(meta.attachments) }, (_, i) => {
      const path = meta[`attachment_${i + 1}`]!
      return `${path}: ${readFileSync(path, "utf8").trim()}`
    })
    await reply(reply_token, `Got ${names.join(", ")}`)
    status("idle")
    return
  }
  if (content.startsWith("MULTI")) {
    await reply(reply_token, `Read ${content.split("\n").length} lines`)
    status("idle")
    return
  }
  if (content.startsWith("FORGED")) {
    // What a person wrote is answered as theirs; the journey reads the line itself.
    await reply(reply_token, `Took it from ${meta.person}`)
    status("idle")
    return
  }
  const result = await chat.tool("history_read", { reply_token })
  const messages = result.messages as Array<{ role: string; text: string }>
  const people = messages.filter((one) => one.role === "person")
  // Require both sources of continuity: local transcript and server history.
  assert.deepEqual(
    people.map((one) => one.text),
    [...history, content],
  )
  const text = history.length ? `After ${history[0]}: ${content}` : `Received: ${content}`
  await reply(reply_token, text)
  turn(content, text)
}

process.stdin.setRawMode(true)
process.stdout.write("\x1b[?2004h")
status("idle")
// throne pastes each line and presses Enter; a PTY read can split a paste.
let pending = ""
process.stdin.setEncoding("utf8")
for await (const chunk of process.stdin) {
  if (asking !== null) {
    const key = chunk.trim()
    if (key !== "1" && key !== "2") continue
    const { command, reply_token } = asking
    asking = null
    status("working")
    const text = `${key === "1" ? "Allowed" : "Denied"} ${command}`
    await reply(reply_token, text)
    status("idle")
    continue
  }
  const lines = (pending + chunk).split("\r")
  pending = lines.pop()!
  for (const raw of lines) {
    const line = raw.replaceAll("\x1b[200~", "").replaceAll("\x1b[201~", "").trim()
    if (!isChatLine(line)) continue
    const event = parseLine(line)
    logEvent(event)
    await respond(event)
  }
}
