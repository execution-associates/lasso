import { expect, test } from "claude-code/testing"
import {
  blitFrame,
  MAX_TREE,
  paneBody,
  paneKey,
  paneQueue,
  promptPane,
  queuePane,
  takePane,
  treeText,
} from "./panes"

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

test("what another mod draws at the prompt is mirrored; throne's row and Claude Code's own are not", () => {
  const drawn = { component: "BesidePrompt", surface: "terminal", plugin: "pet" }
  expect(promptPane(drawn, tree)).toEqual({
    plugin: "pet",
    requestId: "prompt:BesidePrompt",
    title: "pet",
    slot: "prompt",
    tree,
  })
  expect(promptPane({ ...drawn, plugin: "throne" }, tree)).toBeNull()
  expect(promptPane({ ...drawn, plugin: "cc-plugin-buddy" }, tree)).toBeNull()
  expect(promptPane({ ...drawn, surface: "desktop" }, tree)).toBeNull()
  // One that passes leaves the engine's empty answer: a removal, sent only after a drawing.
  const passed = promptPane(drawn, { type: "engine", ref: 0 })!
  expect(passed.tree).toBeNull()
  const queue = paneQueue()
  queuePane(queue, passed)
  expect(takePane(queue, paneKey(passed), "s1")).toBeNull()
  queuePane(queue, promptPane(drawn, tree)!)
  expect(JSON.parse(takePane(queue, paneKey(passed), "s1") ?? "{}").slot).toBe("prompt")
  queuePane(queue, passed)
  expect(JSON.parse(takePane(queue, paneKey(passed), "s1") ?? "{}").tree).toBeNull()
})

test("a picture a mod swaps in goes to where its drawing is mirrored; cells and names do not", () => {
  const drawn = new Map([["pet\u0000site-1", "prompt:BesidePrompt"]])
  const blit = { requestId: "site-1", key: "clip", source: { png: "iVBORw0KGgo=" } }
  expect(blitFrame(drawn, "pet", blit)).toEqual({
    plugin: "pet",
    requestId: "prompt:BesidePrompt",
    key: "clip",
    png: "iVBORw0KGgo=",
  })
  expect(blitFrame(drawn, "other", blit)).toBeNull()
  expect(blitFrame(drawn, "pet", { ...blit, source: { shm: "/a", format: "rgb" } })).toBeNull()
  expect(blitFrame(drawn, "pet", { requestId: "site-1", key: "clip", cells: "AA" })).toBeNull()
})
