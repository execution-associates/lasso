// Opens a page in the sandbox's headless Chrome and prints its console and
// uncaught errors for a few seconds: `bun scripts/console.ts <url> [ms]`.
import { readdirSync } from "node:fs"
import { homedir } from "node:os"

const url = process.argv[2] ?? "http://127.0.0.1:8290/now"
const ms = Number(process.argv[3] ?? 6000)
const root = `${homedir()}/browsers/chrome-headless-shell`
const chrome = `${root}/${readdirSync(root).filter((one) => !one.startsWith("."))[0]}/chrome-headless-shell-linux64/chrome-headless-shell`
const port = 9333
const proc = Bun.spawn(
  [
    chrome,
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    `--remote-debugging-port=${port}`,
    "about:blank",
  ],
  {
    stderr: "ignore",
    stdout: "ignore",
  },
)
let targets: Array<{ type: string; webSocketDebuggerUrl: string }> = []
for (let i = 0; i < 50 && targets.length === 0; i++) {
  await Bun.sleep(100)
  targets = await fetch(`http://127.0.0.1:${port}/json`)
    .then((r) => r.json())
    .catch(() => [])
}
const page = targets.find((one) => one.type === "page")!
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const send = (method: string, params: object = {}) =>
  ws.send(JSON.stringify({ id: ++id, method, params }))
ws.onmessage = (event) => {
  const msg = JSON.parse(String(event.data))
  if (msg.method === "Runtime.consoleAPICalled") {
    console.log(
      `console.${msg.params.type}:`,
      msg.params.args
        .map((a: { value?: unknown; description?: string }) => a.value ?? a.description)
        .join(" "),
    )
  } else if (msg.method === "Runtime.exceptionThrown") {
    console.log(
      "exception:",
      msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text,
    )
  }
}
ws.onopen = () => {
  send("Runtime.enable")
  send("Page.navigate", { url })
}
await Bun.sleep(ms)
proc.kill()
process.exit(0)
