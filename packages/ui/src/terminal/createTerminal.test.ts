import { expect, test, vi } from "vitest"
import { createTerminal } from "./createTerminal.ts"

test("a plain URL a program prints is a clickable link", async () => {
  const term = createTerminal({ cols: 80, rows: 4 })
  try {
    const { promise, resolve } = Promise.withResolvers<void>()
    term.write("Dev URL: https://titan.tail9dd8e.ts.net:5173/", resolve)
    await promise
    type Link = { text: string; activate: (event: MouseEvent, uri: string) => void }
    type Provider = {
      provideLinks: (y: number, callback: (links: ReadonlyArray<Link> | undefined) => void) => void
    }
    // xterm keeps its link providers on its core; the pinned xterm's private
    // shape is part of what this test holds.
    const core: unknown = Reflect.get(term, "_core")
    if (typeof core !== "object" || core === null || !("_linkProviderService" in core))
      throw new Error("xterm has no link provider service")
    const service: unknown = Reflect.get(core, "_linkProviderService")
    if (typeof service !== "object" || service === null || !("linkProviders" in service))
      throw new Error("xterm has no link providers")
    const providers = service.linkProviders as ReadonlyArray<Provider>
    const url = "https://titan.tail9dd8e.ts.net:5173/"
    let link: Link | undefined
    for (const provider of providers) {
      provider.provideLinks(1, (links) => {
        link ??= links?.find((one) => one.text === url)
      })
    }
    expect(link?.text).toBe(url)
    const open = vi.spyOn(window, "open").mockReturnValue(null)
    try {
      link?.activate(new MouseEvent("mouseup"), url)
      expect(open).toHaveBeenCalledWith(url, "_blank", "noopener,noreferrer")
      open.mockClear()
      link?.activate(new MouseEvent("mouseup", { button: 2 }), url)
      expect(open).not.toHaveBeenCalled()
      // A drag selection ending on the URL leaves text selected.
      const selected = vi.spyOn(term, "getSelection").mockReturnValue(url)
      try {
        link?.activate(new MouseEvent("mouseup"), url)
        expect(open).not.toHaveBeenCalled()
      } finally {
        selected.mockRestore()
      }
    } finally {
      open.mockRestore()
    }
  } finally {
    term.dispose()
  }
})

test("OMP status icons and plain input padding end in the same column", async () => {
  const term = createTerminal({ cols: 12, rows: 2 })
  try {
    const { promise, resolve } = Promise.withResolvers<void>()
    term.write("╭─🌳 🖥️ ▶──╮\r\n╰─        ─╯", resolve)
    await promise
    const buffer = term.buffer.active
    expect(buffer.getLine(0)?.getCell(11)?.getChars()).toBe("╮")
    expect(buffer.getLine(1)?.getCell(11)?.getChars()).toBe("╯")
  } finally {
    term.dispose()
  }
})
