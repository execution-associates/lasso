import assert from "node:assert/strict"
import { join } from "node:path"
import type { System } from "./system.ts"

// One restart proves both kinds of continuity: a persisted setting must be
// read back from Postgres, and a running shell must survive outside Lasso.
// A stdio MCP server lasso runs behind its gateway is a third: lasso's own
// child, it stops with lasso and starts again from the saved registration.
export async function run(s: System) {
  const { page, base } = s
  await s.api("secrets", { name: "STDIO_TOKEN", value: "journey-secret-42" }, "PUT")
  await s.tool("set_gateway_server", {
    id: "stdio",
    name: "Stdio fixture",
    description: "a stdio server",
    enabled: true,
    auth: "none",
    mode: "shared",
    transport: "stdio",
    command: process.execPath,
    args: [join(import.meta.dir, "../test/stdio-server.ts")],
    env: { PLAIN: "journey" },
    secrets: ["STDIO_TOKEN"],
  })
  // An outside MCP client, as Duet or another agent is: the gateway over HTTP.
  let rpcId = 0
  const gatewayTool = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await fetch(`${base}/gw/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++rpcId,
        method: "tools/call",
        params: { name, arguments: args },
      }),
      signal: AbortSignal.timeout(20000),
    })
    const reply = (await response.json()) as {
      result?: { content: Array<{ text: string }> }
      error?: { message: string }
    }
    const text = reply.result?.content[0]?.text
    if (text === undefined) throw new Error(`${name}: ${reply.error?.message}`)
    return text
  }
  assert.equal(await gatewayTool("stdio_env", { name: "STDIO_TOKEN" }), "journey-secret-42")
  assert.equal(await gatewayTool("stdio_env", { name: "PLAIN" }), "journey")
  const firstPid = Number((await gatewayTool("stdio_pid")).split(" ")[0])
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  assert.ok(alive(firstPid))
  await page.goto(`${base}/settings/gateway`)
  await page.waitForFunction(() => {
    const text = document.body.innerText
    return text.includes("Stdio fixture") && text.includes("4 tools") && text.includes("stdio")
  })
  await page.goto(`${base}/settings/server`)
  const field = async (label: string) => {
    const id = await page.waitForFunction(
      (name) =>
        Array.from(document.querySelectorAll("label")).find((el) => el.textContent === name)
          ?.htmlFor,
      {},
      label,
    )
    return `input[id="${await id.jsonValue()}"]`
  }
  // Let the kernel pick an unused loopback port. Nothing is exposed outside
  // the sandbox, and the Access verifier never sees a real Cloudflare token.
  const reservation = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })
  const port = reservation.port
  reservation.stop(true)
  const access = `http://127.0.0.1:${port}`
  for (const [label, value] of [
    ["Admins", "tester@example.test"],
    ["Access team", "lasso-e2e"],
    ["Application audiences", "0123456789abcdef"],
    ["Access listener port", String(port)],
  ] as const) {
    await page.type(await field(label), value)
  }
  await page.focus('xpath///button[normalize-space(.)="Save access" and not(@disabled)]')
  await page.keyboard.press("Enter")
  await page.waitForFunction(
    (target) => document.body.innerText.includes(`Listening for Cloudflare Access on ${target}`),
    {},
    `127.0.0.1:${port}`,
  )
  async function assertAdmission() {
    const gateway = await s.api<{ callbackUrl: string }>("gateway/settings")
    assert.equal(gateway.callbackUrl, `${base}/gw/oauth/callback`)
    assert.equal(await (await fetch(`${access}/healthz`)).text(), "ok")
    for (const path of ["/api/fleet", "/api/server-settings", "/ws/term?t=t1", "/mcp"]) {
      assert.equal((await fetch(access + path)).status, 403, path)
    }
    const forged = await fetch(`${access}/api/server-settings/access`, {
      method: "PUT",
      headers: { "cf-access-jwt-assertion": "not-signed" },
      body: JSON.stringify({ settings: { LASSO_ACCESS_TEAM: "bypassed" } }),
    })
    assert.equal(forged.status, 403)
    assert.equal((await fetch(`${s.bots}/api/server-settings`)).status, 404)
  }
  await assertAdmission()
  const { address } = await s.api<{ address: string }>("terminals", {
    cwd: s.home,
    title: "Continuity",
    command: "PS1=journey-prompt exec bash --noprofile --norc -i",
  })
  const screen = (text: string) =>
    page.waitForFunction(
      (expected) =>
        Array.from(document.querySelectorAll(".xterm-rows")).some((node) =>
          node.textContent?.includes(expected),
        ),
      {},
      text,
    )
  const enter = async (text: string) => {
    await page.focus(".xterm-helper-textarea")
    await page.keyboard.type(text)
    await page.keyboard.press("Enter")
  }
  await page.goto(`${base}/agent/${address}/terminal`)
  await page.waitForSelector(".xterm-helper-textarea")
  await screen("journey-prompt")
  await enter("answer=41; echo ready-$answer")
  await screen("ready-41")
  // Observe actual traffic rather than patching the WebSocket constructor.
  const session = await page.createCDPSession()
  await session.send("Network.enable")
  const connections = new Set<string>()
  let replayed = false
  session.on("Network.webSocketCreated", ({ requestId, url }) => {
    if (new URL(url).searchParams.get("t") === address) connections.add(requestId)
  })
  session.on("Network.webSocketFrameReceived", ({ requestId, response }) => {
    if (connections.has(requestId) && response.opcode === 2) replayed = true
  })
  await s.restart()
  await s.until(async () => !alive(firstPid), "the stdio server to stop with lasso")
  await s.until(async () => replayed, "terminal to reattach without a page reload")
  await screen("ready-41")
  await enter("echo resumed-$((answer+1))")
  await screen("resumed-42")
  await assertAdmission()
  // The new lasso starts the stdio server again on the first call.
  assert.equal(await gatewayTool("stdio_env", { name: "STDIO_TOKEN" }), "journey-secret-42")
  assert.notEqual(Number((await gatewayTool("stdio_pid")).split(" ")[0]), firstPid)
  await session.detach()
  await page.goto(`${base}/settings/server`)
  assert.equal(
    await page.$eval(await field("Access team"), (input) => (input as HTMLInputElement).value),
    "lasso-e2e",
  )
  assert.equal(
    await page.$eval(await field("Admins"), (input) => (input as HTMLInputElement).value),
    "tester@example.test",
  )
  await page.waitForFunction((target) => document.body.innerText.includes(target), {}, access)
}
