import { afterEach, expect, test } from "bun:test"
import type { Db } from "@lasso/chat-server/pg"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { LassoAction } from "../src/actions.ts"
import { Files, type OpenRequest } from "../src/files.ts"
import { pageActions, pageIdOf, servePage, type PageOwner } from "../src/pages.ts"
import { memoryStore } from "../src/store.ts"

const call = async <T>(): Promise<T> => {
  throw new Error("this machine's files are read from disk")
}

const opened: Array<Db> = []
afterEach(async () => {
  await Promise.all(opened.splice(0).map((db) => db.close()))
})

const setup = async () => {
  const store = await memoryStore()
  opened.push(store)
  const files = new Files(call)
  const heard: Array<OpenRequest> = []
  files.watch((one) => heard.push(one))
  const dir = mkdtempSync(join(tmpdir(), "lasso-page-"))
  const owners: Record<string, PageOwner> = {
    t1: { page: "agent-one", address: "t1", machine: null, cwd: dir },
    // A tab's terminal belongs to its agent.
    t2: { page: "agent-one", address: "t1", machine: null, cwd: dir },
  }
  const [open] = pageActions({
    store,
    files,
    ownerAt: (address) => owners[address],
    sessionTerminal: async (session) => (session === "s1" ? { address: "t1" } : undefined),
  }) as ReadonlyArray<LassoAction & { run: (args: unknown) => Promise<unknown> }>
  const get = (page: string, id: string, headers: Record<string, string> = {}, method = "GET") =>
    servePage(
      new Request(`http://lasso/api/pages/${page}/${id}`, { method, headers }),
      store,
      call,
      page,
      id,
    )
  return { store, heard, dir, open: open!, get }
}

const uiState = async (store: Db) =>
  JSON.parse(
    (await store.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", "ui_state"))!.value,
  )

test("open_page keeps the page in its agent's pane, shown, and tells every lasso page", async () => {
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
    pages: { [id]: { path: join(dir, "report.html"), title: "report" } },
  })
  expect(heard.at(-1)?.page).toEqual({ id, title: "report" })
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
  await open.run({ path: join(dir, "a.html"), terminal: "t1" })
  const pane = (await uiState(store)).panes["agent-one"]
  expect(pane.hidden).toBeUndefined()
  expect(pane.tabs).toEqual(["files", `p:${pageIdOf(null, join(dir, "a.html"))}`])
})

test("open_page needs an agent lasso runs", async () => {
  const { open } = await setup()
  await expect(open.run({ path: "/x.html" })).rejects.toThrow(/beside an agent/)
  await expect(open.run({ path: "/x.html", session: "unknown" })).rejects.toThrow(/beside an agent/)
})

test("an opened page is served as a sandboxed document with an ETag, and only while its tab is kept", async () => {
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
  // Never the page's own origin, lasso's: it would read lasso's cookies and API.
  expect(policy).not.toContain("allow-same-origin")
  expect(await answer.text()).toContain("<h1>hello</h1>")
  const tag = answer.headers.get("etag") ?? ""
  expect(tag).not.toBe("")
  expect((await get("agent-one", id, { "if-none-match": tag })).status).toBe(304)
  expect((await get("agent-one", id, {}, "HEAD")).headers.get("etag")).toBe(tag)
  // The tab polls lasso's own header: Cloudflare may drop the ETag of HTML.
  const version = answer.headers.get("lasso-page-version") ?? ""
  expect(version).not.toBe("")
  expect(tag).toBe(`"${version}"`)
  expect(answer.headers.get("cache-control")).toContain("no-transform")
  expect((await get("agent-one", id, {}, "POST")).status).toBe(405)
  expect((await get("agent-one", "000000000000")).status).toBe(404)
  expect((await get("someone-else", id)).status).toBe(404)
  // Its tab closed: the page is forgotten with it.
  const state = await uiState(store)
  state.panes["agent-one"].tabs = []
  await store.run("UPDATE kv SET value = ? WHERE key = ?", JSON.stringify(state), "ui_state")
  const { readUiState } = await import("../src/api-settings.ts")
  expect((await readUiState(store)).panes?.["agent-one"]?.pages).toBeUndefined()
  expect((await get("agent-one", id)).status).toBe(404)
})

test("open_page takes an https address: kept as one tab, told to every page, never served through lasso", async () => {
  const { store, heard, open, get } = await setup()
  const url = "https://titan.example.ts.net:5173/"
  const answer = (await open.run({ url, terminal: "t1" })) as { tab: string; url: string }
  const id = answer.tab.slice(2)
  expect(answer.url).toBe(url)
  expect((await uiState(store)).panes["agent-one"].pages[id]).toEqual({
    url,
    title: "titan.example.ts.net:5173",
  })
  expect(heard.at(-1)?.page).toEqual({ id, title: "titan.example.ts.net:5173", url })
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
