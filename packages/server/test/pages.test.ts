import { connectDb, scratchDb, type Db } from "@throne/chat-server/pg"
import { afterEach, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, writeFileSync, symlinkSync, mkdirSync, unlinkSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { decodeArgs, actionTools, type ThroneAction } from "../src/actions.ts"
import { Files, type OpenRequest } from "../src/files.ts"
import { refuse } from "../src/guard.ts"
import { openBytes } from "../src/file-media.ts"
import { besideFile, PageTokens, pageTokens } from "../src/page-assets.ts"
import type { Terminal } from "@throne/protocol"
import { pageAddress, pageOwnerAt } from "../src/page-owner.ts"
import { PageEvents } from "../src/page-events.ts"
import { settingsActions, type SettingsDeps } from "../src/api-settings.ts"
import { PageState } from "../src/page-state.ts"
import { openFileStream, PageMessages } from "../src/page-messages.ts"
import {
  pageRoute,
  pageEventsConfig,
  pageActions,
  pageIdOf,
  servePage,
  type PageOwner,
} from "../src/pages.ts"
import { memoryStore, migrateAll } from "../src/store.ts"
import { libraryActions, removeLibraryPage } from "../src/library.ts"

const call = async <T>(): Promise<T> => {
  throw new Error("this machine's files are read from disk")
}

const opened: Array<Db> = []
afterEach(async () => {
  await Promise.all(opened.splice(0).map((db) => db.close()))
})

const setup = async (provided?: Db) => {
  const store = provided ?? (await memoryStore())
  opened.push(store)
  const files = new Files(call)
  const heard: Array<OpenRequest> = []
  files.watch((one) => heard.push(one))
  const dir = mkdtempSync(join(tmpdir(), "throne-page-"))
  const owners: Record<string, PageOwner> = {
    t1: { page: "agent-one", address: "t1", machine: null, cwd: dir, title: "Agent one" },
    // A tab's terminal belongs to its agent.
    t2: { page: "agent-one", address: "t1", machine: null, cwd: dir },
  }
  const messages = new PageMessages()
  const events = new PageEvents({
    db: store,
    config: (page, id) => pageEventsConfig(store, page, id),
    title: () => "Board",
  })
  const state = new PageState(store)
  const [open, send, read, stateTool] = pageActions({
    state,
    events,
    messages,
    store,
    files,
    ownerAt: (address) => owners[address],
    sessionTerminal: async (session) => (session === "s1" ? { address: "t1" } : undefined),
  }) as ReadonlyArray<ThroneAction & { run: (args: unknown) => Promise<unknown> }>
  const get = (page: string, id: string, headers: Record<string, string> = {}, method = "GET") =>
    servePage(
      new Request(`http://throne/api/pages/${page}/${id}`, { method, headers }),
      store,
      call,
      page,
      id,
    )
  return {
    store,
    heard,
    dir,
    state,
    stateTool: stateTool!,
    open: open!,
    send: send!,
    read: read!,
    events,
    get,
    messages,
  }
}

const uiState = async (store: Db) =>
  JSON.parse(
    (await store.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", "ui_state"))!.value,
  )

test("open_page keeps the page in its agent's pane, shown, and tells every throne page", async () => {
  const { store, heard, dir, open } = await setup()
  writeFileSync(join(dir, "report.html"), "<h1>hello</h1>")
  const answer = (await open.run({ path: "report.html", session: "s1" })) as {
    path: string
    tab: string
    shown: number
  }
  const id = pageIdOf(null, join(dir, "report.html"))
  expect(answer).toEqual({
    path: join(dir, "report.html"),
    page: "agent-one",
    tab: `p:${id}`,
    shown: 1,
  } as never)
  expect((await uiState(store)).panes["agent-one"]).toEqual({
    tabs: [`p:${id}`],
    selected: `p:${id}`,
    pages: {
      [id]: {
        path: join(dir, "report.html"),
        title: "report",
        address: "t1",
        nonce: expect.any(String),
        openedAt: expect.any(Number),
      },
    },
  })
  expect(heard.at(-1)?.page).toEqual({
    id,
    title: "report",
    openedAt: (await uiState(store)).panes["agent-one"].pages[id].openedAt,
  })
  // The same file again, from a tab of the agent, titled: the same tab, renamed and shown.
  await open.run({ path: join(dir, "report.html"), terminal: "t2", title: "Weekly report" })
  const pane = (await uiState(store)).panes["agent-one"]
  expect(pane.tabs).toEqual([`p:${id}`])
  expect(pane.pages[id].title).toBe("Weekly report")
})

test("an opened page brings back a pane put away, and keeps its other tabs", async () => {
  const { store, dir, open } = await setup()
  await store.run(
    "INSERT INTO kv (key, value) VALUES (?, ?)",
    "ui_state",
    JSON.stringify({ folded: {}, panes: { "agent-one": { tabs: ["files"], hidden: true } } }),
  )
  writeFileSync(join(dir, "a.html"), "<h1>a</h1>")
  await open.run({ path: join(dir, "a.html"), terminal: "t1" })
  const pane = (await uiState(store)).panes["agent-one"]
  expect(pane.hidden).toBeUndefined()
  expect(pane.tabs).toEqual(["files", `p:${pageIdOf(null, join(dir, "a.html"))}`])
})

test("open_page needs an agent throne runs", async () => {
  const { open } = await setup()
  await expect(open.run({ path: "/x.html" })).rejects.toThrow(/beside an agent/)
  await expect(open.run({ path: "/x.html", session: "unknown" })).rejects.toThrow(/beside an agent/)
})

test("an opened page is served as a private sandboxed document, while the Library keeps it", async () => {
  const { store, dir, open, get } = await setup()
  const path = join(dir, "page.html")
  writeFileSync(path, "<h1>hello</h1><script>parent.fetch('/api/fleet')</script>")
  await open.run({ path, terminal: "t1" })
  const id = pageIdOf(null, path)
  const answer = await get("agent-one", id)
  expect(answer.status).toBe(200)
  expect(answer.headers.get("content-type")).toContain("text/html")
  const policy = answer.headers.get("content-security-policy") ?? ""
  expect(policy).toContain("sandbox allow-scripts")
  // Never the page's own origin, throne's: it would read throne's cookies and API.
  expect(policy).not.toContain("allow-same-origin")
  const secret = (await get("agent-one", id, {}, "HEAD")).headers.get("Throne-Page-Bridge")
  expect(secret).toBeTruthy()
  const html = await answer.text()
  expect(html).toContain(`window.__throneBridge="${secret}"`)
  expect(html).toContain("<h1>hello</h1>")
  expect(answer.headers.get("cache-control")).toContain("no-store")
  const version = answer.headers.get("throne-page-version")
  expect(version).toBeTruthy()
  expect((await get("agent-one", id, {}, "HEAD")).headers.get("throne-page-version")).toBe(version)
  expect(answer.headers.get("cache-control")).toContain("no-transform")
  expect((await get("agent-one", id, {}, "POST")).status).toBe(405)
  expect((await get("agent-one", "000000000000")).status).toBe(404)
  expect((await get("someone-else", id)).status).toBe(404)
  // Its tab closed: the pane forgets it, the Library keeps it and it is still served.
  const state = await uiState(store)
  state.panes["agent-one"].tabs = []
  await store.run("UPDATE kv SET value = ? WHERE key = ?", JSON.stringify(state), "ui_state")
  const { readUiState } = await import("../src/api-settings.ts")
  expect((await readUiState(store)).panes?.["agent-one"]?.pages).toBeUndefined()
  expect((await get("agent-one", id)).status).toBe(200)
  // Taken out of the Library too: gone.
  expect(await removeLibraryPage(store, "agent-one", id)).toBe(true)
  expect((await get("agent-one", id)).status).toBe(404)
})

test("the Library keeps every opened page, newest first, past its tab, until it is removed", async () => {
  const { store, dir, open } = await setup()
  const [list, reopen, remove] = libraryActions(store) as ReadonlyArray<
    ThroneAction & { run: (args: unknown) => Promise<unknown> }
  >
  // A page a pane held before the Library kept pages is kept the first time it is read.
  await store.run(
    "INSERT INTO kv (key, value) VALUES (?, ?)",
    "ui_state",
    JSON.stringify({
      folded: {},
      panes: {
        "bot:jess": {
          tabs: ["p:0123456789ab"],
          pages: { "0123456789ab": { url: "https://dev.example.ts.net/", title: "Dev" } },
        },
      },
    }),
  )
  const a = join(dir, "a.html")
  const b = join(dir, "b.html")
  writeFileSync(a, "<p>a</p>")
  writeFileSync(b, "<p>b</p>")
  await open.run({ path: a, terminal: "t1", title: "First" })
  await Bun.sleep(5)
  await open.run({ path: b, terminal: "t1", title: "Second" })
  const listed = async () =>
    ((await list!.run({})) as { pages: Array<{ id: string; title: string; owner?: string }> }).pages
  expect((await listed()).map((one) => one.title)).toEqual(["Second", "First", "Dev"])
  expect((await listed())[0]).toMatchObject({ page: "agent-one", path: b, owner: "Agent one" })

  // Its tab closed: still listed, and reopen_page puts it back in its pane.
  const state = await uiState(store)
  state.panes["agent-one"].tabs = []
  await store.run("UPDATE kv SET value = ? WHERE key = ?", JSON.stringify(state), "ui_state")
  expect((await listed()).length).toBe(3)
  const idA = pageIdOf(null, a)
  const firstOpened = state.panes["agent-one"].pages[idA].openedAt
  await reopen!.run({ page: "agent-one", id: idA })
  const pane = (await uiState(store)).panes["agent-one"]
  expect(pane.tabs).toEqual([`p:${idA}`])
  // As open_page left it: its events still go to the terminal that opened it.
  expect(pane.pages[idA]).toMatchObject({ path: a, title: "First", address: "t1" })
  // Not a new open: it keeps its time, so another throne does not catch it up as one.
  expect(pane.pages[idA].openedAt).toBe(firstOpened)
  // Reopened, it keeps its place and who opened it.
  expect((await listed())[1]).toMatchObject({ id: idA, owner: "Agent one" })

  await remove!.run({ page: "bot:jess", id: "0123456789ab" })
  expect((await listed()).map((one) => one.title)).toEqual(["Second", "First"])
  // Read again, the seeded pane page stays removed.
  expect((await listed()).length).toBe(2)
  await expect(remove!.run({ page: "bot:jess", id: "0123456789ab" })).rejects.toThrow(/no such/)
  await expect(reopen!.run({ page: "agent-one", id: "000000000000" })).rejects.toThrow(/no such/)
})

test("open_page takes an https address: kept as one tab, told to every page, never served through throne", async () => {
  const { store, heard, open, get } = await setup()
  const url = "https://titan.example.ts.net:5173/"
  const answer = (await open.run({ url, terminal: "t1" })) as { tab: string; url: string }
  const id = answer.tab.slice(2)
  expect(answer.url).toBe(url)
  expect((await uiState(store)).panes["agent-one"].pages[id]).toEqual({
    url,
    title: "titan.example.ts.net:5173",
    address: "t1",
    openedAt: expect.any(Number),
  })
  expect(heard.at(-1)?.page).toEqual({
    id,
    title: "titan.example.ts.net:5173",
    url,
    openedAt: (await uiState(store)).panes["agent-one"].pages[id].openedAt,
  })
  // The same address again is the same tab.
  expect(((await open.run({ url, terminal: "t1", title: "App" })) as { tab: string }).tab).toBe(
    answer.tab,
  )
  expect((await uiState(store)).panes["agent-one"].pages[id].title).toBe("App")
  expect((await get("agent-one", id)).status).toBe(404)
})

test("open_page refuses an address that is not https, and wants a path or a url, not both", async () => {
  const { open } = await setup()
  await expect(open.run({ url: "http://titan:5173/", terminal: "t1" })).rejects.toThrow(/https/)
  await expect(open.run({ url: "javascript:alert(1)", terminal: "t1" })).rejects.toThrow(/https/)
  await expect(open.run({ terminal: "t1" })).rejects.toThrow(/one of the two/)
  await expect(
    open.run({ path: "/a.html", url: "https://x.example/", terminal: "t1" }),
  ).rejects.toThrow(/one of the two/)
})

test("a folder's index and sibling assets share a scoped, expiring capability", async () => {
  const { store, dir, open, get, messages } = await setup()
  await expect(open.run({ path: dir, terminal: "t1" })).rejects.toThrow(/index.html/)
  const html = '<script type="module" src="app.js"></script>'
  writeFileSync(join(dir, "index.html"), html)
  writeFileSync(join(dir, "app.js"), "export default 1")
  symlinkSync("app.js", join(dir, "link.js"))
  symlinkSync(dir, join(dir, "link"))
  await open.run({ path: ".", terminal: "t1" })
  const id = pageIdOf(null, dir)
  const head = await get("agent-one", id, {}, "HEAD")
  const token = head.headers.get("throne-page-token")!
  expect(token).toMatch(/^[0-9a-f]{64}$/)
  expect(await (await get("agent-one", id)).text()).toContain(html)
  // Opened in a tab of its own, the folder goes on to its token.
  const opened = await get("agent-one", id, { "sec-fetch-dest": "document" })
  expect(opened.status).toBe(302)
  expect(opened.headers.get("location")).toBe(`/api/pages/agent-one/${id}/~${token}/index.html`)
  const site = `http://localhost/api/pages/agent-one/${id}`
  const cross = (suffix: string, method = "GET") =>
    new Request(`${site}${suffix}`, {
      method,
      headers: { host: "localhost", origin: "null", "sec-fetch-site": "cross-site" },
    })
  const tokens = await pageTokens(store)
  const guard = (req: Request) => refuse(req, true, tokens)
  const request = (file: string) => cross(`/~${token}/${file}`)
  const serve = (file: string) => pageRoute(request(file), { store, call, messages }, "owner")
  expect(guard(cross(""))?.status).toBe(403)
  expect(guard(cross("/events", "POST"))?.status).toBe(403)
  expect(guard(cross("/state", "POST"))?.status).toBe(403)
  expect(guard(cross(`/~${token}/app.js`, "POST"))?.status).toBe(403)
  expect(guard(cross(`/~${"0".repeat(64)}/app.js`))?.status).toBe(403)
  for (const path of ["../app.js", "..%2fapp.js", "%2fapp.js", "a%5capp.js"])
    expect(guard(request(path))?.status).toBe(403)
  for (const path of ["link.js", "link/app.js"])
    expect(await (await serve(path)).text()).toBe("export default 1")
  expect(guard(request("app.js"))).toBeUndefined()
  const index = await serve("index.html")
  expect(index.headers.get("content-security-policy")).toContain("sandbox allow-scripts")
  expect(await index.text()).toContain(html)
  const asset = await serve("app.js")
  expect(asset.headers.get("content-type")).toContain("javascript")
  expect(asset.headers.get("access-control-allow-origin")).toBe("*")
  expect(asset.headers.get("cross-origin-resource-policy")).toBe("cross-origin")
  expect(asset.headers.get("x-content-type-options")).toBe("nosniff")
  expect(await asset.text()).toBe("export default 1")
  const version = async () =>
    (await get("agent-one", id, {}, "HEAD")).headers.get("throne-page-version")
  mkdirSync(join(dir, "node_modules"))
  writeFileSync(join(dir, "node_modules", "ignored.js"), "ignored")
  expect(await version()).toBe(head.headers.get("throne-page-version"))
  writeFileSync(join(dir, "app.js"), "export default 123")
  expect(await version()).not.toBe(head.headers.get("throne-page-version"))
  expect((await pageTokens(store)).asset(request("app.js"), Date.now() + 3600000)).toBeUndefined()
  expect(guard(request("app.js"))?.status).toBe(403)
  expect((await serve("app.js")).status).toBe(404)
})

for (const host of [null, "remote"]) {
  test(`${host ?? "local"}: a single file's page loads the web files beside it, and no others`, async () => {
    const { store, dir, messages } = await setup()
    const remote = async <T>(_: string, params: Record<string, unknown>): Promise<T> => {
      const ran = Bun.spawnSync(params.argv as string[], { stdout: "pipe", stderr: "pipe" })
      return { code: ran.exitCode, stdout: Buffer.from(ran.stdout).toString("base64") } as T
    }
    const machine = host ? remote : call
    const root = join(dir, "site")
    mkdirSync(join(root, "img dir"), { recursive: true })
    mkdirSync(join(root, ".git"))
    const path = join(root, "tide pool.html")
    writeFileSync(path, '<img src="rick.png">')
    writeFileSync(join(root, "rick.png"), "rick")
    writeFileSync(join(root, "index.html"), "another page")
    writeFileSync(join(root, "img dir", "a b.png"), "nested")
    for (const name of [
      ".env",
      ".git/config.json",
      "id_rsa",
      "secrets.json",
      "client_secret_1.json",
      "application_default_credentials.json",
      "token.json",
      "notes.bin",
    ])
      writeFileSync(join(root, name), "private")
    writeFileSync(join(dir, "outside.png"), "outside")
    symlinkSync(join(dir, "outside.png"), join(root, "out.png"))
    symlinkSync(".env", join(root, "data.txt"))
    symlinkSync(".git/config.json", join(root, "linked.json"))
    const [open] = pageActions({
      store,
      messages,
      files: new Files(machine),
      ownerAt: () => ({ page: "agent", address: "t1", machine: host, cwd: root }),
      sessionTerminal: async () => undefined,
    })
    await open!.run({ terminal: "t1", path } as never)
    const url = `http://localhost/api/pages/agent/${pageIdOf(host, path)}`
    const serve = (suffix = "", method = "GET", headers: Record<string, string> = {}) =>
      pageRoute(
        new Request(url + suffix, { method, headers }),
        { store, messages, call: machine },
        "owner",
      )
    const head = await serve("", "HEAD")
    expect(head.headers.get("throne-page-token")).toBeNull()
    const site = head.headers.get("throne-page-site")!
    expect(site).toMatch(/^~[0-9a-f]{64}\/tide%20pool\.html$/)
    const tab = await serve("", "GET", { "sec-fetch-dest": "document" })
    expect(tab.headers.get("location")).toBe(`${new URL(url).pathname}/${site}`)
    const beside = (name: string) => serve(`/${site.split("/")[0]}/${name}`)
    expect(await (await beside("tide%20pool.html")).text()).toContain('<img src="rick.png">')
    const image = await beside("rick.png?v=2")
    expect(image.headers.get("content-type")).toBe("image/png")
    expect(await image.text()).toBe("rick")
    expect(await (await beside("img%20dir/a%20b.png")).text()).toBe("nested")
    expect(await (await beside("index.html")).text()).toContain("another page")
    for (const name of [
      ".env",
      ".git/config.json",
      "id_rsa",
      "secrets.json",
      "client_secret_1.json",
      "application_default_credentials.json",
      "token.json",
      "data.txt",
      "linked.json",
      "notes.bin",
      "out.png",
      "..%2foutside.png",
    ])
      expect((await beside(name)).status).toBe(404)
  })
}

test("a file kept in the home folder or the root loads nothing beside it", () => {
  expect(besideFile(null, homedir(), "a.png")).toBe(false)
  for (const root of ["/", "/root", "/Users/x", "/home/x"])
    expect(besideFile("remote", root, "a.png")).toBe(false)
  expect(besideFile(null, join(homedir(), "site"), "a.png")).toBe(true)
  expect(besideFile(null, "/srv/site", "design-tokens.json")).toBe(true)
})

test("all pages get the bridge, with declared rules escaped in the script", async () => {
  const { dir, open, get, store } = await setup()
  const path = join(dir, "index.html")
  const html = "<!doctype html><html><head></head><body>test</body>"
  writeFileSync(path, html)
  const id = pageIdOf(null, path)
  const events = { forward: [{ on: "click", selector: "</script><!--", name: "pick" }] }
  await open.run({ path, terminal: "t1", events })
  expect(await pageEventsConfig(store, "agent-one", id)).toEqual(events)
  const answer = await get("agent-one", id)
  const injected = await answer.text()
  expect(injected).toContain("<head><script>")
  expect(injected).toContain("window.throne.forward(")
  expect(injected).toContain("\\u003c/script>\\u003c!--")
  expect(injected.match(/<\/script>/gi)).toHaveLength(1)
  await open.run(decodeArgs(open, { path, terminal: "t1", events: {} }))
  expect(await pageEventsConfig(store, "agent-one", id)).toEqual({})
  const listening = await get("agent-one", id)
  expect(await listening.text()).toContain("window.throne.forward([])")
  await open.run({ path, terminal: "t1" })
  expect(await pageEventsConfig(store, "agent-one", id)).toBeUndefined()
  const plain = await get("agent-one", id)
  expect(plain.headers.get("throne-page-version")).not.toBe(
    answer.headers.get("throne-page-version"),
  )
  expect(await plain.text()).toContain("window.throne.forward([])")
})

test("open_page validates event names, rules and field lengths", async () => {
  const { open, send } = await setup()
  expect(actionTools([open, send]).length).toBe(2)
  const rule = { on: "submit", selector: "form", name: "save" }
  const decode = (events: unknown) => decodeArgs(open, { path: "a", events })
  expect(() =>
    decode({ forward: [rule], deliver: { "*": "hold" }, fields: { save: { value: 4000 } } }),
  ).not.toThrow()
  for (const events of [
    { forward: Array(33).fill(rule) },
    { forward: [{ ...rule, on: "focus" }] },
    { forward: [{ ...rule, selector: "x".repeat(257) }] },
    { forward: [{ ...rule, name: "1" }] },
    { deliver: { Bad: "idle" } },
    { fields: { "*": { x: 1 } } },
    { fields: { save: { x: 0 } } },
    { fields: { save: { x: 4001 } } },
  ])
    expect(() => decode(events)).toThrow()
})

test("the shell supplies the event identity and acknowledges only frames it reached", async () => {
  const { open, send, messages, store } = await setup()
  const url = "https://example.org/"
  const { tab } = (await open.run({ url, terminal: "t1" })) as { tab: string }
  const id = tab.slice(2)
  const post = (op: string, body: unknown) =>
    new Request(`http://localhost/api/pages/agent-one/${id}/${op}`, {
      method: "POST",
      body: JSON.stringify(body),
    })
  const viewer = await pageRoute(
    new Request("http://localhost/api/pages/viewer"),
    { store, messages, call },
    "  " + "a".repeat(130) + "  ",
  )
  expect(await viewer.json()).toEqual({ name: "a".repeat(120) })
  expect(viewer.headers.get("cache-control")).toContain("no-store")
  const event = () => post("events", { name: "pick", who: "fake", data: 2 })
  expect((await pageRoute(event(), { store, messages, call }, "owner")).status).toBe(202)
  const accepted: unknown[] = []
  const response = await pageRoute(
    event(),
    {
      store,
      messages,
      call,
      sink: {
        accept: async (one) => {
          accepted.push(one)
          return { accepted: true }
        },
      },
    },
    "person@example.org",
  )
  expect(response.status).toBe(200)
  expect(accepted).toEqual([
    { page: "agent-one", id, name: "pick", who: "person@example.org", data: 2 },
  ])
  expect(await send.run({ url, terminal: "t1", data: null })).toEqual({ frames: 0 })
  const seen: unknown[] = []
  for (const frames of [1, 0, 1])
    messages.watch((payload) => {
      const { receipt, data } = JSON.parse(payload)
      seen.push(data)
      void pageRoute(post("receipt", { receipt, frames }), { store, messages, call }, "owner")
    })
  expect(await send.run({ id: tab, session: "s1", data: 42 })).toEqual({ frames: 2 })
  expect(seen).toEqual([42, 42, 42])
  await expect(send.run({ url, terminal: "t1", data: "é".repeat(4096) })).rejects.toThrow(/8 KB/)
})

for (const host of [null, "remote"]) {
  test(`${host ?? "local"} pages follow a linked parent and keep folder assets inside the physical site`, async () => {
    const { store, dir, messages } = await setup()
    let offline = false
    const remote = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
      if (offline) throw new Error("offline")
      expect(method).toBe("machine.exec")
      expect(params.on).toBe("remote")
      const ran = Bun.spawnSync(params.argv as string[], { stdout: "pipe", stderr: "pipe" })
      return { code: ran.exitCode, stdout: Buffer.from(ran.stdout).toString("base64") } as T
    }
    const machine = host ? remote : call
    const src = join(dir, "source")
    const alias = join(dir, "src")
    mkdirSync(src)
    symlinkSync(src, alias)
    const site = join(alias, "site")
    const other = join(alias, "site-other")
    mkdirSync(site)
    mkdirSync(other)
    const outside = join(other, "outside.html")
    writeFileSync(outside, "outside")
    const index = join(site, "index.html")
    symlinkSync(outside, index)
    const files = new Files(machine)
    expect(await files.hasEntry(host, site)).toBe(false)
    unlinkSync(index)
    const html = join(site, "home.html")
    writeFileSync(html, "inside")
    symlinkSync("home.html", index)
    symlinkSync(other, join(site, "other"))
    symlinkSync(outside, join(site, "out.html"))
    symlinkSync("home.html", join(site, "in.html"))
    const [open] = pageActions({
      store,
      messages,
      files,
      ownerAt: () => ({ page: "agent", address: "t1", machine: host, cwd: alias }),
      sessionTerminal: async () => undefined,
    })
    const show = async (path: string) => {
      await open!.run({ terminal: "t1", path } as never)
      const url = `http://localhost/api/pages/agent/${pageIdOf(host, path)}`
      return (suffix = "", method = "GET") =>
        pageRoute(
          new Request(url + suffix, { method }),
          { store, messages, call: machine },
          "owner",
        )
    }
    const single = await show(join(site, "out.html"))
    expect(await (await single()).text()).toEndWith("outside")
    const serve = await show(site)
    const head = await serve("", "HEAD")
    const version = head.headers.get("throne-page-version")
    expect(version).toMatch(/^6-/)
    const token = head.headers.get("throne-page-token")
    if (host) {
      offline = true
      await show(site)
      offline = false
      const recovered = await serve("", "HEAD")
      expect(recovered.headers.get("throne-page-token")).toBe(token)
    }
    const asset = (path: string) => serve(`/~${token}/${path}`)
    for (const path of ["index.html", "in.html"])
      expect(await (await asset(path)).text()).toEndWith("inside")
    for (const path of [
      "out.html",
      "other/outside.html",
      "..%2fsite-other%2foutside.html",
      "../home.html",
    ])
      expect((await asset(path)).status).toBe(404)
    writeFileSync(outside, "outside changed")
    expect((await serve("", "HEAD")).headers.get("throne-page-version")).toBe(version)
    writeFileSync(html, "changed")
    expect((await serve("", "HEAD")).headers.get("throne-page-version")).not.toBe(version)
    const pending = await openBytes(machine, host, index, site)
    expect(pending).toBeDefined()
    unlinkSync(html)
    symlinkSync(outside, html)
    await expect(pending!.read(0, 6)).rejects.toThrow()
  })
}

test("the event envelope leaves room for 8 KiB of serialized data", async () => {
  const { open, store, events, messages, dir } = await setup()
  writeFileSync(join(dir, "events.html"), "<h1>events</h1>")
  const { tab } = (await open.run({
    terminal: "t1",
    path: "events.html",
    events: { deliver: { pick: "hold" } },
  })) as { tab: string }
  const post = (data: string, extra = "") =>
    pageRoute(
      new Request(`http://localhost/api/pages/agent-one/${tab.slice(2)}/events`, {
        method: "POST",
        body: JSON.stringify({ name: "pick", data, extra }),
      }),
      { store, call, messages, sink: events },
      "owner",
    )
  expect((await post("é".repeat(4095))).status).toBe(200)
  expect((await post("é".repeat(4096))).status).toBe(413)
  expect((await post("ok", "x".repeat(9 * 1024))).status).toBe(413)
})

test("page_events scopes reads to the caller, updates future delivery, and closing the tab forgets events", async () => {
  const { store, open, read, events, messages, dir } = await setup()
  writeFileSync(join(dir, "board.html"), "<h1>board</h1>")
  const { tab } = (await open.run({
    session: "s1",
    path: "board.html",
    events: { deliver: { pick: "hold" }, fields: { pick: { label: 2 } } },
  })) as { tab: string }
  const id = tab.slice(2)
  const post = () =>
    pageRoute(
      new Request(`http://throne/api/pages/agent-one/${id}/events`, {
        method: "POST",
        body: JSON.stringify({ name: "pick", data: { label: "hello" } }),
      }),
      { store, call, messages, sink: events },
      "owner",
    )
  expect((await post()).status).toBe(200)
  await expect(read.run({ terminal: "unknown" })).rejects.toThrow(/beside an agent/)
  await expect(read.run({ terminal: "t1", deliver: { pick: "now" } })).rejects.toThrow(/page id/)
  expect(
    await read.run({ id: tab, session: "s1", deliver: { pick: "now" }, since: 0, limit: 1 }),
  ).toMatchObject({ events: [{ id, state: "held", data: { label: "he" } }] })
  expect(await read.run({ terminal: "t2", id })).toMatchObject({ events: [{ via: "pull" }] })
  expect((await post()).status).toBe(200)
  expect(await events.owed()).toMatchObject([{ delivery: "now", data: { label: "he" } }])
  const patch = settingsActions({
    store,
    forgetPage: events.forget.bind(events),
  } as SettingsDeps).find((a) => a.name === "update_ui_state")!
  await patch.run({ panes: { "agent-one": { tabs: ["files"] } } } as never)
  expect(await events.read({ page: "agent-one" })).toEqual([])
})

const agent = (address: string, name: string, labels: Record<string, string> = {}) =>
  ({ address, name, labels, live: true, program: "claude" }) as Terminal

test("only a live agent or bot owning the pane receives its page events", () => {
  const first = agent("t1", "one"),
    second = agent("t2", "one"),
    other = agent("t3", "other")
  expect(pageAddress([first, second], "one", "t2")).toBe("t2")
  expect(pageAddress([first, second], "one")).toBeUndefined()
  expect(pageAddress([first, other], "one", "t3")).toBe("t1")
  expect(pageAddress([{ ...first, live: false }, second], "one", "t1")).toBe("t2")
  expect(pageAddress([{ ...first, program: "bash" }], "one", "t1")).toBeUndefined()
  const bot = agent("t4", "session", { "throne.kind": "bot", "throne.bot": "botty" })
  expect(pageAddress([bot], "bot:botty")).toBe("t4")
  const split = agent("t5", "split", { "throne.parent": "t1" })
  expect(pageOwnerAt([first, split], "t5")?.page).toBe("one")
  expect(pageAddress([first, split], "one", "t5")).toBe("t1")
})

test("a restart preserves each folder URL but requires a fresh shell poll", async () => {
  const { store } = await setup()
  const [first, concurrent] = await Promise.all([PageTokens.open(store), PageTokens.open(store)])
  const token = first.mint("bot:foo", "aa")
  const request = new Request(`http://localhost/api/pages/bot%3Afoo/aa/~${token}/app.js`)
  expect(first.asset(request)?.relative).toBe("app.js")
  expect(concurrent.mint("bot:foo", "aa")).toBe(token)
  const next = await PageTokens.open(store)
  expect(next.asset(request)).toBeUndefined()
  expect(next.mint("bot:foo", "aa")).toBe(token)
  expect(next.asset(request)?.relative).toBe("app.js")
  expect(next.mint("bot:bar", "aa")).not.toBe(token)
  expect(next.mint("bot:foo", "bb")).not.toBe(token)
  expect((await PageTokens.open((await setup()).store)).mint("bot:foo", "aa")).not.toBe(token)
  next.revoke("bot:foo", "aa")
  expect(next.asset(request)).toBeUndefined()
  expect(first.asset(request)?.relative).toBe("app.js")
})

test("delivery changes preserve folder frame URLs while injected rules and the bridge change them", async () => {
  const { store, dir, open, get, read } = await setup()
  writeFileSync(join(dir, "index.html"), "<main>page</main>")
  const id = pageIdOf(null, dir)
  const show = (events?: unknown) => open.run({ path: ".", terminal: "t1", events })
  const version = async () => {
    const answer = await get("agent-one", id, {}, "HEAD")
    return {
      token: answer.headers.get("throne-page-token"),
      version: answer.headers.get("throne-page-version"),
    }
  }
  await show({ deliver: { pick: "idle" } })
  const initial = await version()
  await read.run({ terminal: "t1", id, deliver: { pick: "hold" } })
  expect(await version()).toEqual(initial)
  const req = new Request(
    `http://localhost/api/pages/agent-one/${id}/~${initial.token}/index.html`,
    { headers: { host: "localhost", origin: "null" } },
  )
  const restarted = await PageTokens.open(store)
  expect(
    restarted.mint("agent-one", id, (await uiState(store)).panes["agent-one"].pages[id].nonce),
  ).toBe(initial.token)
  await show({ fields: { pick: { value: 9 } } })
  expect(await version()).toEqual(initial)
  expect((await pageTokens(store)).asset(req)).toBeDefined()
  const patch = settingsActions({ store } as SettingsDeps).find(
    (one) => one.name === "update_ui_state",
  )!
  await patch.run({ panes: { "agent-one": null } } as never)
  expect(refuse(req, true, await pageTokens(store))?.status).toBe(403)
  await show({ fields: { pick: { value: 9 } } })
  expect((await pageTokens(store)).asset(req)).toBeUndefined()
  const reopened = await version()
  expect(reopened.version).toBe(initial.version)
  expect(reopened.token).not.toBe(initial.token)
  expect((await pageTokens(store)).asset(req)).toBeUndefined()
  const afterRestart = await PageTokens.open(store)
  expect(
    afterRestart.mint("agent-one", id, (await uiState(store)).panes["agent-one"].pages[id].nonce),
  ).toBe(reopened.token)
  expect(afterRestart.asset(req)).toBeUndefined()
  await show({ forward: [{ on: "click", selector: "button", name: "pick" }] })
  expect((await version()).version).not.toBe(initial.version)
  await show()
  expect((await version()).version).toBe(initial.version)
})

test("a folder remains available with an unreadable subfolder", async () => {
  const { dir, open, get } = await setup()
  writeFileSync(join(dir, "index.html"), "site")
  const folder = join(dir, "restricted")
  mkdirSync(folder, { mode: 0 })
  try {
    await open.run({ terminal: "t1", path: dir })
    expect((await get("agent-one", pageIdOf(null, dir), {}, "HEAD")).status).toBe(200)
  } finally {
    chmodSync(folder, 0o700)
  }
})

test("an offline machine can keep a file tab, and the Files viewer tolerates a short read", async () => {
  const { store } = await setup()
  const [open] = pageActions({
    store,
    files: new Files(call),
    ownerAt: () => ({ page: "offline", address: "remote/t1", machine: "remote", cwd: "/src" }),
    sessionTerminal: async () => undefined,
  })
  await open!.run({ terminal: "remote/t1", path: "file.html" } as never)
  expect(
    (await uiState(store)).panes.offline.pages[pageIdOf("remote", "/src/file.html")].path,
  ).toBe("/src/file.html")
  const remote = async <T>(_method: string, args: Record<string, unknown>): Promise<T> => {
    const stat = (args.argv as string[])[0] === "stat"
    return {
      code: stat ? 0 : 1,
      stdout: Buffer.from(stat ? "10 0 regular file" : "abc").toString("base64"),
    } as T
  }
  const file = await openBytes(remote, "remote", "/src/file.html")
  expect(new TextDecoder().decode(await file!.read(0, 9))).toBe("abc")
})

test("Access and local callers share owner state without disclosing an email to frames", async () => {
  const { state, store, messages, open, stateTool, dir, events } = await setup()
  const path = join(dir, "app.html")
  writeFileSync(path, "<head><script>start()</script>")
  const { tab } = (await open.run({ terminal: "t1", path })) as { tab: string }
  const id = tab.slice(2)
  const base = `http://localhost/api/pages/agent-one/${id}`
  const deps = { store, state, messages, call }
  const post = (viewer: string, body: unknown) =>
    pageRoute(
      new Request(`${base}/state`, { method: "POST", body: JSON.stringify(body) }),
      deps,
      viewer,
    )
  const load = (viewer: string) => pageRoute(new Request(base), deps, viewer)
  const first = await load("alice")
  const changes: string[] = []
  const others: string[] = []
  messages.watch((payload) => changes.push(payload))
  messages.watch((payload) => others.push(payload))
  const mine = { scope: "mine", key: "ls:choice", viewer: "bob", origin: "abc" }
  const value = "</script><!--"
  expect(await (await post("alice", { ...mine, op: "set", value })).json()).toEqual({ rev: 1 })
  expect(JSON.parse(changes[0]!)).toMatchObject({
    type: "state.change",
    origin: "abc",
    scope: "mine",
    by: "owner",
    value,
  })
  expect(others).toEqual(changes)
  expect(await (await post("owner", { ...mine, op: "get", viewer: "alice" })).json()).toEqual({
    rev: 1,
    value,
  })
  expect(await (await post("alice", { scope: "mine", op: "keys", prefix: "ls:" })).json()).toEqual({
    keys: ["ls:choice"],
  })
  const next = await load("alice")
  expect(next.headers.get("throne-page-version")).toBe(first.headers.get("throne-page-version"))
  expect(next.headers.get("cache-control")).toContain("no-store")
  const html = await next.text()
  expect(html).toContain(
    'window.__throneStorage={"entries":[["ls:choice","\\u003c/script>\\u003c!--",1]]',
  )
  expect(html.indexOf("window.__throneStorage")).toBeLessThan(html.indexOf("start()"))
  expect(await (await load("owner")).text()).toContain("ls:choice")
  expect(
    (await post("alice", { ...mine, op: "set", value: "x".repeat(256 * 1024 - 2) })).status,
  ).toBe(200)
  expect(await (await load("alice")).text()).toContain("x".repeat(256 * 1024 - 2))
  expect((await post("alice", { scope: "invalid", op: "get", key: "a" })).status).toBe(400)
  expect((await post("alice", { ...mine, op: "set", value: "x".repeat(301 * 1024) })).status).toBe(
    413,
  )
  const agent = (args: object) => stateTool.run({ terminal: "t1", id: tab, ...args })
  expect(await agent({ op: "get", key: "ls:choice" })).toEqual({ rev: 0 })
  expect(await agent({ op: "set", key: "score", value: 5 })).toEqual({ rev: 3 })
  expect(JSON.parse(others.at(-1)!)).toMatchObject({
    scope: "shared",
    key: "score",
    value: 5,
    by: "agent",
  })
  expect(await (await post("bob", { op: "get", scope: "shared", key: "score" })).json()).toEqual({
    value: 5,
    rev: 3,
  })
  expect(
    await (await post("bob", { op: "set", scope: "shared", key: "score", value: 8 })).json(),
  ).toEqual({ rev: 4 })
  expect(await agent({ op: "get", key: "score" })).toEqual({ value: 8, rev: 4 })
  expect(await agent({ op: "keys", prefix: "s" })).toEqual({ keys: ["score"] })
  await expect(agent({ op: "get", id: "missing", key: "score" })).rejects.toThrow(/no such page/)
  const patch = settingsActions({
    store,
    forgetPage: events.forget.bind(events),
  } as SettingsDeps).find((one) => one.name === "update_ui_state")!
  await patch.run({ panes: { "agent-one": null } } as never)
  expect((await post("alice", { op: "keys", scope: "shared" })).status).toBe(404)
  await open.run({ terminal: "t1", path })
  expect(await stateTool.run({ session: "s1", path, op: "get", key: "score" })).toEqual({
    value: 8,
    rev: 4,
  })
  expect(await agent({ op: "delete", key: "score" })).toEqual({ rev: 5 })
  expect(JSON.parse(others.at(-1)!)).toMatchObject({ type: "state.change", key: "score", rev: 5 })
  expect(await agent({ op: "keys" })).toEqual({ keys: [] })
})

test("only documents get the bridge and the doctype remains ahead of it", async () => {
  const { dir, open, store, get, state, messages } = await setup()
  const html =
    '﻿ \n<!--hello--><?xml version="1.0"?><!DOCTYPE html><html><head></head><body>hi</body>'
  writeFileSync(join(dir, "index.html"), html)
  writeFileSync(join(dir, "partial.htm"), html)
  await open.run({ terminal: "t1", path: dir })
  const id = pageIdOf(null, dir)
  const token = (await get("agent-one", id, {}, "HEAD")).headers.get("throne-page-token")
  const fetchPart = (dest: string) =>
    pageRoute(
      new Request(`http://localhost/api/pages/agent-one/${id}/~${token}/partial.htm`, {
        headers: { "sec-fetch-dest": dest },
      }),
      { store, call, state, messages },
      "owner",
    )
  expect(await (await fetchPart("empty")).bytes()).toEqual(new TextEncoder().encode(html))
  for (const dest of ["iframe", "document", "object", "frame", "embed"])
    expect(await (await fetchPart(dest)).text()).toContain(
      "<!DOCTYPE html><html><head><script>window.__throneStorage",
    )
})

test("large state changes send a hint and agent reads need full for a large value", async () => {
  const { open, stateTool, messages } = await setup()
  const url = "https://example.org"
  await open.run({ terminal: "t1", url })
  const changes: string[] = []
  messages.watch((payload) => changes.push(payload))
  const args = { session: "s1", url, key: "large" }
  const value = "é".repeat(16384)
  await stateTool.run({ ...args, op: "set", value })
  const hint = JSON.parse(changes[0]!)
  expect(hint).toMatchObject({ load: true, key: "large", rev: 1 })
  expect(hint).not.toHaveProperty("value")
  expect(await stateTool.run({ ...args, op: "get" })).toEqual({
    size: 32770,
    truncated: true,
    rev: 1,
  })
  expect(await stateTool.run({ ...args, op: "get", full: true })).toEqual({ value, rev: 1 })
})

test("a stalled Files stream closes and drops both subscriptions at its byte bound", async () => {
  for (const kind of ["file", "change"]) {
    const files = new Files(call)
    const messages = new PageMessages()
    const response = openFileStream(
      new Request("http://localhost/api/files/opened"),
      files,
      messages,
    )
    const file = { host: null, path: "x".repeat(4096), line: null, terminal: null }
    for (let i = 0; i < 100; i++) {
      if (kind === "file") files.open(file)
      else
        messages.change(
          { page: "agent", id: "one", scope: "shared", viewer: "" },
          "key",
          file.path,
          i,
          "owner",
        )
    }
    expect(files.open(file)).toBe(0)
    expect(await messages.send("agent", "one", 1)).toBe(0)
    const body = await response.text()
    expect(body.length).toBeGreaterThan(0)
    expect(body.length).toBeLessThanOrEqual(256 * 1024)
  }
})

test("an address and name reused by another terminal do not identify the same Page owner", () => {
  const first = { ...agent("t1", "one"), createdMs: 1 },
    later = { ...first, createdMs: 2 }
  const identity = pageOwnerAt([first], "t1")!.identity
  expect(pageOwnerAt([later], "t1")!.identity).not.toBe(identity)
  expect(
    pageOwnerAt([first, agent("t2", "split", { "throne.parent": "t1" })], "t2")!.identity,
  ).toBe(identity)
})

test("file bridge survives restart and repeated opens but rotates after closing", async () => {
  const { db, address } = await scratchDb(migrateAll)
  const { open, dir } = await setup(db)
  const path = join(dir, "stable.html"),
    id = pageIdOf(null, path)
  writeFileSync(path, "<p>page</p>")
  const show = () => open.run({ path, terminal: "t1" })
  const secret = async (store: Db) =>
    (
      await servePage(
        new Request(`http://localhost/api/pages/agent-one/${id}`, { method: "HEAD" }),
        store,
        call,
        "agent-one",
        id,
      )
    ).headers.get("throne-page-bridge")
  await show()
  const initial = await secret(db)
  expect(initial).toBeTruthy()
  const second = await connectDb(address)
  try {
    expect(await secret(second)).toBe(initial)
  } finally {
    await second.close()
  }
  await show()
  expect(await secret(db)).toBe(initial)
  await settingsActions({ store: db } as SettingsDeps)
    .find((a) => a.name === "update_ui_state")!
    .run({ panes: { "agent-one": null } } as never)
  await show()
  expect(await secret(db)).not.toBe(initial)
})
