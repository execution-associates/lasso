import { expect, test } from "bun:test"
import { FORMER_NAME } from "@throne/protocol"
import { mkdtempSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readAvatar, serveAvatar, sniffImage, writeAvatar } from "../src/avatar.ts"
import { localFolder } from "../src/folder.ts"

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const gif = new TextEncoder().encode("GIF89a....")
const svg = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>',
)

test("a picture is told by its bytes: PNG, JPEG, WebP and GIF, never an SVG", () => {
  expect(sniffImage(png)?.mime).toBe("image/png")
  expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))?.mime).toBe("image/jpeg")
  expect(sniffImage(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))?.mime).toBe("image/webp")
  expect(sniffImage(gif)?.mime).toBe("image/gif")
  expect(sniffImage(svg)).toBeUndefined()
})

test("it lives in the folder as .throne/avatar.<ext>, one at a time, and is served revalidated", async () => {
  const dir = mkdtempSync(join(tmpdir(), "throne-avatar-"))
  const folder = localFolder(dir)
  expect(await readAvatar(folder)).toBeUndefined()
  await writeAvatar(folder, png)
  await writeAvatar(folder, gif)
  expect(await readdir(join(dir, ".throne"))).toEqual(["avatar.gif"])
  const got = await serveAvatar(new Request("http://x/api/bots/b/avatar"), folder)
  expect(got.status).toBe(200)
  expect(got.headers.get("content-type")).toBe("image/gif")
  expect(got.headers.get("cache-control")).toBe("no-cache")
  const again = await serveAvatar(
    new Request("http://x/api/bots/b/avatar", {
      headers: { "if-none-match": got.headers.get("etag")! },
    }),
    folder,
  )
  expect(again.status).toBe(304)
  const refused = await serveAvatar(
    new Request("http://x/api/bots/b/avatar", { method: "PUT", body: svg }),
    folder,
  )
  expect(refused.status).toBe(400)
  const removed = await serveAvatar(
    new Request("http://x/api/bots/b/avatar", { method: "DELETE" }),
    folder,
  )
  expect(removed.status).toBe(200)
  expect((await serveAvatar(new Request("http://x/api/bots/b/avatar"), folder)).status).toBe(404)
})

test("a picture set before throne had its name is still the bot's, and goes when it is replaced", async () => {
  const dir = mkdtempSync(join(tmpdir(), "former-name-avatar-"))
  const folder = localFolder(dir)
  const before = `.${FORMER_NAME}/avatar.png`
  await folder.write(before, png, 0o644)
  expect((await readAvatar(folder))?.mime).toBe("image/png")
  await writeAvatar(folder, gif)
  expect((await readAvatar(folder))?.mime).toBe("image/gif")
  expect(await folder.read(before)).toBeUndefined()
})
