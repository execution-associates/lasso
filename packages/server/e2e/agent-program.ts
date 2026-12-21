import { history, permissionPrompt, status, turn } from "./session.ts"

/** The command a permission dialog on screen asks to run, while one is up. */
let asking: string | null = null

// The agent asks over the public agent API, using only the environment that
// Lasso and herdr-core gave its process. The answer comes back over the PTY.
async function respond(input: string) {
  status("working")
  if (input.startsWith("ASK: ")) {
    const response = await fetch(`${process.env.LASSO_URL}/api/agent-asks/mine`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-lasso-terminal": process.env.HC_TERMINAL_ID!,
      },
      body: JSON.stringify({ question: input.slice(5), options: ["Alpha", "Beta"] }),
    })
    if (!response.ok) throw new Error(`Ask failed: ${response.status} ${await response.text()}`)
    const { ask_id } = (await response.json()) as { ask_id: string }
    turn(input, `Filed ${ask_id}`)
  } else if (input.startsWith("PERMIT: ")) {
    // Blocked until a key answers it: 1 allows, 2 denies.
    asking = input.slice(8)
    permissionPrompt(asking)
  } else if (input === "Which mod?") {
    const mod = process.argv.find((one) => one.startsWith("--plugin-dir="))
    turn(input, `Mod ${mod ?? "missing"}`)
  } else if (input.startsWith("[lasso inbox]")) {
    turn(input, `Acknowledged: ${input}`)
  } else {
    turn(input, history.length ? `Remembered ${history[0]}. Received ${input}` : `Echo ${input}`)
  }
}

process.stdin.setRawMode(true)
process.stdout.write("\x1b[?2004h")
if (history.length) status("idle")
else await respond(process.argv.at(-1)!)
// These journeys send single-line messages; a PTY read can split a paste.
let pending = ""
process.stdin.setEncoding("utf8")
for await (const chunk of process.stdin) {
  if (chunk === "\x03") process.exit(0)
  if (asking !== null) {
    const key = chunk.trim()
    if (key !== "1" && key !== "2") continue
    const command = asking
    asking = null
    turn(`PERMIT: ${command}`, `${key === "1" ? "Allowed" : "Denied"} ${command}`)
    continue
  }
  const lines = (pending + chunk).split("\r")
  pending = lines.pop()!
  for (const line of lines) {
    const input = line.replaceAll("\x1b[200~", "").replaceAll("\x1b[201~", "").trim()
    if (input) await respond(input)
  }
}
