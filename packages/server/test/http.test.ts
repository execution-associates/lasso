import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { scratchDb } from "@lasso/chat-server/pg"
import { migrateAll } from "../src/store.ts"
import { actionRoutes, httpHandler, route } from "../src/http.ts"
import { serverSettingActions } from "../src/api-server-settings.ts"
import { action, fields, text } from "../src/actions.ts"

test("action paths override body and query and preserve validation and response status", async () => {
  const write = action({
    name: "rename",
    description: "Rename a record",
    method: "PUT",
    path: "records/:id",
    input: fields({ id: text, title: text }),
    run: ({ id, title }) => ({ id, title }),
    status: 201,
  })
  const handle = httpHandler(actionRoutes("local", [write], (_, run) => run()).routes)
  const put = (id: string, body: string) => {
    const url = new URL(`/api/records/${id}?id=query&title=query`, "http://localhost")
    return handle({ url, request: new Request(url, { method: "PUT", body }), caller: undefined })
  }
  for (const id of ["simple", "remote%2Ft1"]) {
    const response = await put(id, JSON.stringify({ id: "body", title: "edited" }))
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ id: decodeURIComponent(id), title: "edited" })
  }
  expect((await put("simple", "{")).status).toBe(400)
  expect((await put("simple", '{"title":3}')).status).toBe(400)
})

test("Access cannot change admission through direct or normalized action routes", async () => {
  let changed = false
  const actions = serverSettingActions({
    view: async () => ({}),
    set: async () => {
      changed = true
      return []
    },
    connect: async () => ({}),
  })
  const handle = httpHandler(actionRoutes("access", actions, (_, run) => run()).routes)
  for (const path of [
    "server-settings/access",
    "server%2Dsettings/access",
    "/server-settings//access/",
  ]) {
    const url = new URL(`/api/${path}`, "http://localhost")
    const request = new Request(url, {
      method: "PUT",
      body: JSON.stringify({ settings: { LASSO_ACCESS_TEAM: "other" } }),
    })
    const response = await handle({
      url,
      request,
      caller: { email: "admin@example.test", commonName: "" },
    })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({
      error: "the Access settings change only from this machine",
    })
  }
  expect(changed).toBe(false)
})

test("parallel requests keep their admitted identity and decode path parameters once", async () => {
  const handle = httpHandler([
    route("/profile/:name", async ({ caller }, { name }) => {
      await Promise.resolve()
      return Response.json([caller?.email, name])
    }),
    route("/*", () => new Response("missing", { status: 404 })),
  ])
  const get = (path: string, email: string) => {
    const url = new URL(path, "http://localhost")
    return handle({ url, request: new Request(url), caller: { email, commonName: "" } })
  }
  const [a, b] = await Promise.all([
    get("/profile/a%2Fb", "first"),
    get("/profile/a%252Fb", "second"),
  ])
  expect(await a.json()).toEqual(["first", "a/b"])
  expect(await b.json()).toEqual(["second", "a%2Fb"])
  for (const path of ["/Profile/a", "/profile//a", "/%70rofile/a", "/profile/a/"]) {
    expect((await get(path, "third")).status).toBe(404)
  }
})

test("real listeners isolate bot routes and preserve JSON, streams, uploads and upgrades", async () => {
  const { db, address } = await scratchDb(migrateAll)
  const home = await mkdtemp(join(tmpdir(), "lasso-http-"))
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "../src/main.ts")], {
    env: {
      HOME: home,
      PATH: process.env.PATH,
      LASSO_DATABASE_URL: address,
      LASSO_RUNNER: "0",
      LASSO_PORT: "0",
      LASSO_LISTEN_BOTS: "127.0.0.1:0",
      LASSO_STATE_DIR: home,
    },
    stdout: "pipe",
    stderr: "inherit",
  })
  try {
    const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader()
    let log = ""
    while (!/listening for bots on http:\/\/[^\n]+\n/.test(log)) {
      const { value, done } = await reader.read()
      if (done) throw new Error(`Server exited before listening: ${log}`)
      log += value
    }
    reader.releaseLock()
    const local = /lasso listening on (http:\/\/\S+)/.exec(log)![1]!
    const bots = /listening for bots on (http:\/\/\S+)/.exec(log)![1]!
    for (const path of [
      "/api/fleet",
      "/api/file/raw",
      "/ws/term?t=t1",
      "/ws/docs/one",
      "/mcp",
      "/",
    ]) {
      expect((await fetch(bots + path)).status).toBe(404)
    }
    expect(
      (await fetch(local + "/api/fleet", { headers: { origin: "https://foreign.test" } })).status,
    ).toBe(403)
    for (const path of ["/api/fleet", "/api//%66leet/"]) {
      expect(await (await fetch(local + path)).json()).toMatchObject({ connected: false })
    }
    const terminals = await fetch(local + "/api/terminals")
    expect(terminals.status).toBe(503)
    expect(await terminals.json()).toEqual({ error: "herdr-core is not connected" })
    expect((await fetch(local + "/api/terminals/t1/transcript/image")).status).toBe(404)
    expect((await fetch(bots + "/gw/unknown")).status).toBe(403)
    expect((await fetch(bots + "/bot-mcp", { method: "POST" })).status).toBe(401)
    expect((await fetch(local + "/mcp")).headers.get("allow")).toBe("POST")
    expect(
      await (await fetch(local + "/api/chat-queue/mine/take", { method: "POST" })).json(),
    ).toEqual({ error: "x-lasso-terminal is required" })
    const stream = await fetch(local + "/api/fleet", { headers: { accept: "text/event-stream" } })
    expect(stream.headers.get("content-type")).toBe("text/event-stream")
    const body = stream.body!.getReader()
    expect(new TextDecoder().decode((await body.read()).value)).toStartWith("data: ")
    await body.cancel()
    const upload = await fetch(local + "/api/paste-file?name=test.txt", {
      method: "POST",
      body: "abcdef",
    })
    const { path: uploaded } = (await upload.json()) as { path: string }
    const file = await fetch(local + "/api/file/raw?path=" + encodeURIComponent(uploaded), {
      headers: { range: "bytes=1-3" },
    })
    expect(file.status).toBe(206)
    expect(await file.text()).toBe("bcd")
    for (const path of ["/ws/term?t=t1", "/ws/docs/missing"]) {
      const { promise, resolve, reject } = Promise.withResolvers<void>()
      const socket = new WebSocket(local.replace("http:", "ws:") + path)
      socket.addEventListener("open", () => {
        socket.close()
        resolve()
      })
      socket.addEventListener("error", () => reject(new Error(`upgrade failed: ${path}`)))
      await promise
    }
  } finally {
    child.kill("SIGKILL")
    await child.exited
    await db.close()
    await rm(home, { recursive: true, force: true })
  }
}, 20000)
