import assert from "node:assert/strict"
import { chmod, readFile, writeFile, mkdir } from "node:fs/promises"
import { join } from "node:path"
import { mcpHeaders, modernParams } from "@throne/protocol"
import type { FakeVaults } from "../test/fake-op.ts"
import { fromBase32, totp } from "../src/totp.ts"
import type { System } from "./system.ts"

/** RFC 6238's seed, in base32. */
const seed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"

/** A 1Password for throne's `op`: the fake CLI on its PATH, its vaults a file that counts calls. */
async function fakeOnePassword(home: string) {
  const file = join(home, "op-vaults.json")
  const vaults: FakeVaults = {
    vaults: [
      { id: "v-titan", name: "titan" },
      { id: "v-agents", name: "Agents" },
    ],
    items: [
      {
        id: "i-global",
        title: "titan/global",
        version: 1,
        category: "API_CREDENTIAL",
        vault: { id: "v-titan", name: "titan" },
        fields: [
          { id: "f-stripe", label: "STRIPE_KEY", type: "CONCEALED", value: "sk-journey-0001" },
          { id: "f-old", label: "OLD_KEY", type: "CONCEALED", value: "old-journey-key" },
        ],
      },
      {
        id: "i-github",
        title: "GitHub",
        version: 1,
        category: "LOGIN",
        vault: { id: "v-agents", name: "Agents" },
        urls: [{ href: "https://github.com/login" }],
        additional_information: "octocat",
        fields: [
          { id: "username", label: "username", purpose: "USERNAME", value: "octocat" },
          { id: "password", label: "password", purpose: "PASSWORD", value: "journey-password" },
          {
            id: "TOTP_x",
            label: "one-time password",
            type: "OTP",
            value: `otpauth://totp/GitHub?secret=${seed}`,
          },
        ],
      },
    ],
    calls: {},
  }
  await writeFile(file, JSON.stringify(vaults))
  const op = join(home, "bin/op")
  await writeFile(
    op,
    `#!/bin/sh\nFAKE_OP_FILE=${JSON.stringify(file)} exec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(import.meta.dir, "../test/fake-op.ts"))} "$@"\n`,
  )
  await chmod(op, 0o755)
  return {
    read: async () => JSON.parse(await readFile(file, "utf8")) as FakeVaults,
    write: (state: FakeVaults) => writeFile(file, JSON.stringify(state)),
  }
}

// One restart proves both kinds of continuity: a persisted setting must be
// read back from Postgres, and a running shell must survive outside Throne.
// A stdio MCP server throne runs behind its gateway is a third: throne's own
// child, it stops with throne and starts again from the saved registration.
export async function run(s: System) {
  const { page, base } = s
  await s.api("secrets", { name: "STDIO_TOKEN", value: "journey-secret-42" }, "PUT")
  await s.tool("set_gateway_server", {
    id: "stdio",
    name: "Stdio fixture",
    description: "a fixture",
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
    const params = modernParams({ name, arguments: args }, { name: "restart", version: "1" })
    const response = await fetch(`${base}/gw/mcp`, {
      method: "POST",
      headers: mcpHeaders("tools/call", params),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++rpcId,
        method: "tools/call",
        params,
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
  // An old address of the gateway opens its page under Connections.
  await page.goto(`${base}/settings/gateway`)
  await page.waitForFunction(() => location.pathname === "/settings/connections/gateway")
  await page.waitForFunction(() => {
    const text = document.body.innerText
    return text.includes("Stdio fixture") && text.includes("4 tools") && text.includes("stdio")
  })
  // The footer says how much of the server's machine is in use.
  await page.waitForFunction(() =>
    /CPU\d+%RAM\d+%Disk\d+%/.test(
      document.querySelector('[aria-label="This server"]')?.textContent ?? "",
    ),
  )
  // A skill in Settings opens on its folder's files, SKILL.md read.
  const skills = join(s.home, "skills")
  await mkdir(join(skills, "journey"), { recursive: true })
  await writeFile(
    join(skills, "journey", "SKILL.md"),
    "---\nname: journey\ndescription: A journey skill\n---\nWalk the whole road.\n",
  )
  await s.tool("set_gateway_skill_roots", { roots: [skills] })
  await page.goto(`${base}/settings/connections/gateway`)
  await (await page.waitForSelector('xpath///*[normalize-space(.)="Skills"]'))!.click()
  await (await page.waitForSelector('xpath///button[@aria-label="journey"]'))!.click()
  await page.waitForFunction(() => document.body.innerText.includes("Walk the whole road."))
  // Its front matter reads as a block, and nothing here edits.
  await page.waitForFunction(() =>
    document.querySelector(".files-body pre")?.textContent?.includes("name: journey"),
  )
  assert.equal(await page.$(".files-edit"), null)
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
  // A row says what it is set to, opens in place, and says it anew once saved.
  const saysOf = (path: string, text: string) =>
    page.waitForFunction(
      (at, expected) =>
        document
          .querySelector<HTMLElement>(`[data-setting="${at}"] .setting-head`)
          ?.innerText.includes(expected),
      {},
      path,
      text,
    )
  const save = async () => {
    await page.focus('xpath///button[normalize-space(.)="Save" and not(@disabled)]')
    await page.keyboard.press("Enter")
  }
  await page.goto(`${base}/settings/server`)
  await saysOf("server/admins", "no people")
  await (await page.waitForSelector('[data-setting="server/admins"] .setting-head'))!.click()
  await page.type(await field("Admins"), "tester@example.test")
  await save()
  await saysOf("server/admins", "1 person")
  // A switch is saved as it is flipped: a reload finds it where it was put.
  await page.goto(`${base}/settings/notifications/typing`)
  await saysOf("notifications/typing", "page events on")
  await page.focus('xpath///label[contains(., "Type page events into terminals")]//input')
  await page.keyboard.press("Space")
  await saysOf("notifications/typing", "page events off")
  await page.reload()
  await saysOf("notifications/typing", "page events off")
  await page.goto(`${base}/settings/server`)
  // The search finds a field by its label and opens the row it is in.
  await page.type('input[aria-label="Find a setting"]', "access team")
  await (await page.waitForSelector(".settings-found a"))!.click()
  await page.waitForFunction(() => location.pathname === "/settings/server/advanced")
  for (const [label, value] of [
    ["Access team", "throne-e2e"],
    ["Application audiences", "0123456789abcdef"],
    ["Access listener port", String(port)],
  ] as const) {
    await page.type(await field(label), value)
  }
  await save()
  await page.waitForFunction(
    (target) => document.body.innerText.includes(`Listening for Cloudflare Access on ${target}`),
    {},
    `127.0.0.1:${port}`,
  )
  await saysOf("server/remote", "On")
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
      body: JSON.stringify({ settings: { THRONE_ACCESS_TEAM: "bypassed" } }),
    })
    assert.equal(forged.status, 403)
    assert.equal((await fetch(`${s.bots}/api/server-settings`)).status, 404)
  }
  await assertAdmission()
  // A 1Password vault linked from Settings › Connections: its key served, changed there from throne.
  const vaults = await fakeOnePassword(s.home)
  // A reference an earlier import made: linking its item adopts it, same name.
  await s.api("secrets", { name: "STRIPE_KEY", value: "op://v-titan/i-global/STRIPE_KEY" }, "PUT")
  await page.goto(`${base}/settings/connections/vaults`)
  await page.type(await field("Vault"), "titan")
  await page.type(await field("Item"), "titan/global")
  await page.focus('xpath///button[normalize-space(.)="Link" and not(@disabled)]')
  await page.keyboard.press("Enter")
  await page.waitForFunction(() =>
    document.body.innerText.includes("1Password titan › titan/global"),
  )
  const served = async (name: string) =>
    (await s.api<{ values: Record<string, string> }>("secrets/values", { names: [name] })).values[
      name
    ]
  assert.equal(await served("STRIPE_KEY"), "sk-journey-0001")
  const listed = await s.api<{ secrets: Array<{ name: string; linked?: unknown }> }>("secrets")
  assert.deepEqual(
    listed.secrets
      .filter((one) => one.name === "STRIPE_KEY")
      .map((one) => one.linked !== undefined),
    [true],
  )
  await s.api("secrets", { name: "STRIPE_KEY", value: "sk-journey-0002" }, "PUT")
  const written = await vaults.read()
  assert.equal(written.items[0]!.fields[0]!.value, "sk-journey-0002")
  assert.equal(await served("STRIPE_KEY"), "sk-journey-0002")
  // A login's one-time code, computed by throne from its seed.
  await s.tool("link_vault", { provider: "1password", vault: "Agents", mode: "logins" })
  const login = await s.tool<{ username: string; otp: { code: string } }>("read_login", {
    login: "github",
    otp: true,
  })
  assert.equal(login.username, "octocat")
  const spec = { secret: fromBase32(seed), digits: 6, period: 30, algorithm: "sha1" as const }
  const now = Date.now()
  assert.ok([totp(spec, now).code, totp(spec, now - 30_000).code].includes(login.otp.code))
  // Every 1Password call from here on is counted: a restart reads nothing again.
  await vaults.write({ ...(await vaults.read()), calls: {} })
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
  // Pixel mouse reports arrive in herdr-core's 10x20 cells, not the browser's.
  await enter("printf '\\e[?1000h\\e[?1006h\\e[?1016h'; echo mouse-$answer-$COLUMNS-; cat -v")
  const columns = await page.waitForFunction(() =>
    Number(/mouse-41-(\d+)-/.exec(document.querySelector(".xterm-rows")?.textContent ?? "")?.[1]),
  )
  const pointed = await page.$eval(".xterm-screen", (node) => {
    const box = node.getBoundingClientRect()
    const rows = node.querySelector(".xterm-rows")!
    const height = rows.firstElementChild!.getBoundingClientRect().height
    return { left: box.left, top: box.top, width: box.width, height }
  })
  const width = pointed.width / (await columns.jsonValue())
  await page.mouse.click(pointed.left + width * 40.5, pointed.top + pointed.height * 5.5)
  const report = await page.waitForFunction(() => {
    const text = document.querySelector(".xterm-rows")?.textContent ?? ""
    return /\[<0;(\d+);(\d+)M/.exec(text)?.slice(1).map(Number)
  })
  const [across, down] = (await report.jsonValue()) as [number, number]
  assert.equal(Math.floor(across / 10), 40)
  assert.equal(Math.floor(down / 20), 5)
  await page.keyboard.down("Control")
  await page.keyboard.press("c")
  await page.keyboard.up("Control")
  await enter("printf '\\e[?1000l\\e[?1006l\\e[?1016l'; echo mouse-off-$answer")
  await screen("mouse-off-41")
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
  await s.until(async () => !alive(firstPid), "the stdio server to stop with throne")
  await s.until(async () => replayed, "terminal to reattach without a page reload")
  await screen("ready-41")
  await enter("echo resumed-$((answer+1))")
  await screen("resumed-42")
  await assertAdmission()
  // The linked key is served from what was read and sealed before: listed again, never read.
  assert.equal(await served("STRIPE_KEY"), "sk-journey-0002")
  assert.equal((await vaults.read()).calls["item get"], undefined)
  // Removing a linked secret deletes its field in the vault.
  const removed = await fetch(`${base}/api/secrets/OLD_KEY`, { method: "DELETE" })
  assert.equal(removed.status, 200)
  assert.equal(
    (await vaults.read()).items[0]!.fields.some((one) => one.label === "OLD_KEY"),
    false,
  )
  // Unlinking keeps the key served, as a reference read from 1Password.
  const links = await s.tool<{ links: Array<{ id: string; mode: string }> }>(
    "list_secret_links",
    {},
  )
  const keys = links.links.find((one) => one.mode === "keys")!
  const unlinked = await s.tool<{ keptAsReferences: number }>("unlink_vault", { id: keys.id })
  assert.equal(unlinked.keptAsReferences, 1)
  assert.equal(await served("STRIPE_KEY"), "sk-journey-0002")
  // The new throne starts the stdio server again on the first call.
  assert.equal(await gatewayTool("stdio_env", { name: "STDIO_TOKEN" }), "journey-secret-42")
  assert.notEqual(Number((await gatewayTool("stdio_pid")).split(" ")[0]), firstPid)
  await session.detach()
  await page.goto(`${base}/settings/server/advanced`)
  assert.equal(
    await page.$eval(await field("Access team"), (input) => (input as HTMLInputElement).value),
    "throne-e2e",
  )
  await page.waitForFunction((target) => document.body.innerText.includes(target), {}, access)
  await page.goto(`${base}/settings/server/admins`)
  assert.equal(
    await page.$eval(await field("Admins"), (input) => (input as HTMLInputElement).value),
    "tester@example.test",
  )
}
