import { expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { bytesAre, rangeOf, serveFileRaw } from "../src/file-media.ts"

const call = async <T>(): Promise<T> => {
  throw new Error("this machine's files are read from disk")
}
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), "throne-media-"))
  // An MP4's first box: size, then ftyp.
  const mp4 = Buffer.alloc(4096)
  mp4.write("ftypisom", 4)
  for (let i = 16; i < mp4.length; i++) mp4[i] = i % 251
  writeFileSync(join(dir, "clip.mp4"), mp4)
  writeFileSync(join(dir, "pic.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))
  writeFileSync(join(dir, "fake.png"), "<html><script>alert(1)</script></html>")
  writeFileSync(join(dir, "page.html"), "<html><script>alert(1)</script></html>")
  writeFileSync(
    join(dir, "icon.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  )
  return dir
}
const get = (dir: string, name: string, headers: Record<string, string> = {}, extra = "") => {
  const url = new URL(
    `http://throne/api/file/raw?path=${encodeURIComponent(join(dir, name))}${extra}`,
  )
  return serveFileRaw(new Request(url, { headers }), url, call)
}

test("a video is served whole with its type, and a Range asks for a part: 206 with its bytes", async () => {
  const dir = folder()
  const whole = await get(dir, "clip.mp4")
  expect(whole.status).toBe(200)
  expect(whole.headers.get("content-type")).toBe("video/mp4")
  expect(whole.headers.get("accept-ranges")).toBe("bytes")
  expect((await whole.arrayBuffer()).byteLength).toBe(4096)
  const part = await get(dir, "clip.mp4", { range: "bytes=100-199" })
  expect(part.status).toBe(206)
  expect(part.headers.get("content-range")).toBe("bytes 100-199/4096")
  const bytes = new Uint8Array(await part.arrayBuffer())
  expect(bytes.length).toBe(100)
  expect(bytes[0]).toBe(100 % 251)
  expect((await get(dir, "clip.mp4", { range: "bytes=-10" })).headers.get("content-range")).toBe(
    "bytes 4086-4095/4096",
  )
  expect((await get(dir, "clip.mp4", { range: "bytes=9000-" })).status).toBe(416)
})

test("only bytes that are what their name says are shown; HTML never is, and every answer is sandboxed", async () => {
  const dir = folder()
  const pic = await get(dir, "pic.png")
  expect(pic.headers.get("content-type")).toBe("image/png")
  expect(pic.headers.get("content-disposition")).toStartWith("inline")
  for (const name of ["fake.png", "page.html"]) {
    const refused = await get(dir, name)
    expect(refused.headers.get("content-type")).toBe("application/octet-stream")
    expect(refused.headers.get("content-disposition")).toStartWith("attachment")
  }
  const svg = await get(dir, "icon.svg")
  expect(svg.headers.get("content-type")).toBe("image/svg+xml")
  expect(svg.headers.get("content-security-policy")).toContain("sandbox")
  expect(svg.headers.get("x-content-type-options")).toBe("nosniff")
  // download asks for an attachment whatever it is.
  expect(
    (await get(dir, "pic.png", {}, "&download=1")).headers.get("content-disposition"),
  ).toStartWith("attachment")
  expect((await get(dir, "gone.mp4")).status).toBe(404)
})

test("the type is checked against the bytes, and ranges are read as browsers send them", () => {
  expect(bytesAre("audio/mpeg", new TextEncoder().encode("ID3\u0004"))).toBe(true)
  expect(bytesAre("video/webm", new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]))).toBe(true)
  expect(bytesAre("image/png", new TextEncoder().encode("<html>"))).toBe(false)
  expect(rangeOf("bytes=0-", 10)).toEqual({ start: 0, end: 9 })
  expect(rangeOf("bytes=5-100", 10)).toEqual({ start: 5, end: 9 })
  expect(rangeOf("items=0-1", 10)).toBeUndefined()
  expect(rangeOf(null, 10)).toBeNull()
})
