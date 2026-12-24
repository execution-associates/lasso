import { ompSchemas } from "./omp-schemas.ts"
import { afterEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Drafts } from "../src/drafts.ts"
import { prepareOmpExtension } from "../src/omp-live.ts"

interface Editor {
  text: string
  symbols?: Readonly<Record<string, string>>
}

interface Options {
  kind?: "main" | "sub"
  mode?: "tui" | "rpc" | "json" | "print"
  hasUI?: boolean
  supportsEditor?: boolean
  read?: boolean
  write?: boolean
  route?: "drafts" | "gone" | "broken"
}

type Handler = (event: object, ctx: object) => unknown

const cleanups: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => {
  for (const clean of cleanups.splice(0).toReversed()) await clean()
})

const boot = async (editor: Editor, options: Options = {}) => {
  const home = await mkdtemp(join(tmpdir(), "omp-drafts-"))
  const before = {
    HOME: process.env.HOME,
    HC_TERMINAL_ID: process.env.HC_TERMINAL_ID,
    THRONE_URL: process.env.THRONE_URL,
  }
  const drafts = new Drafts()
  const hits: string[] = []
  const posts: unknown[] = []
  const tools = new Map<
    string,
    { name: string; execute: (...args: unknown[]) => Promise<{ isError: boolean }> }
  >()
  const arrived = Promise.withResolvers<void>()
  const disconnected = Promise.withResolvers<void>()
  const throne = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname
      hits.push(path)
      if (path.startsWith("/api/docs") || path.startsWith("/api/log")) {
        posts.push({
          path: path + new URL(request.url).search,
          method: request.method,
          body: request.method === "GET" ? null : await request.json(),
          terminal: request.headers.get("x-throne-terminal"),
        })
        return Response.json({ ok: true })
      }
      if (path.includes("page") || path.includes("share")) {
        posts.push({
          path,
          body: await request.json(),
          terminal: request.headers.get("x-throne-terminal"),
          session: request.headers.get("x-throne-session"),
        })
        return Response.json({ ok: true })
      }
      if (path === "/api/draft/mine") {
        request.signal.addEventListener("abort", () => disconnected.resolve(), { once: true })
        arrived.resolve()
      }
      if (options.route === "gone") return new Response(null, { status: 404 })
      if (options.route === "broken") return new Response(null, { status: 500 })
      return drafts.serve(request, path, true, () => true)
    },
  })
  const handlers = new Map<string, Handler[]>()
  const on = (name: string, handler: Handler) => {
    const held = handlers.get(name) ?? []
    held.push(handler)
    handlers.set(name, held)
  }
  const sent: string[] = []
  const context = (overrides: Options = {}) => {
    const one = { ...options, ...overrides }
    const ui = {
      ...(one.supportsEditor === false ? {} : { supportsEditor: true }),
      ...(one.read === false || one.write === false
        ? {}
        : {
            getEditorText: () => editor.text,
            setEditorText: (text: string) => {
              editor.text = text
            },
          }),
      theme: { symbols: { symbol: (key: string) => editor.symbols?.[key] ?? "" } },
    }
    return {
      agent: { kind: one.kind ?? "main" },
      mode: one.mode ?? "tui",
      hasUI: one.hasUI ?? true,
      ui,
      sessionManager: { getSessionFile: () => join(home, "session.jsonl") },
      model: undefined,
    }
  }
  const ctx = context()
  const emit = async (name: string, event: object = {}, at: object = ctx) => {
    for (const handler of handlers.get(name) ?? []) await handler(event, at)
  }
  const call = (body: object = {}) =>
    fetch(`http://127.0.0.1:${throne.port}/api/draft/t77`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-throne-terminal": "t77" },
      body: JSON.stringify(body),
    })
  Object.assign(process.env, {
    HOME: home,
    HC_TERMINAL_ID: "t77",
    THRONE_URL: `http://127.0.0.1:${throne.port}`,
  })
  // The generated extension is a runtime path: load it as omp does, not as a source module.
  const install = (await import(await prepareOmpExtension(home))).default
  install({
    on,
    getThinkingLevel: () => "medium",
    registerTool(tool: {
      name: string
      execute: (...args: unknown[]) => Promise<{ isError: boolean }>
    }) {
      tools.set(tool.name, tool)
    },
    zod: ompSchemas,
    sendUserMessage: async (text: string) => {
      sent.push(text)
    },
  })
  cleanups.push(async () => {
    await emit("session_shutdown", {}, ctx)
    throne.stop(true)
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await rm(home, { recursive: true, force: true })
  })
  return {
    posts,
    tools,
    arrived: arrived.promise,
    disconnected: disconnected.promise,
    context,
    ctx,
    emit,
    call,
    editor,
    hits,
    sent,
  }
}

test("an OMP main editor answers a read, its clear, and a conditional write", async () => {
  const { arrived, emit, call, editor, sent } = await boot({ text: "hello" })
  await emit("session_start")
  await arrived
  expect(await (await call()).json()).toEqual({ status: "ok", text: "hello", cursor: 5 })
  expect(await (await call({ expected: "hello", text: "", cursor: 0 })).json()).toEqual({
    status: "ok",
    text: "",
    cursor: 0,
  })
  expect(await (await call({ expected: "", text: "from chat", cursor: 4 })).json()).toEqual({
    status: "ok",
    text: "from chat",
    cursor: 9,
  })
  // The terminal moved on: its text is kept and reported, never replaced.
  editor.text = "typed here"
  expect(await (await call({ expected: "", text: "x", cursor: 1 })).json()).toEqual({
    status: "conflict",
    text: "typed here",
    cursor: 10,
  })
  expect(editor.text).toBe("typed here")
  expect(sent).toEqual([])
})

test("a picture or video in the composer keeps the draft out of the wire", async () => {
  const withImage = "see IMG #1"
  const editor = {
    text: withImage,
    symbols: { "chip.image": "IMG", "chip.video": "VID" },
  }
  const { arrived, emit, call } = await boot(editor)
  await emit("session_start")
  await arrived
  expect(await (await call()).json()).toEqual({ status: "unavailable", text: "", cursor: 0 })
  expect(await (await call({ expected: withImage, text: "see", cursor: 3 })).json()).toEqual({
    status: "unavailable",
    text: "",
    cursor: 0,
  })
  expect(editor.text).toBe(withImage)
  // omp's older marker is a picture too; plain text that looks like a number is not.
  editor.text = "an [Image #1] sticker"
  expect(await (await call()).json()).toMatchObject({ status: "unavailable" })
  editor.text = "issue #1"
  expect(await (await call()).json()).toEqual({ status: "ok", text: "issue #1", cursor: 8 })
})

test("a subagent, a headless session, or an editor without the API is never polled", async () => {
  const { arrived, context, emit, hits } = await boot({ text: "x" })
  for (const one of [
    { kind: "sub" as const },
    { mode: "rpc" as const },
    { mode: "print" as const, hasUI: false },
    { supportsEditor: false },
    { read: false },
    { write: false },
  ]) {
    await emit("session_start", {}, context(one))
  }
  // Absence is the assertion: give the loop's first turn real time to arrive.
  await Bun.sleep(30)
  expect(hits).toEqual([])
  // The same fake throne answers a supported context, so the absence above is not a broken probe.
  await emit("session_start", {}, context())
  await arrived
  expect(hits).toEqual(["/api/draft/mine"])
})

test("one loop serves every main session event, and a throne without the route is not asked again", async () => {
  const { arrived, context, emit, hits } = await boot({ text: "" })
  const ctx = context()
  await emit("session_start", {}, ctx)
  await arrived
  await emit("session_switch", {}, ctx)
  await emit("session_branch", {}, ctx)
  await emit("session_clear", {}, ctx)
  // A duplicate loop would have started a second poll during the handlers above.
  await Bun.sleep(0)
  expect(hits).toHaveLength(1)

  const gone = await boot({ text: "" }, { route: "gone" })
  await gone.emit("session_start", {}, gone.context())
  await gone.arrived
  await gone.emit("session_switch", {}, gone.context())
  // A halted bridge is an absence: give the poll it must not make time to arrive.
  await Bun.sleep(20)
  expect(gone.hits).toEqual(["/api/draft/mine"])
})

test("a failed poll backs off and the active editor rejoins when throne returns", async () => {
  const options: Options = { route: "broken" }
  const text = "look /home/me/.throne/uploads/dropped-files/shot.png"
  const { arrived, context, emit, hits, call } = await boot({ text }, options)
  await emit("session_start", {}, context())
  await arrived
  options.route = "drafts"
  expect(hits).toEqual(["/api/draft/mine"])
  expect(await (await call()).json()).toEqual({ status: "ok", text, cursor: text.length })
})

test("shutdown drops the pending poll", async () => {
  const held = await boot({ text: "kept" })
  const main = held.context()
  await held.emit("session_start", {}, main)
  await held.arrived
  await held.emit("session_shutdown", {}, main)
  // Shutdown aborts the client before the server necessarily sees the disconnect.
  await held.disconnected
  // With the poll gone, the next request waits out Drafts' short grace and answers unavailable.
  expect(await (await held.call()).json()).toEqual({
    status: "unavailable",
    text: "",
    cursor: 0,
  })
})

test("the shipped omp extension registers all page tools and binds requests to the session terminal", async () => {
  const { posts, tools, ctx } = await boot({ text: "" })
  const cases = [
    ["open_page", { path: "board.html", events: { deliver: { pick: "now" } } }],
    ["share", { page: "abc", visibility: "public" }],
    ["unshare", { page: "abc" }],
    ["list_shares", {}],
    ["send_page", { id: "abc", data: { n: 3 } }],
    ["page_state", { id: "abc", op: "get", key: "count", full: true }],
    ["page_events", { id: "abc", since: 2, limit: 10, deliver: { pick: "hold" } }],
  ] as const
  for (const [name, params] of cases) {
    const result = await tools
      .get(name)!
      .execute("id", { ...params, terminal: "t9" }, undefined, undefined, ctx)
    expect(result.isError).toBe(false)
    expect(posts.at(-1)).toEqual({
      path: `/api/${name.replace("_", "-")}`,
      terminal: "t77",
      session: "session",
      body: { ...params, terminal: "t77" },
    })
  }
})

test("omp fills a multi-line batch without submitting it", async () => {
  const { arrived, emit, call, editor, sent } = await boot({ text: "" })
  await emit("session_start")
  await arrived
  const text = "one\ntwo"
  expect(await (await call({ expected: "", text, cursor: text.length })).json()).toEqual({
    status: "ok",
    text,
    cursor: text.length,
  })
  expect(editor.text).toBe(text)
  expect(sent).toEqual([])
})

test("the shipped omp extension routes each Docs tool and attributes writes to the session", async () => {
  const { posts, tools, ctx } = await boot({ text: "" })
  const cases = [
    ["list_docs", { query: "a/b", archived: true }, "GET", "?query=a%2Fb&archived=true", null],
    ["create_doc", { title: "One" }, "POST", "", { title: "One", terminal: "t77" }],
    ["read_doc", { id: "doc_1", at: 2 }, "GET", "/doc_1?at=2", null],
    [
      "update_doc",
      { id: "doc_1", text: "abc", revision: 2 },
      "PATCH",
      "/doc_1",
      { text: "abc", revision: 2, terminal: "t77" },
    ],
    ["archive_doc", { id: "doc_1" }, "POST", "/doc_1/archive", {}],
    ["unarchive_doc", { id: "doc_1" }, "POST", "/doc_1/unarchive", {}],
    ["list_doc_history", { id: "doc_1" }, "GET", "/doc_1/history", null],
    ["restore_doc", { id: "doc_1", at: 2 }, "POST", "/doc_1/restore", { at: 2 }],
    ["delete_doc", { id: "doc_1" }, "DELETE", "/doc_1", {}],
  ] as const
  for (const [name, args, method, path, body] of cases) {
    const result = await tools
      .get(name)!
      .execute("id", { ...args, terminal: "t9" }, undefined, undefined, ctx)
    expect(result.isError).toBe(false)
    expect(posts.at(-1)).toEqual({ path: `/api/docs${path}`, method, body, terminal: "t77" })
  }
})

test("the shipped omp extension asks throne's log as the session's terminal", async () => {
  const { posts, tools, ctx } = await boot({ text: "" })
  for (const [name, args, path] of [
    ["search_log", { query: "a/b", kind: "push", limit: 5 }, "?query=a%2Fb&kind=push&limit=5"],
    ["read_log", { id: 41 }, "/entries/41"],
  ] as const) {
    await tools.get(name)!.execute("id", args, undefined, undefined, ctx)
    expect(posts.at(-1)).toEqual({
      path: `/api/log${path}`,
      method: "GET",
      body: null,
      terminal: "t77",
    })
  }
})

test("omp blocks text edits without an integer revision before sending a request", async () => {
  const { posts, tools, ctx } = await boot({ text: "" })
  const update = tools.get("update_doc")!
  for (const revision of [undefined, 0, -1, 1.5])
    await expect(
      update.execute("id", { id: "doc_A", text: "", revision }, undefined, undefined, ctx),
    ).rejects.toThrow(/read_doc/)
  expect(posts).toHaveLength(0)
  await update.execute("id", { id: "doc_A", title: "Rename" }, undefined, undefined, ctx)
  expect(posts.at(-1)).toMatchObject({
    method: "PATCH",
    body: { title: "Rename", terminal: "t77" },
  })
})
