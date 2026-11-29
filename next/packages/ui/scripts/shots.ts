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
// --steps "click:<css>;shot;at:20,20;probe:<js>;wait:2000;key:Escape;shot": real input
// through CDP, so pointer and key handlers see what a person does; each
// shot is <name>-<n>-<width>, each probe prints what its expression gives.
const steps = option("steps", "")
  .split(";")
  .filter((one) => one !== "")
// --port: the headless Chrome's debugging port; give each concurrent run its own.
const portOption = option("port", "9334")
const views = args.length > 0 ? args : ["now:/now"]
mkdirSync(out, { recursive: true })

const root = `${homedir()}/browsers/chrome-headless-shell`
const chrome = `${root}/${readdirSync(root)[0]}/chrome-headless-shell-linux64/chrome-headless-shell`
const port = Number(portOption)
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
    let n = 0
    for (const step of steps) {
      const [verb, rest = ""] = step.split(/:(.*)/s) as [string, string?]
      if (verb === "wait") {
        // wait:<ms>: let the page run (its timers, polls and requests) before the next step.
        await Bun.sleep(Number(rest) || 0)
      } else if (verb === "shot") {
        const shot = await send("Page.captureScreenshot", { format: "png" })
        writeFileSync(`${out}/${name}-${++n}-${width}.png`, Buffer.from(shot.data, "base64"))
      } else if (verb === "probe") {
        const result = await send("Runtime.evaluate", { expression: rest, returnByValue: true })
        console.log(`${name}@${width} probe ${rest} →`, JSON.stringify(result.result?.value))
      } else if (verb === "wheel") {
        // wheel:x,y,dx: a trackpad's sideways swipe, as a run of wheel events.
        const [x, y, dx] = rest.split(",").map(Number) as [number, number, number]
        for (let i = 0; i < 8; i++)
          await send("Input.dispatchMouseEvent", {
            type: "mouseWheel",
            x,
            y,
            deltaX: dx / 8,
            deltaY: 0,
          })
        await Bun.sleep(900)
      } else if (verb === "key") {
        // "Escape", "?", or with modifiers: "Alt+j", "Meta+k".
        const parts = rest.split("+")
        const key = parts.pop()!
        const bits: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 }
        const modifiers = parts.reduce((all, one) => all | (bits[one] ?? 0), 0)
        const code =
          key === "Escape"
            ? 27
            : key === "Enter"
              ? 13
              : key.length === 1
                ? key.toUpperCase().charCodeAt(0)
                : 0
        for (const type of ["keyDown", "keyUp"])
          await send("Input.dispatchKeyEvent", {
            type,
            key,
            code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
            modifiers,
            windowsVirtualKeyCode: code,
            ...(key.length === 1 && type === "keyDown" && modifiers === 0 ? { text: key } : {}),
          })
        await Bun.sleep(600)
      } else if (verb === "click" || verb === "at" || verb === "clicktext" || verb === "hover") {
        let x = 0
        let y = 0
        if (verb === "at" || (verb === "hover" && /^\d/.test(rest)))
          [x, y] = rest.split(",").map(Number) as [number, number]
        else {
          // clicktext:<text> clicks the last menu item, option or button whose text holds it.
          const find =
            verb === "clicktext"
              ? `[...document.querySelectorAll('[role=menuitem],[role=menuitemradio],[role=option],button,a')].filter((e) => e.textContent.includes(${JSON.stringify(rest)})).at(-1)`
              : `document.querySelector(${JSON.stringify(rest)})`
          const box = await send("Runtime.evaluate", {
            expression: `(() => { const r = ${find}?.getBoundingClientRect(); return r ? [r.x + r.width / 2, r.y + r.height / 2] : null })()`,
            returnByValue: true,
          })
          const at = box.result?.value as [number, number] | null
          if (at === null) {
            console.log(`${name}@${width}: nothing matches ${rest}`)
            continue
          }
          ;[x, y] = at
        }
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y })
        if (verb !== "hover")
          for (const type of ["mousePressed", "mouseReleased"])
            await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 })
        await Bun.sleep(verb === "hover" ? 1000 : 700)
      }
    }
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
