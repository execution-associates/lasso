import { describe, expect, it } from "@effect/vitest"
import { drawPanes, drawPrompt, swapPicture } from "./ModPanes.ts"

// The tree a real session's demo mod drew, as the throne mod saw it through `await next(e)`.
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

  it("draws a mod's companion at the prompt: its picture, its words, its bubble afloat", () => {
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
    const image = (source: unknown) => ({
      type: "Image",
      props: { key: "clip", source, columns: 8, rows: 4, alt: "Pebble" },
    })
    const pet = (source: unknown) => ({
      type: "Box",
      props: { alignItems: "center" },
      children: [
        { type: "Text", props: {}, children: ["Pebble"] },
        image(source),
        {
          type: "Box",
          props: { position: "absolute", anchor: "above", borderStyle: "round" },
          children: [{ type: "Text", props: {}, children: ["Tests pass."] }],
        },
      ],
    })
    const node = document.createElement("div")
    const draw = (source: unknown) =>
      drawPrompt(node, [
        {
          plugin: "pet",
          requestId: "prompt:BesidePrompt",
          title: "pet",
          slot: "prompt",
          tree: pet(source),
        },
      ])
    draw({ png })
    const picture = node.querySelector("img")
    expect(picture?.src).toBe(`data:image/png;base64,${png}`)
    expect(picture?.alt).toBe("Pebble")
    expect(picture?.style.width).toBe("64px")
    expect(node.querySelector(".absolute")?.textContent).toBe("Tests pass.")
    // An animation's next picture lands in the same image; another mod's does not.
    const frame = { plugin: "pet", requestId: "prompt:BesidePrompt", key: "clip" }
    const next = "iVBORw0KGgoAAAA="
    swapPicture(node, { ...frame, plugin: "other", png: next })
    swapPicture(node, { ...frame, png: "https://example.com/a.png" })
    expect(picture?.src).toBe(`data:image/png;base64,${png}`)
    swapPicture(node, { ...frame, png: next })
    expect(node.querySelector("img")).toBe(picture)
    expect(picture?.src).toBe(`data:image/png;base64,${next}`)
    // A file's name, or bytes that are no PNG, stay words.
    for (const source of [{ file: "/etc/passwd" }, { png: "https://example.com/a.png" }]) {
      draw(source)
      expect(node.querySelector("img")).toBeNull()
      expect(node.querySelector(".mod-image")?.textContent).toBe("Pebble")
    }
    drawPrompt(node, [])
    expect(node.hidden).toBe(true)
  })
})
