import { expect, test } from "bun:test"
import { modFeed, type ModFeedData } from "../src/mod-feed.ts"
import { ModPaneError, ModPanes } from "../src/mod-panes.ts"

const tree = { type: "Box", props: {}, children: [{ type: "Text", props: {}, children: ["hi"] }] }

test("a session keeps the latest tree of each pane; a null tree closes it", () => {
  let now = 1000
  const store = new ModPanes(() => now)
  store.put({ session: "s1", plugin: "demo", requestId: "p", title: "Demo", tree })
  now += 10
  store.put({ session: "s1", plugin: "other", requestId: "q", title: "Other", tree })
  expect(store.of("s1").map((one) => one.plugin)).toEqual(["other", "demo"])
  store.put({ session: "s1", plugin: "demo", requestId: "p", title: "Demo", tree: null })
  expect(store.of("s1").map((one) => one.plugin)).toEqual(["other"])
  expect(store.of("s2")).toEqual([])
  // A day without a word and it is gone.
  now += 25 * 60 * 60 * 1000
  expect(store.of("s1")).toEqual([])
})

test("names are checked, trees are capped, and a session holds at most 20 panes", () => {
  const store = new ModPanes()
  expect(() =>
    store.put({ session: "../x y", plugin: "d", requestId: "p", title: "", tree }),
  ).toThrow(ModPaneError)
  expect(() =>
    store.put({ session: "s", plugin: "d", requestId: "p", title: "", tree: "x".repeat(400_000) }),
  ).toThrow(ModPaneError)
  for (let i = 0; i < 25; i += 1)
    store.put({ session: "s", plugin: "d", requestId: `p${i}`, title: "", tree })
  expect(store.of("s")).toHaveLength(20)
})

test("who watches a session is told its drawings, frames and commands, and a change of session", async () => {
  const store = new ModPanes()
  const png = "iVBORw0KGgoAAAA="
  const pane = { session: "s", plugin: "pet", requestId: "prompt:BesidePrompt", title: "pet" }
  const frame = { plugin: "pet", requestId: "prompt:BesidePrompt", key: "clip", png }
  let session = "s"
  let backlog = 0
  const sent: Array<any> = []
  const ws = {
    data: { modsOf: "t1" } as ModFeedData,
    readyState: 1,
    send: (text: string) => sent.push(JSON.parse(text)),
    getBufferedAmount: () => backlog,
  }
  const feed = modFeed(store, async () => ({ id: session }))
  expect(store.watched("s")).toBe(false)
  feed.open(ws)
  await Bun.sleep(5)
  expect(store.watched("s")).toBe(true)
  expect(sent.splice(0).map((news) => news.type)).toEqual(["panes", "commands"])
  const image = { type: "Image", props: { key: "clip", source: { png: "iVBORw0KGgo=" } } }
  store.put({ ...pane, slot: "prompt", tree: { ...tree, children: [image] } })
  store.frame("s", frame)
  // A frame of a picture no longer drawn is late: nobody is told.
  store.frame("s", { ...frame, key: "gone" })
  store.frame("other", frame)
  store.setCommands("s", [{ name: "pet", description: "Pick a pet", source: "plugin" }])
  expect(sent[0].panes[0].slot).toBe("prompt")
  expect(sent[1]).toEqual({ type: "frame", ...frame })
  expect(sent[2].commands[0].name).toBe("pet")
  expect(sent).toHaveLength(3)
  expect(() => store.frame("s", { ...frame, png: "https://example.com/a.png" })).toThrow(
    ModPaneError,
  )
  // Who looks later sees the animation where it is.
  expect(JSON.stringify(store.of("s")[0]?.tree)).toContain(png)
  // A viewer that fell behind is told how things stand once it has caught up.
  sent.splice(0)
  backlog = 1024 * 1024
  store.put({ ...pane, slot: "prompt", tree })
  backlog = 0
  store.setCommands("s", [])
  expect(sent).toEqual([])
  feed.drain(ws)
  expect(sent.map((news) => news.type)).toEqual(["panes", "commands"])
  expect(sent[0].panes[0].tree).toEqual(tree)
  // /clear gives the terminal another session: the one left is watched no more.
  session = "s2"
  await Bun.sleep(2100)
  expect([store.watched("s"), store.watched("s2")]).toEqual([false, true])
  feed.close(ws)
  expect(store.watched("s2")).toBe(false)
})
