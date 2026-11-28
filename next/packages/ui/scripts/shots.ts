// Screenshots of the real UI against a running lasso, in the sandbox's
// headless Chrome over CDP, at the prototype's review sizes, to compare with
// prototype/shots. Live streams keep a page busy for ever, so each shot is
// taken a fixed time after it opens. Also prints the page's console errors.
//
//   bun scripts/shots.ts [--base http://127.0.0.1:8290] [--out shots] [--scheme dark|light] name:/path …
import { mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"

const args = process.argv.slice(2)
const option = (name: string, fallback: string) => {
  const at = args.indexOf(`--${name}`)
  if (at === -1) return fallback
  const [value] = args.splice(at, 2).slice(1)
  return value ?? fallback
}
const base = option("base", "http://127.0.0.1:8290")
const out = option("out", "shots")
const scheme = option("scheme", "dark")
const sizes = option("sizes", "1440x900,1000x800,400x860")
  .split(",")
  .map((one) => one.split("x").map(Number) as [number, number])
const wait = Number(option("wait", "3500"))
// --click "<css selector>": clicked once the page has settled, then shot again as <name>-click.
const click = option("click", "")
const views = args.length > 0 ? args : ["now:/now"]
mkdirSync(out, { recursive: true })

const root = `${homedir()}/browsers/chrome-headless-shell`
const chrome = `${root}/${readdirSync(root)[0]}/chrome-headless-shell-linux64/chrome-headless-shell`
const port = 9334
const proc = Bun.spawn(
  [
    chrome,
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--hide-scrollbars",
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
const ws = new WebSocket(targets.find((one) => one.type === "page")!.webSocketDebuggerUrl)
await new Promise((resolve) => (ws.onopen = resolve))
let id = 0
const waiting = new Map<number, (result: any) => void>()
ws.onmessage = (event) => {
  const msg = JSON.parse(String(event.data))
  if (msg.id && waiting.has(msg.id)) {
    waiting.get(msg.id)!(msg.result)
    waiting.delete(msg.id)
  } else if (msg.method === "Runtime.exceptionThrown") {
    console.log(
      "exception:",
      msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text,
    )
  } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
    console.log(
      "console.error:",
      msg.params.args.map((a: any) => a.value ?? a.description).join(" "),
    )
  }
}
const send = (method: string, params: object = {}) =>
  new Promise<any>((resolve) => {
    waiting.set(++id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
await send("Runtime.enable")
// The deployed lasso is behind Cloudflare Access: scripts/live-shots.sh hands
// over the verify service token, sent on every request (websockets included).
if (process.env.CF_ACCESS_CLIENT_ID && process.env.CF_ACCESS_CLIENT_SECRET) {
  await send("Network.enable")
  await send("Network.setExtraHTTPHeaders", {
    headers: {
      "CF-Access-Client-Id": process.env.CF_ACCESS_CLIENT_ID,
      "CF-Access-Client-Secret": process.env.CF_ACCESS_CLIENT_SECRET,
    },
  })
}
await send("Emulation.setEmulatedMedia", {
  features: [{ name: "prefers-color-scheme", value: scheme }],
})
for (const [width, height] of sizes) {
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 600,
  })
  for (const view of views) {
    const [name, path] = view.split(/:(.*)/s) as [string, string]
    await send("Page.navigate", { url: `${base}${path}` })
    await Bun.sleep(wait)
    const shot = await send("Page.captureScreenshot", { format: "png" })
    writeFileSync(`${out}/${name}-${width}.png`, Buffer.from(shot.data, "base64"))
    if (click !== "") {
      await send("Runtime.evaluate", {
        expression: `document.querySelector(${JSON.stringify(click)})?.click()`,
      })
      await Bun.sleep(800)
      const after = await send("Page.captureScreenshot", { format: "png" })
      writeFileSync(`${out}/${name}-click-${width}.png`, Buffer.from(after.data, "base64"))
    }
  }
}
proc.kill()
console.log(`${views.length * sizes.length} shots in ${out}/`)
process.exit(0)
