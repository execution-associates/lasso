import { expect, test } from "claude-code/testing"
import { MAX_TREE, paneBody, paneKey, paneQueue, queuePane, takePane, treeText } from "./panes.ts"

const tree = {
  type: "Box",
  props: { flexDirection: "column" },
  children: [
    { type: "Text", props: { bold: true }, children: ["Hello"] },
    { type: "Markdown", props: { key: "md", text: "**bold**" } },
    { type: "Button", props: { key: "hit", label: "Run" } },
  ],
}

test("a pane is sent once per change, latest wins, and a close is a removal", () => {
  const queue = paneQueue()
  const pane = { plugin: "demo", requestId: "p", title: "Demo", tree }
  expect(queuePane(queue, pane)).toBe(true)
  // A second draw before the send replaces the first, with no second send scheduled.
  expect(queuePane(queue, { ...pane, title: "Demo 2" })).toBe(false)
  const body = takePane(queue, paneKey(pane), "s1")
  expect(JSON.parse(body ?? "{}")).toMatchObject({ session: "s1", title: "Demo 2", plugin: "demo" })
  // The same tree again is not sent.
  queuePane(queue, { ...pane, title: "Demo 2" })
  expect(takePane(queue, paneKey(pane), "s1")).toBeNull()
  queuePane(queue, { ...pane, tree: null })
  expect(JSON.parse(takePane(queue, paneKey(pane), "s1") ?? "{}").tree).toBeNull()
})

test("a tree past the cap is sent as its text", () => {
  expect(treeText(tree)).toEqual(["Hello", "**bold**", "Run"])
  const huge = {
    ...tree,
    children: [{ type: "Text", props: {}, children: ["x".repeat(MAX_TREE)] }],
  }
  const sent = JSON.parse(paneBody("s", { plugin: "d", requestId: "p", title: "t", tree: huge }))
  expect(sent.tree.type).toBe("Text")
  expect(String(sent.tree.children[0]).length).toBeLessThanOrEqual(MAX_TREE / 2)
})
