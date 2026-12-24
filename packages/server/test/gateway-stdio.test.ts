import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type GatewayInput, type GatewayServer, mcpHeaders, modernParams } from "@throne/protocol"
import { Gateway } from "../src/gateway/catalog.ts"
import { Client } from "../src/gateway/client.ts"
import { gatewayRoute } from "../src/gateway/http.ts"
import { eventsExtension, type Fields, modern, object, prefix } from "../src/gateway/protocol.ts"
import { owner } from "../src/gateway/registry.ts"
import { StdioClient, type StdioOptions } from "../src/gateway/stdio.ts"
import { memoryStore } from "../src/store.ts"

const fixture = join(import.meta.dir, "stdio-server.ts")
const clean: Array<() => unknown> = []
afterEach(async () => {
  for (const fn of clean.splice(0).reverse()) await fn()
})

async function world(stdio: StdioOptions = {}) {
  const db = await memoryStore()
  const reads: Array<{ names: ReadonlyArray<string>; by: string }> = []
  const gateway = await Gateway.open(db, {
    origins: () => ["http://127.0.0.1:8290"],
    allowLocalHttp: true,
    syncMs: 5000,
    stdio: {
      stopMs: 500,
      secrets: async (names, by) => {
        reads.push({ names, by })
        const kept: Record<string, string> = { FIXTURE_TOKEN: "sekrit-value-123" }
        const values: Record<string, string> = {}
        const missing: Record<string, string> = {}
        for (const name of names)
          if (kept[name]) values[name] = kept[name]
          else missing[name] = `no secret ${name}`
        return { values, missing }
      },
      ...stdio,
    },
  })
  clean.push(async () => {
    gateway.stop()
    await db.close()
  })
  const input = (id: string, extra: Partial<GatewayInput> = {}): GatewayInput => ({
    id,
    name: id,
    description: "stdio fixture",
    enabled: true,
    auth: "none",
    mode: "shared",
    transport: "stdio",
    command: process.execPath,
    args: [fixture],
    ...extra,
  })
  const save = (id: string, extra: Partial<GatewayInput> = {}) =>
    gateway.registry.save(input(id, extra), owner.user)
  let n = 0
  const post = (method: string, params: Fields = {}, path = "/gw/mcp") => {
    const request = new Request("http://127.0.0.1:8290" + path, {
      method: "POST",
      headers: mcpHeaders(method, params),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++n,
        method,
        params: modernParams(params, { name: "stdio-test", version: "1" }),
      }),
    })
    return gatewayRoute(request, gateway, owner)
  }
  const rpc = async (method: string, params: Fields = {}, path = "/gw/mcp") => {
    return (await (await post(method, params, path)).json()) as Fields & {
      result: Fields & { content: Array<{ text: string }> }
      error?: { message: string }
    }
  }
  const text = async (name: string, args: Fields = {}) =>
    (await rpc("tools/call", { name, arguments: args })).result.content[0]!.text
  return { db, gateway, save, post, rpc, text, reads }
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
async function until(check: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return
    await Bun.sleep(50)
  }
  throw new Error(`timed out waiting for ${what}`)
}

test("a stdio server's tools reach gateway callers, with its env and secrets, from one shared process", async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "stdio-cwd-")))
  clean.push(() => rmSync(cwd, { recursive: true, force: true }))
  const { save, post, rpc, text, reads, gateway } = await world()
  await save("fixture", { env: { PLAIN: "plain value" }, secrets: ["FIXTURE_TOKEN"], cwd })
  const tools = (await rpc("tools/list")).result.tools as Fields[]
  expect(tools.map((t) => t.name)).toEqual([
    "fixture_env",
    "fixture_pid",
    "fixture_crash",
    "fixture_slow",
  ])
  expect(await text("fixture_env", { name: "PLAIN" })).toBe("plain value")
  expect(await text("fixture_env", { name: "FIXTURE_TOKEN" })).toBe("sekrit-value-123")
  // Nothing of throne's own environment beyond what a program needs to run.
  process.env.THRONE_STDIO_LEAK = "leaked"
  clean.push(() => delete process.env.THRONE_STDIO_LEAK)
  expect(await text("fixture_env", { name: "THRONE_STDIO_LEAK" })).toBe("<unset>")
  const [pid, dir] = (await text("fixture_pid")).split(" ")
  expect(dir).toBe(cwd)
  // The direct route and every caller share one process.
  const direct = await rpc("tools/call", { name: "pid" }, "/gw/s/fixture/mcp")
  expect(direct.result.content[0]!.text.split(" ")[0]).toBe(pid!)
  expect(reads).toEqual([{ names: ["FIXTURE_TOKEN"], by: "gateway fixture" }])
  expect(gateway.view(gateway.registry.get("fixture"), owner.user).status).toBe("connected")

  // Progress from the process reaches the caller's own request.
  const response = await post("tools/call", {
    name: "fixture_slow",
    _meta: { progressToken: "p1" },
  })
  const frames = (await response.text())
    .trim()
    .split("\n\n")
    .map((frame) => JSON.parse(frame.slice(6)))
  expect(frames[0].params.progressToken).toBe("p1")
  expect(frames[1].result.content[0].text).toBe("done")

  // A crash fails the call in flight; the next call starts it again.
  const crashed = await rpc("tools/call", { name: "fixture_crash" })
  expect(crashed.error).toBeDefined()
  await until(() => !alive(Number(pid)), "the crashed process to go")
  const [again] = (await text("fixture_pid")).split(" ")
  expect(again).not.toBe(pid)

  // Saving a change stops the old process; stopping the gateway stops the new one.
  await save("fixture", { env: { PLAIN: "changed" } })
  await until(() => !alive(Number(again)), "the replaced process to stop")
  expect(await text("fixture_env", { name: "PLAIN" })).toBe("changed")
  const [last] = (await text("fixture_pid")).split(" ")
  gateway.stop()
  await until(() => !alive(Number(last)), "the gateway's stop to end the process")
})

test("callers sharing the process keep their own progress, and a refresh lets calls finish", async () => {
  const { save, gateway, text } = await world()
  await save("fixture")
  const seen: Array<[string, unknown]> = []
  const slow = (who: string, ms = 50) =>
    gateway.callTool(
      owner,
      "fixture",
      "slow",
      { arguments: { ms }, _meta: { progressToken: 1 } },
      undefined,
      (msg) => seen.push([who, (msg.params as Fields).progressToken]),
    )
  const both = await Promise.all([slow("a"), slow("b")])
  expect(both.map((r) => (r.content as Array<{ text: string }>)[0]!.text)).toEqual(["done", "done"])
  expect(seen.toSorted()).toEqual([
    ["a", 1],
    ["b", 1],
  ])
  const [pid] = (await text("fixture_pid")).split(" ")
  const running = slow("c", 600)
  await Bun.sleep(100)
  await gateway.refresh(gateway.registry.get("fixture"), owner.user)
  expect(((await running).content as Array<{ text: string }>)[0]!.text).toBe("done")
  await until(() => !alive(Number(pid)), "the refreshed process to stop once idle")
  expect((await text("fixture_pid")).split(" ")[0]).not.toBe(pid)
})

test("a server that cannot start says why, its secrets masked, and a missing secret is named", async () => {
  const { save, gateway } = await world({})
  await save("broken", { env: { STDIO_FIXTURE_FAIL: "x" } })
  await gateway.refresh(gateway.registry.get("broken"), owner.user)
  const view = gateway.view(gateway.registry.get("broken"), owner.user)
  expect(view.status).toBe("error")
  expect(view.message).toBe("exited with code 3: refusing to start with x")

  // A server that prints its own secret to stderr as it fails.
  const s = await save("masked", {
    secrets: ["FIXTURE_TOKEN"],
    command: "/bin/sh",
    args: ["-c", 'echo "bad token $FIXTURE_TOKEN" >&2; exit 2'],
  })
  await gateway.refresh(s, owner.user)
  expect(gateway.view(s, owner.user).message).toBe(
    "exited with code 2: bad token ⟨secret FIXTURE_TOKEN⟩",
  )

  const missing = await save("missing", { secrets: ["NOT_KEPT"] })
  await gateway.refresh(missing, owner.user)
  expect(gateway.view(missing, owner.user).message).toBe("secret NOT_KEPT: no secret NOT_KEPT")

  const absent = await save("absent", { command: "/no/such/server" })
  await gateway.refresh(absent, owner.user)
  expect(gateway.view(absent, owner.user).message).toBe("/no/such/server: command not found")
})

test("on another machine it runs through herdr-core's target, its environment sent on stdin", async () => {
  const machines: string[] = []
  // A via machine whose command runs the script here: the bootstrap that runs
  // on the far side, with no ssh in the way.
  const { save, text } = await world({
    machine: async (name) => {
      machines.push(name)
      return name === "far" ? { target: "sh -c", via: true } : undefined
    },
  })
  const cwd = realpathSync(tmpdir())
  await save("remote", {
    host: "far",
    cwd,
    env: { PLAIN: 'it\'s "quoted" $HOME\nand two lines' },
    secrets: ["FIXTURE_TOKEN"],
  })
  expect(await text("remote_env", { name: "PLAIN" })).toBe('it\'s "quoted" $HOME\nand two lines')
  expect(await text("remote_env", { name: "FIXTURE_TOKEN" })).toBe("sekrit-value-123")
  expect((await text("remote_pid")).split(" ")[1]).toBe(cwd)
  expect(machines).toEqual(["far"])
})

const eventServer: GatewayServer = {
  id: "events",
  name: "events",
  description: "",
  url: "",
  auth: "none",
  mode: "shared",
  enabled: true,
  createdAt: 0,
  updatedAt: 0,
}

function eventProcess(script: string, options: StdioOptions = {}) {
  const client = new StdioClient(
    {
      ...eventServer,
      transport: "stdio",
      command: process.execPath,
      args: [
        "-e",
        `
        const prefix = "io.modelcontextprotocol/"
        const send = msg => console.log(JSON.stringify({ jsonrpc: "2.0", ...msg }))
        const lines = require("node:readline").createInterface({ input: process.stdin })
        ${script}
        `,
      ],
    },
    options,
    () => {},
  )
  clean.push(() => client.close())
  return client
}

test("a silent discovery probe is replaced; even a legacy Events claim cannot enable RPCs", async () => {
  const client = eventProcess(
    `
    let probed = false
    let requests = 0
    lines.on("line", line => {
      const { id, method, params } = JSON.parse(line)
      if (method === "server/discover") probed = true
      else if (method === "initialize") {
        if (probed || params.capabilities.extensions || params._meta) process.exit(2)
        send({ id, result: {
          protocolVersion: "2025-06-18",
          capabilities: { extensions: { [prefix + "events"]: {} } }
        } })
      } else if (method.startsWith("events/")) requests++
      else if (method === "tools/list") send({ id, result: { requests } })
    })
    `,
    { startMs: 500 },
  )
  const signal = AbortSignal.timeout(3000)
  expect((await client.connect(signal)).events).toBe(false)
  await expect(client.call("events/list", {}, signal)).rejects.toMatchObject({ code: -32601 })
  expect(await client.call("tools/list", {}, signal)).toEqual({ requests: 0 })
})

test("stdio streams demultiplex while busy, cancel independently and finish without a final result", async () => {
  const client = eventProcess(`
    const streams = new Map()
    const notify = (id, kind, fields) => send({
      method: "notifications/events/" + kind,
      params: { ...fields, _meta: { [prefix + "subscriptionId"]: id } }
    })
    lines.on("line", line => {
      const { id, method, params } = JSON.parse(line)
      if (method === "notifications/cancelled") {
        if (streams.get(params.requestId) !== "first") process.exit(3)
        streams.delete(params.requestId)
        for (const key of streams.keys()) {
          notify(key, "heartbeat", { cursor: "after-cancel" })
          notify(key, "terminated", { error: { code: -32024, message: "Forbidden" } })
        }
        return
      }
      const meta = params._meta
      if (meta[prefix + "protocolVersion"] !== "${modern}" ||
          !meta[prefix + "clientCapabilities"].extensions[prefix + "events"] ||
          meta.untrusted) process.exit(4)
      if (method === "server/discover") send({ id, result: {
        supportedVersions: ["${modern}"],
        capabilities: { extensions: { [prefix + "events"]: {} } }
      } })
      else if (method === "events/stream") {
        streams.set(id, params.name)
        notify(-1, "heartbeat", { cursor: "wrong" })
        notify(id, "active", { cursor: params.name, heartbeatMs: 30000, truncated: false })
      } else if (method === "tools/list") send({ id, result: { open: streams.size } })
    })
  `)
  const first = new AbortController()
  const signal = AbortSignal.timeout(3000)
  const frames: string[] = []
  const release = Promise.withResolvers<void>()
  const stream = (name: string, signal: AbortSignal) =>
    client.stream(
      { name, arguments: {}, cursor: null, _meta: { untrusted: true } },
      signal,
      new Headers(),
      async (method, params) => {
        frames.push(`${name}:${method}:${params.cursor}`)
        if (params.cursor === "second") await release.promise
      },
    )
  const cancelled = stream("first", AbortSignal.any([first.signal, signal])).catch((e) => e)
  const other = stream("second", signal)
  await until(() => frames.length >= 2, "both active notifications")
  expect(await client.call("tools/list", {}, signal)).toEqual({ open: 2 })
  first.abort(new Error("stop first"))
  expect((await cancelled).message).toBe("stop first")
  expect(await client.call("tools/list", {}, signal)).toEqual({ open: 1 })
  expect(frames).toEqual([
    "first:notifications/events/active:first",
    "second:notifications/events/active:second",
  ])
  release.resolve()
  await other
  expect(frames.slice(2)).toEqual([
    "second:notifications/events/heartbeat:after-cancel",
    "second:notifications/events/terminated:undefined",
  ])
})

test("HTTP streams mirror the translated name, reject foreign frames and close on abort", async () => {
  const { gateway } = await world()
  let closed = false
  let offered: unknown = {}
  const received: Headers[] = []
  const peer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const { id, method, params } = object(await req.json())
      if (method === "server/discover")
        return Response.json({
          jsonrpc: "2.0",
          id,
          result: {
            supportedVersions: [modern],
            capabilities: { extensions: { [eventsExtension]: offered } },
          },
        })
      received.push(req.headers)
      const wrong = object(params).name === "wrong"
      return new Response(
        new ReadableStream({
          start(controller) {
            const msg = {
              jsonrpc: "2.0",
              method: "notifications/events/active",
              params: {
                cursor: "live",
                heartbeatMs: 30000,
                truncated: false,
                _meta: { [prefix + "subscriptionId"]: wrong ? "foreign" : id },
              },
            }
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(msg)}\r\n\r\n`))
          },
          cancel() {
            if (!wrong) closed = true
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      )
    },
  })
  clean.push(() => peer.stop(true))
  const client = new Client(
    { ...eventServer, url: peer.url.href },
    owner.user,
    gateway.credentials,
    () => {},
  )
  clean.push(() => client.close())
  const deadline = AbortSignal.timeout(3000)
  const stop = new AbortController()
  const frames: unknown[] = []
  const headers = new Headers({ "Mcp-Param-Region": "eu", "X-Private": "no" })
  const stream = (name: string) =>
    client.stream(
      { name, arguments: { region: "eu" }, cursor: null },
      AbortSignal.any([deadline, stop.signal]),
      headers,
      async (_, params) => {
        frames.push(params.cursor)
        stop.abort()
      },
    )
  await expect(stream("wrong")).rejects.toThrow("Unexpected stream message")
  expect(frames).toEqual([])
  await expect(stream("incident.created")).rejects.toThrow()
  await until(() => closed, "SSE cancellation")
  expect(frames).toEqual(["live"])
  expect(received[1]!.get("Mcp-Name")).toBe("incident.created")
  expect(received[1]!.get("Mcp-Param-Region")).toBe("eu")
  expect(received[1]!.has("X-Private")).toBe(false)
  offered = []
  client.rediscover()
  await expect(client.call("events/list", {}, deadline)).rejects.toMatchObject({ code: -32601 })
  expect(received).toHaveLength(2)
})

test("registration keeps stdio and HTTP apart and secrets out of env", async () => {
  const { save } = await world()
  const refused = async (extra: Partial<GatewayInput>) =>
    save("x", extra).then(
      () => "saved",
      (e: Error) => e.message,
    )
  expect(await refused({ env: { TOKEN: "op://vault/item/field" } })).toContain("secrets instead")
  expect(await refused({ url: "https://example.com/mcp" })).toBe("a stdio server has no url")
  expect(await refused({ command: " " })).toBe("a stdio server needs a command")
  expect(await refused({ auth: "bearer", bearer: "t" })).toContain("auth none")
  expect(await refused({ mode: "per_user" })).toContain("mode shared")
  expect(await refused({ secrets: ["bad-name"] })).toBe("invalid secret name bad-name")
  expect(await refused({ cwd: "relative" })).toBe("cwd must be an absolute path")
  expect(await refused({ transport: "http", url: "https://example.com/mcp" })).toContain(
    "for transport stdio",
  )
  const saved = await save("x", { env: { A: "1" }, secrets: ["S", "S"], host: "minime" })
  expect(saved).toMatchObject({ url: "", transport: "stdio", secrets: ["S"], host: "minime" })
})
