// Files three example asks in the owner's Inbox, as a bot would, so the
// Inbox carousel has something to page through. They go through the bot's own
// door (throne's bots-only listener) with the token from the bot's .mcp.json,
// which never reaches argv or the terminal. Each has a dedupe key, so running
// it again updates the same three; `--withdraw` takes them back.
//
//   bun scripts/example-asks.ts [--withdraw] [BOT_FOLDER]   (default ~/bots/eba)
//
// The money ask notifies the owner's devices that take money asks.
import { join } from "node:path"
import "../infra/src/former-name.ts"

const args = process.argv.slice(2)
const withdraw = args[0] === "--withdraw"
if (withdraw) args.shift()
const folder = args[0] ?? join(process.env.HOME ?? "", "bots/eba")
const url = process.env.THRONE_CHAT_URL || "http://127.0.0.1:8397"
const config = await Bun.file(join(folder, ".mcp.json"))
  .json()
  .catch(() => ({}))
const token: string | undefined = config?.mcpServers?.chat?.env?.THRONE_CHAT_TOKEN
if (!token) {
  console.error(`no chat token in ${folder}/.mcp.json`)
  process.exit(1)
}

const post = async (path: string, body: unknown) => {
  const response = await fetch(`${url}/bot/v1/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  if (!response.ok) {
    console.error(`${path}: HTTP ${response.status} ${text}`)
    process.exit(22)
  }
  console.log(text)
}

if (withdraw) {
  for (const key of ["example-budget", "example-deploy", "example-intro"])
    await post("ask_withdraw", { dedupe_key: key })
  process.exit(0)
}

await post("ask", {
  dedupe_key: "example-budget",
  category: "money",
  question: "Raise the exa org's monthly isb budget from $200 to $350?",
  why: "Two preview stacks and the nightly backup job pushed November to $214; without more room the previews stop on the 27th.",
  options: [
    { id: "raise", label: "Raise to $350" },
    { id: "cap", label: "Keep $200, stop previews" },
    { id: "later", label: "Ask me Monday" },
  ],
})
await post("ask", {
  dedupe_key: "example-deploy",
  category: "other",
  question: "Redeploy the staging api stack with the new Postgres 17 image?",
  why: "The migration ran clean on a copy; a redeploy restarts staging for about a minute.",
  options: [
    { id: "yes", label: "Redeploy" },
    { id: "no", label: "Not now" },
  ],
})
await post("ask", {
  dedupe_key: "example-intro",
  category: "people",
  question: "Send Dana the intro email to the Monicron team?",
  why: "She asked for a contact about uptime alerts; the draft is two lines and copies you.",
  options: [
    { id: "send", label: "Send it" },
    { id: "edit", label: "Let me edit first" },
  ],
  allow_other: true,
})
