import { afterAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  admits,
  BrowserManager,
  type BrowserSpec,
  BrowserStore,
  BrowserTokens,
  cappedCommand,
  chromeArgs,
  parseActivePort,
  userAgentFor,
} from "../src/browsers.ts"
import { cdpAddress, cdpClose, cdpMessage, cdpOpen, type CdpSocket, serveCdp } from "../src/cdp.ts"
import { localFolder } from "../src/folder.ts"
import { writeBotBrowsers } from "../src/handoff.ts"
import { memoryStore } from "../src/store.ts"

/**
 * `p` once settled, as a function that answers or throws: bun's
 * expect(p).rejects on a database call still pending waits up to seconds.
 */
const settled = <T>(p: Promise<T>): Promise<() => T> =>
  p.then(
    (value) => () => value,
    (error: unknown) => () => {
      throw error
    },
  )

const dir = mkdtempSync(join(tmpdir(), "lasso-browsers-test-"))

const spec = (over: Partial<BrowserSpec> = {}): BrowserSpec => ({
  id: "b",
  name: "B",
  kind: "launch",
  cdpUrl: null,
  proxy: null,
  proxyBypass: null,
  headless: true,
  extraArgs: [],
  idleStopMinutes: 30,
  grants: [],
  defaultForAgents: false,
  ...over,
})

test("a socks proxy is Chromium's proxy, and nothing is resolved past it", () => {
  const args = chromeArgs(
    spec({ proxy: "socks5://10.0.0.2:1080", proxyBypass: "localhost" }),
    "/p",
    {
      userAgent: "UA",
    },
  )
  expect(args).toContain("--proxy-server=socks5://10.0.0.2:1080")
  expect(args).toContain("--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 10.0.0.2")
  expect(args).toContain("--proxy-bypass-list=localhost")
  expect(args).toContain("--headless=new")
  expect(args).toContain("--user-data-dir=/p")
  expect(args).toContain("--remote-debugging-port=0")
  expect(args).toContain("--user-agent=UA")
  expect(args.at(-1)).toBe("about:blank")
  const http = chromeArgs(spec({ proxy: "http://proxy:3128", headless: false }), "/p")
  expect(http).toContain("--proxy-server=http://proxy:3128")
  expect(http.some((one) => one.startsWith("--host-resolver-rules"))).toBe(false)
  expect(http).not.toContain("--headless=new")
  expect(userAgentFor("Google Chrome 142.0.7444.59 ")).toContain("Chrome/142.0.0.0")
  expect(parseActivePort("41234\n/devtools/browser/x\n")).toEqual({
    port: 41234,
    path: "/devtools/browser/x",
  })
  expect(() => parseActivePort("nope")).toThrow()
  expect(cappedCommand(["chrome"], { cpu: "200%", mem: "2G" }, true)).toEqual([
    "systemd-run",
    "--user",
    "--scope",
    "--quiet",
    "--collect",
    "-p",
    "CPUQuota=200%",
    "-p",
    "MemoryHigh=2G",
    "--",
    "env",
    "DBUS_SESSION_BUS_ADDRESS=disabled:",
    "chrome",
  ])
  expect(cappedCommand(["chrome"], { cpu: "200%", mem: "2G" }, false)).toEqual(["chrome"])
})

test("a browser's settings are checked, and one is the default for agents", async () => {
  const db = await memoryStore()
  const store = new BrowserStore(db)
  const base = { ...spec(), name: "Main" }
  const { id: _id, ...input } = base
  expect(await settled(store.create({ ...input, proxy: "socks5://user:pw@h:1080" }))).toThrow(
    /forwarder/,
  )
  expect(await settled(store.create({ ...input, proxy: "ftp://h:21" }))).toThrow(/socks5/)
  expect(await settled(store.create({ ...input, extraArgs: ["--user-data-dir=/x"] }))).toThrow(
    /lasso's/,
  )
  expect(await settled(store.create({ ...input, extraArgs: ["rm -rf"] }))).toThrow(/flag/)
  expect(await settled(store.create({ ...input, grants: ["Not A Bot"] }))).toThrow(/bot/)
  expect(await settled(store.create({ ...input, kind: "remote" }))).toThrow(/cdpUrl/)
  const first = await store.create({ ...input, defaultForAgents: true })
  expect(first).toMatchObject({ id: "main", grants: ["agents"] })
  const second = await store.create({ ...input, name: "Other", defaultForAgents: true })
  expect((await store.defaultForAgents())?.id).toBe(second.id)
  expect((await store.get("main"))?.defaultForAgents).toBe(false)
  const remote = await store.create({
    ...input,
    name: "Far",
    kind: "remote",
    cdpUrl: "http://h:9222/",
  })
  expect(remote.cdpUrl).toBe("http://h:9222")
  expect(await settled(store.create({ ...input }))).toThrow(/exists/)
  await db.close()
})

test("a token names its holder, is lasso's signature, and admits only while granted", () => {
  const tokens = new BrowserTokens(join(dir, "key"))
  const token = tokens.token("b", "bot-eba")
  expect(tokens.holderOf("b", token)).toBe("bot-eba")
  expect(tokens.holderOf("other", token)).toBeUndefined()
  expect(
    tokens.holderOf("b", `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`),
  ).toBeUndefined()
  expect(tokens.holderOf("b", "bot-eba")).toBeUndefined()
  // The same key, read again, signs the same way: tokens survive a restart.
  expect(new BrowserTokens(join(dir, "key")).holderOf("b", token)).toBe("bot-eba")
  expect(admits(spec({ grants: ["eba"] }), "bot-eba")).toBe(true)
  expect(admits(spec({ grants: [] }), "bot-eba")).toBe(false)
  expect(admits(spec({ grants: ["agents"] }), BrowserTokens.agentHolder())).toBe(true)
  expect(admits(spec(), "admin")).toBe(true)
})

// A stand-in Chromium: its JSON names its own port, its websocket echoes.
const chromium = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request, server) {
    const url = new URL(request.url)
    const own = `ws://127.0.0.1:${server.port}`
    if (url.pathname === "/json/version") {
      return Response.json({
        Browser: "Chrome/142",
        webSocketDebuggerUrl: `${own}/devtools/browser/abc`,
      })
    }
    if (url.pathname === "/json/list") {
      return Response.json([
        {
          id: "p1",
          webSocketDebuggerUrl: `${own}/devtools/page/p1`,
          devtoolsFrontendUrl: `/devtools/inspector.html?ws=127.0.0.1:${server.port}/devtools/page/p1`,
        },
      ])
    }
    if (url.pathname.startsWith("/devtools/")) {
      return server.upgrade(request, { data: url.pathname })
        ? undefined
        : new Response("no", { status: 400 })
    }
    return new Response("nope", { status: 404 })
  },
  websocket: {
    message(ws, message) {
      ws.send(`${ws.data}:${message}`)
    },
  },
})

const db = await memoryStore()
const store = new BrowserStore(db)
const tokens = new BrowserTokens(join(dir, "door-key"))
const manager = new BrowserManager(store, { dir })
await store.create({
  ...spec(),
  id: "far",
  name: "Far",
  kind: "remote",
  cdpUrl: `http://127.0.0.1:${chromium.port}`,
  grants: ["eba"],
})
const lasso = Bun.serve<CdpSocket>({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request, server) {
    const url = new URL(request.url)
    return (
      (await serveCdp(request, url, { store, manager, tokens }, (data) =>
        server.upgrade(request, { data }),
      )) ?? new Response("other", { status: 404 })
    )
  },
  websocket: { open: cdpOpen, message: cdpMessage, close: cdpClose },
})

afterAll(async () => {
  chromium.stop(true)
  lasso.stop(true)
  await db.close()
})

const base = () => `http://127.0.0.1:${lasso.port}`

test("the door answers Chromium's JSON with its own websocket addresses, to a holder only", async () => {
  const address = cdpAddress(base(), "far", tokens.token("far", "bot-eba"))
  const version = (await (await fetch(`${address}/json/version`)).json()) as Record<string, string>
  expect(version.webSocketDebuggerUrl).toBe(`${address.replace("http", "ws")}/devtools/browser/abc`)
  const list = (await (await fetch(`${address}/json/list`)).json()) as Array<Record<string, string>>
  expect(list[0]?.webSocketDebuggerUrl).toBe(`${address.replace("http", "ws")}/devtools/page/p1`)
  expect(list[0]?.devtoolsFrontendUrl).not.toContain(String(chromium.port))
  // A wrong token, someone else's browser, a revoked grant: no such page.
  expect((await fetch(`${base()}/cdp/b/far/bot-eba.wrong/json/version`)).status).toBe(404)
  const stranger = cdpAddress(base(), "far", tokens.token("far", "bot-stub"))
  expect((await fetch(`${stranger}/json/version`)).status).toBe(404)
  expect((await fetch(`${base()}/cdp/b/none/${tokens.token("none", "admin")}/json`)).status).toBe(
    404,
  )
  // A web page may not drive it, whatever it holds.
  const foreign = await fetch(`${address}/json/version`, {
    headers: { origin: "https://evil.example" },
  })
  expect(foreign.status).toBe(403)
})

test("the websocket is piped both ways, untouched", async () => {
  const address = cdpAddress(base(), "far", tokens.token("far", "admin"))
  const socket = new WebSocket(`${address.replace("http", "ws")}/devtools/page/p1`)
  const answer = await new Promise<string>((resolve, reject) => {
    socket.addEventListener("open", () => socket.send('{"id":1,"method":"Page.enable"}'))
    socket.addEventListener("message", (event) => resolve(String(event.data)))
    socket.addEventListener("error", () => reject(new Error("socket failed")))
  })
  expect(answer).toBe('/devtools/page/p1:{"id":1,"method":"Page.enable"}')
  socket.close()
})

test("the id-less browser socket reaches the browser's current one", async () => {
  const address = cdpAddress(base(), "far", tokens.token("far", "admin"))
  const socket = new WebSocket(`${address.replace("http", "ws")}/devtools/browser`)
  const answer = await new Promise<string>((resolve, reject) => {
    socket.addEventListener("open", () => socket.send("hi"))
    socket.addEventListener("message", (event) => resolve(String(event.data)))
    socket.addEventListener("error", () => reject(new Error("socket failed")))
  })
  expect(answer).toBe("/devtools/browser/abc:hi")
  socket.close()
})

test("a bot's browsers are chrome-devtools-mcp servers in its .mcp.json, its own entries kept", async () => {
  const folder = mkdtempSync(join(dir, "bot-"))
  await writeFile(
    join(folder, ".mcp.json"),
    JSON.stringify({ mcpServers: { "lasso-chat": { command: "relay" } } }),
  )
  const bot = localFolder(folder)
  await writeBotBrowsers(
    bot,
    [{ id: "far", url: "http://127.0.0.1:8390/cdp/b/far/bot-eba.x" }],
    null,
  )
  let servers = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8")).mcpServers
  expect(servers["lasso-chat"]).toEqual({ command: "relay" })
  expect(servers.browser).toEqual({
    command: "npx",
    args: [
      "-y",
      "chrome-devtools-mcp@1.10.1",
      "--wsEndpoint",
      "ws://127.0.0.1:8390/cdp/b/far/bot-eba.x/devtools/browser",
      "--no-usage-statistics",
      "--no-performance-crux",
    ],
  })
  // A `browser` of the bot's own stays; lasso's takes another name. A grant gone, its entry goes.
  servers.browser = { command: "my-browser-tool" }
  await writeFile(join(folder, ".mcp.json"), JSON.stringify({ mcpServers: servers }))
  await writeBotBrowsers(bot, [{ id: "near", url: "http://h/cdp/b/near/bot-eba.y" }], "/bin/cdm")
  servers = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8")).mcpServers
  expect(servers.browser).toEqual({ command: "my-browser-tool" })
  expect(servers["browser-near"].command).toBe("/bin/cdm")
  await writeBotBrowsers(bot, [], null)
  servers = JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8")).mcpServers
  expect(Object.keys(servers).toSorted()).toEqual(["browser", "lasso-chat"])
})
