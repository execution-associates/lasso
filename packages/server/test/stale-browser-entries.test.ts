import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { readFile, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { localFolder } from "../src/folder.ts"
import { removeStaleBrowserEntries } from "../src/stale-browser-entries.ts"

const devtools = (url: string) => ({
  command: "npx",
  args: ["-y", "chrome-devtools-mcp@1.10.1", "--wsEndpoint", url],
})

test("throne's own browser entries leave a bot's .mcp.json; everything else stays", async () => {
  const folder = mkdtempSync(join(tmpdir(), "throne-stale-browsers-"))
  const theirs = {
    "throne-chat": { command: "relay" },
    // The bot's own: a browser name without throne's address, and throne's address without the name.
    browser: devtools("ws://127.0.0.1:9222/devtools/browser"),
    "browser-mine": { command: "my-browser-tool" },
    devtools: devtools("ws://127.0.0.1:8390/cdp/b/far/bot-eba.x/devtools/browser"),
  }
  await writeFile(
    join(folder, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        ...theirs,
        "browser-far": devtools("ws://127.0.0.1:8390/cdp/b/far/bot-eba.x/devtools/browser"),
      },
    }),
  )
  await removeStaleBrowserEntries(localFolder(folder))
  const read = async () => JSON.parse(await readFile(join(folder, ".mcp.json"), "utf8"))
  expect((await read()).mcpServers).toEqual(theirs)
  // Nothing of throne's left: the file is not written again.
  const before = (await stat(join(folder, ".mcp.json"))).mtimeMs
  await removeStaleBrowserEntries(localFolder(folder))
  expect((await stat(join(folder, ".mcp.json"))).mtimeMs).toBe(before)
})

test("a folder without an .mcp.json, or with one that does not parse, is left alone", async () => {
  const folder = mkdtempSync(join(tmpdir(), "throne-stale-browsers-"))
  await removeStaleBrowserEntries(localFolder(folder))
  expect(await stat(join(folder, ".mcp.json")).catch(() => undefined)).toBeUndefined()
  await writeFile(join(folder, ".mcp.json"), "{ /cdp/b/")
  await removeStaleBrowserEntries(localFolder(folder))
  expect(await readFile(join(folder, ".mcp.json"), "utf8")).toBe("{ /cdp/b/")
})
