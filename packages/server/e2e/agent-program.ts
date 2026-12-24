import { history, permissionPrompt, ran, status, turn } from "./session.ts"

/** The command a permission dialog on screen asks to run, while one is up. */
let asking: string | null = null

/**
 * Files an ask as an agent on any harness does: a command on the PATH, run with
 * only the environment that Throne and herdr-core gave this process.
 */
async function file(command: string[], question: string) {
  const child = Bun.spawn([...command, question, "--option", "Alpha", "--option", "Beta"], {
    stdout: "pipe",
    stderr: "pipe",
  })
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  if (code !== 0) throw new Error(`${command.join(" ")} failed (${code}): ${out}${err}`)
  return (JSON.parse(out) as { ask_id: string }).ask_id
}

// The agent asks through throne's ask command, by its link's name (ASK:) or as
// `throne ask` (THRONE ASK:). The answer comes back over the PTY.
async function respond(input: string) {
  status("working")
  if (input.startsWith("ASK: ")) {
    turn(input, `Filed ${await file(["throne-ask"], input.slice(5))}`)
  } else if (input.startsWith("THRONE ASK: ")) {
    turn(input, `Filed ${await file(["throne", "ask"], input.slice(11))}`)
  } else if (input.startsWith("PERMIT: ")) {
    // Blocked until a key answers it: 1 allows, 2 denies.
    asking = input.slice(8)
    permissionPrompt(asking)
  } else if (input.startsWith("/pet ")) {
    ran("pet", input.slice(5), "Pick a companion.\n  1  Pebble\n  2  Fern")
  } else if (input === "Which mod?") {
    const mod = process.argv.find((one) => one.startsWith("--plugin-dir="))
    turn(input, `Mod ${mod ?? "missing"}`)
  } else if (input.startsWith("[throne inbox]")) {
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
