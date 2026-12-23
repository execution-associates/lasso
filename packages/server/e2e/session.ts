// The only model-side fixture: the external CLI's session registry, transcript
// and terminal status protocol. The app discovers these through the real core.
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const args = process.argv.slice(2)
if (args.includes("-p")) {
  // Background title generation, not an interactive launch.
  await Bun.stdin.text()
  console.log("Scratch conversation")
  process.exit(0)
}
// The sandbox's Linux core identifies the foreground executable by comm,
// not argv[0]. A Bun script otherwise registers as a plain shell terminal.
writeFileSync("/proc/self/comm", "claude")
const cwd = process.cwd()
const config = join(process.env.HOME!, ".claude")
const project = join(config, "projects", cwd.replace(/[^a-z0-9]/gi, "-"))
mkdirSync(project, { recursive: true })
mkdirSync(join(config, "sessions"), { recursive: true })
const resume = args.indexOf("--resume")
// Every journey starts with one empty project, hence at most one session.
const previous =
  resume >= 0
    ? args[resume + 1]
    : args.includes("--continue") || args.includes("-c")
      ? readdirSync(project)
          .find((file) => file.endsWith(".jsonl"))
          ?.slice(0, -6)
      : undefined
const sessionId = previous ?? crypto.randomUUID()
const file = join(project, `${sessionId}.jsonl`)
export const history: string[] = previous
  ? readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((row) => row.type === "user")
      .map((row) => row.message.content)
  : []
writeFileSync(
  join(config, "sessions", `${process.pid}.json`),
  JSON.stringify({ sessionId, cwd, pid: process.pid }),
)

export function status(state: "idle" | "working") {
  process.stdout.write(`\x1b]7501;state=${state}:app=claude\x1b\\`)
}

/** Claude Code's permission dialog for a Bash command, as its screen shows it, and its status. */
export function permissionPrompt(command: string) {
  const rule = "─".repeat(40)
  const dash = "╌".repeat(40)
  process.stdout.write(
    [
      rule,
      " Bash command",
      dash,
      `   ${command}`,
      dash,
      " Do you want to proceed?",
      " ❯ 1. Yes",
      "   2. No",
      "",
    ].join("\r\n"),
  )
  const msg = Buffer.from(`Bash: ${command}`, "utf8").toString("base64")
  process.stdout.write(`\x1b]7501;state=blocked:kind=permission:app=claude:msg=${msg}\x1b\\`)
}

const record = (type: string, message: object) =>
  JSON.stringify({
    type,
    message,
    cwd,
    sessionId,
    uuid: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
  })

export function turn(input: string, reply: string) {
  appendFileSync(
    file,
    [
      record("user", { role: "user", content: input }),
      record("assistant", {
        role: "assistant",
        id: `msg_${crypto.randomUUID()}`,
        model: "test-cli",
        content: [{ type: "text", text: reply }],
        stop_reason: "end_turn",
      }),
    ].join("\n") + "\n",
  )
  console.log(reply)
  status("idle")
}

/** A slash command Claude Code runs itself, with an answer for the person alone: two system records, no turn. */
export function ran(command: string, args: string, answer: string) {
  const system = (content: string) =>
    JSON.stringify({
      type: "system",
      subtype: "local_command",
      content,
      uuid: crypto.randomUUID(),
      sessionId,
      cwd,
      timestamp: new Date().toISOString(),
    })
  appendFileSync(
    file,
    [
      system(`<command-name>/${command}</command-name>\n<command-args>${args}</command-args>`),
      system(`<local-command-stdout>${answer}</local-command-stdout>`),
    ].join("\n") + "\n",
  )
  console.log(answer)
  status("idle")
}
