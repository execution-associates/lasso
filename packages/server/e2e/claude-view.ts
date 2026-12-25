// Throne inside Claude: `open_throne` over the connector, then its page in a
// sandboxed frame on another origin, asking for everything through Claude. What
// stands in is what is not throne's: Cloudflare Access's signing keys and
// Claude's side of an MCP App (its frame, and the calls it passes on).
import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { installCli, installThrone, type System } from "./system.ts"

const team = "journey"
const audience = "0123456789abcdef"
const email = "owner@example.test"
const publicName = "throne.example.test"

/** Cloudflare Access for the journey: a key throne finds at its certs address, and what it signs. */
async function access(s: System) {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "journey" }
  const certs = `https://${team}.cloudflareaccess.com/cdn-cgi/access/certs`
  const preload = join(s.home, "access-keys.ts")
  await writeFile(
    preload,
    `const real = globalThis.fetch
globalThis.fetch = Object.assign(
  (input, init) => String(input) === ${JSON.stringify(certs)}
    ? Promise.resolve(Response.json(${JSON.stringify({ keys: [jwk] })}))
    : real(input, init), real)\n`,
  )
  const spare = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
  const { port } = spare
  await spare.stop(true)
  s.env.BUN_OPTIONS = `--preload=${preload}`
  s.env.THRONE_LISTEN_ACCESS = `127.0.0.1:${port}`
  await s.api(
    "server-settings/access",
    {
      settings: {
        THRONE_ACCESS_TEAM: team,
        THRONE_ACCESS_AUD: audience,
        THRONE_ACCESS_EMAILS: email,
        THRONE_PUBLIC_HOSTNAME: publicName,
      },
    },
    "PUT",
  )
  await s.restart()
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  const signed = async (who: string) => {
    const body = `${part({ alg: "RS256", kid: "journey" })}.${part({
      iss: `https://${team}.cloudflareaccess.com`,
      aud: [audience],
      exp: Math.floor(Date.now() / 1000) + 3600,
      email: who,
    })}`
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      pair.privateKey,
      new TextEncoder().encode(body),
    )
    return `${body}.${Buffer.from(signature).toString("base64url")}`
  }
  return { base: `http://127.0.0.1:${port}`, token: await signed(email) }
}

interface Answer {
  readonly isError?: boolean
  readonly content: ReadonlyArray<{ readonly text: string }>
  readonly _meta?: Record<string, { readonly ticket: string; readonly path: string }>
}

/** Claude's page: a frame on another origin, sandboxed, whose calls it passes to the connector. */
const claude = (frame: string, opened: Answer) => `<!doctype html><title>Claude</title>
<style>body{margin:0}iframe{border:0;width:100vw;height:100vh;display:block}</style>
<iframe sandbox="allow-scripts allow-same-origin allow-forms" allow="clipboard-write" src="${frame}"></iframe>
<script>
const view = document.querySelector("iframe")
window.links = []
const say = (message) => view.contentWindow.postMessage({ jsonrpc: "2.0", ...message }, "*")
addEventListener("message", async ({ source, data }) => {
  if (source !== view.contentWindow) return
  const { id, method, params } = data
  if (method === "ui/initialize")
    return say({ id, result: { protocolVersion: "2026-01-26", hostInfo: { name: "Claude", version: "1" }, hostCapabilities: { serverTools: {} }, hostContext: {} } })
  if (method === "ui/notifications/initialized")
    return say({ method: "ui/notifications/tool-result", params: ${JSON.stringify(opened).replaceAll("<", "\\u003c")} })
  if (method === "ui/open-link") { window.links.push(params.url); return say({ id, result: {} }) }
  if (method === "tools/call") {
    const answer = await fetch("/call", { method: "POST", body: JSON.stringify(params) }).then((r) => (r.ok ? r.json() : null), () => null)
    return answer ? say({ id, result: answer }) : say({ id, error: { code: -32000, message: "no answer" } })
  }
  if (id !== undefined) say({ id, result: {} })
})
</script>`

export async function run(s: System) {
  await installCli(s.home, "agent")
  await installThrone(s.home)
  const { base, token } = await access(s)

  // As claude.ai's connector speaks: independent POSTs of the older protocol.
  const rpc = async (method: string, params: object, at = base) => {
    const response = await fetch(`${at}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "cf-access-jwt-assertion": token,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })
    if (response.status !== 200) throw new Error(`mcp ${response.status} ${await response.text()}`)
    return (await response.json()) as { result: any; error?: { message: string } }
  }
  const call = async (name: string, args: object) =>
    (await rpc("tools/call", { name, arguments: args })).result as Answer

  const { result: listed } = await rpc("tools/list", {})
  const open = listed.tools.find((one: { name: string }) => one.name === "open_throne")
  const uri = open._meta.ui.resourceUri as string
  const { result: read } = await rpc("resources/read", { uri })
  const html = read.contents[0].text as string
  assert.equal(read.contents[0].mimeType, "text/html;profile=mcp-app")
  // A local agent has a page of its own already, and is given neither tool.
  const { result: local } = await rpc("tools/list", {}, s.base)
  assert.ok(!local.tools.some((one: { name: string }) => /open_throne|throne_app/.test(one.name)))

  // It is a view for Claude, never a page of throne's own that another site could frame.
  assert.equal((await fetch(`${s.base}/claude.html`)).status, 404)

  // The model that calls the page's tool by itself gets nothing.
  const alone = await call("throne_app", { op: "request", path: "/api/fleet", ticket: "" })
  assert.equal(alone.isError, true)

  const made = await s.api<{ address: string }>("agents", { scratch: true, prompt: "Hello" })
  const opened = await call("open_throne", { path: `/agent/${made.address}` })
  const { ticket } = opened._meta!["throne/view"]!
  assert.ok(!JSON.stringify(opened.content).includes(ticket))
  // Nor does a ticket reach what is not the page's to ask for.
  for (const path of ["/mcp", "/gw/x", "/api/../mcp", "/api/secrets/values"]) {
    const answer = await call("throne_app", {
      ticket,
      op: "request",
      method: "POST",
      path,
      text: "{}",
    })
    assert.ok(answer.isError || JSON.parse(answer.content[0]!.text).status >= 400, path)
  }

  const frame = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(html, { headers: { "content-type": "text/html" } }),
  })
  const host = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/call")
        return new Response(claude(`http://127.0.0.1:${frame.port}/mcp_apps`, opened), {
          headers: { "content-type": "text/html" },
        })
      const { name, arguments: args } = (await request.json()) as {
        name: string
        arguments: object
      }
      // While throne restarts Claude has no answer to pass on, and says so.
      return call(name, args).then(
        (answer) => Response.json(answer),
        () => new Response(null, { status: 502 }),
      )
    },
  })
  try {
    const { page } = s
    await page.setViewport({ width: 560, height: 800 })
    await page.goto(`http://127.0.0.1:${host.port}/`)
    const view = await s.until(
      async () => page.frames().find((one) => one.url().includes("/mcp_apps")),
      "throne's frame",
    )
    const shown = (text: string) =>
      view.waitForFunction((needle) => document.body.innerText.includes(needle), {}, text)
    const go = (path: string) =>
      view.evaluate((to) => {
        location.hash = to
      }, `#${path}`)

    // The agent's chat, live: what it said, and its answer to a message sent here.
    await shown("Echo Hello")
    await view.type("textarea[data-chat-draft]", "Report the weather")
    await view.click(".compose-send:not([disabled])")
    await shown("Echo Report the weather")

    // An ask answered here reaches the terminal of the agent that asked.
    await view.type("textarea[data-chat-draft]", "ASK: Which harbor?")
    await view.click(".compose-send:not([disabled])")
    const screen = async () =>
      (await Bun.$`hc read ${made.address}`.env(s.env).nothrow().quiet()).stdout.toString()
    await go("/now")
    const alpha = await view.waitForSelector('xpath///button[contains(.,"Alpha")]', {
      visible: true,
    })
    await alpha!.click()
    await s.until(
      async () =>
        /Acknowledged: \[throne inbox\] \S+ answered alpha/i.test(
          (await screen()).replaceAll("\n", " "),
        ),
      "the answer in the agent's terminal",
    )

    // A shell's screen comes, and keys typed here run there.
    const shell = await s.tool<{ address: string }>("start_terminal", {})
    await go(`/agent/${shell.address}`)
    await view.waitForSelector(".xterm-helper-textarea")
    // The shell's prompt: before it, the terminal is still connecting and takes no keys.
    await view.waitForFunction(() => document.querySelector(".xterm")?.textContent?.includes("$"))
    await view.focus(".xterm-helper-textarea")
    await page.keyboard.type("echo tide-$((40+2))\r")
    await s.until(
      async () =>
        (await Bun.$`hc read ${shell.address}`.env(s.env).nothrow().quiet()).stdout
          .toString()
          .includes("tide-42"),
      "the command's output in the shell",
    )

    // A Doc edited here and on throne's own page at once.
    const { doc } = await s.api<{ doc: { id: string } }>("docs", { title: "Tides", text: "Low" })
    const peer = await s.browser.createBrowserContext()
    try {
      const other = await peer.newPage()
      await other.goto(`${s.base}/library/${doc.id}`, { waitUntil: "domcontentloaded" })
      const body = '[aria-label="Document body"][contenteditable="true"]'
      await other.waitForSelector(body)
      await go(`/library/${doc.id}`)
      await view.waitForSelector(body)
      await view.click(body)
      await page.keyboard.press("End")
      await page.keyboard.type(" from Claude")
      await other.waitForFunction(
        (at) => document.querySelector(at)?.textContent?.includes("from Claude"),
        {},
        body,
      )
      await other.click(body)
      await other.keyboard.press("End")
      await other.keyboard.type(" and throne")
      await view.waitForFunction(
        (at) => document.querySelector(at)?.textContent?.includes("and throne"),
        {},
        body,
      )
    } finally {
      await peer.close()
    }

    // A deploy under an open page: it finds throne again by itself, on the same ticket.
    await s.restart()
    await go(`/agent/${made.address}`)
    await view.waitForSelector("textarea[data-chat-draft]")
    await view.type("textarea[data-chat-draft]", "After the restart")
    await view.click(".compose-send:not([disabled])")
    await shown("Echo After the restart")
  } finally {
    await host.stop(true)
    await frame.stop(true)
  }
}
