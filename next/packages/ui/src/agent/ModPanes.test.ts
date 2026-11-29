import { describe, expect, it } from "@effect/vitest"
import { drawPanes } from "./ModPanes.ts"

// The tree a real session's demo mod drew, as the lasso mod saw it through `await next(e)`.
const demo = {
  type: "Box",
  props: { flexDirection: "column" },
  children: [
    { type: "Text", props: { bold: true }, children: ["Hello from demo-pane"] },
    {
      type: "Markdown",
      props: { text: "**bold** and a [link](https://example.com)", key: "md" },
      part: { plugin: "demo-pane" },
    },
    { type: "Progress", props: { label: "build", value: 0.4 } },
    {
      type: "Button",
      props: { key: "hit", label: "pressed 0" },
      press: { plugin: "demo-pane", handle: 1 },
    },
    { type: "Text", props: {}, children: ["<img src=x onerror=alert(1)>"] },
  ],
  part: { plugin: "demo-pane" },
}

describe("mod panes in the Chat", () => {
  it("draws a mod's tree as text and controls, read only, never as markup", () => {
    const node = document.createElement("section")
    drawPanes(node, [{ plugin: "demo-pane", requestId: "demo", title: "Demo pane", tree: demo }])
    expect(node.hidden).toBe(false)
    expect(node.querySelector("summary")?.textContent).toContain("Demo pane")
    expect(node.textContent).toContain("Hello from demo-pane")
    expect(node.querySelector("progress")?.value).toBe(0.4)
    const button = node.querySelector("button")
    expect(button?.disabled).toBe(true)
    expect(button?.textContent).toBe("pressed 0")
    // A string that looks like markup is text.
    expect(node.querySelector("img")).toBeNull()
    expect(node.textContent).toContain("<img src=x onerror=alert(1)>")
  })

  it("hides itself while no pane is open", () => {
    const node = document.createElement("section")
    drawPanes(node, [])
    expect(node.hidden).toBe(true)
  })
})
