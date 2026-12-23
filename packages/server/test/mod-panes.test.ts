import { expect, test } from "bun:test"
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

test("a session's revision moves with every change, and is 0 once nothing is drawn", () => {
  const store = new ModPanes(() => 1000)
  const pane = { session: "s", plugin: "pet", requestId: "prompt:BesidePrompt", title: "pet" }
  expect(store.revision("s")).toBe(0)
  store.put({ ...pane, slot: "prompt", tree })
  const first = store.revision("s")
  expect(store.of("s")[0]?.slot).toBe("prompt")
  store.put({ ...pane, slot: "prompt", tree: { ...tree, props: { gap: 1 } } })
  expect(store.revision("s")).toBeGreaterThan(first)
  store.put({ ...pane, tree: null })
  expect(store.revision("s")).toBe(0)
})
