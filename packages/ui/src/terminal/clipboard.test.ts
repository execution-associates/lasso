import { describe, expect, it } from "vitest"
import { type PartAnswer, type UploadWire, uploadPasteWithProgress } from "./clipboard"

const part = 4

/** A server in memory that takes parts as throne's does, failing where it is told to. */
const fakeServer = (faults: { lose?: number[]; refuse?: PartAnswer } = {}) => {
  const got: number[] = []
  const calls: string[] = []
  let received = 0
  let sends = 0
  const wire: UploadWire = {
    request: async (method, url) => {
      calls.push(`${method} ${url}`)
      if (method === "POST" && url.startsWith("/api/paste-file/uploads?")) {
        return { status: 201, body: { id: "u1", part } }
      }
      if (url.endsWith("/finish")) return { status: 200, body: { path: "/home/me/x.mov" } }
      return { status: 200, body: { cancelled: true } }
    },
    send: async (url, blob, progress) => {
      sends += 1
      if (faults.refuse) return faults.refuse
      const offset = Number(new URL(url, "http://x").searchParams.get("offset"))
      if (offset > received) return { status: 409, body: { received } }
      const bytes = new Uint8Array(await blob.arrayBuffer())
      bytes.forEach((b, i) => (got[offset + i] = b))
      received = Math.max(received, offset + bytes.length)
      progress(bytes.length)
      // The bytes landed but the answer never came back.
      if (faults.lose?.includes(sends)) throw new TypeError("Load failed")
      return { status: 200, body: { received } }
    },
    wait: async () => {},
  }
  return { wire, got, calls }
}

const file = (n: number) =>
  new File([Uint8Array.from({ length: n }, (_, i) => i)], "IMG_2559.MOV", {
    type: "video/quicktime",
  })

describe("uploadPasteWithProgress", () => {
  it("sends the file in parts, telling its progress, and answers the path", async () => {
    const { wire, got, calls } = fakeServer()
    const seen: number[] = []
    const path = await uploadPasteWithProgress(file(10), "", (sent) => seen.push(sent), wire)
    expect(path).toBe("/home/me/x.mov")
    expect(got).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(seen.at(-1)).toBe(10)
    expect(calls[0]).toBe(
      "POST /api/paste-file/uploads?size=10&name=IMG_2559.MOV&type=video%2Fquicktime",
    )
    expect(calls.at(-1)).toBe("POST /api/paste-file/uploads/u1/finish")
  })

  it("sends a part again when its answer is lost, and the file still lands whole", async () => {
    const { wire, got } = fakeServer({ lose: [2] })
    await uploadPasteWithProgress(file(10), "box", () => {}, wire)
    expect(got).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  })

  it("says why when a part is refused, and cancels the upload", async () => {
    const { wire, calls } = fakeServer({ refuse: { status: 413, body: {} } })
    await expect(uploadPasteWithProgress(file(10), "", () => {}, wire)).rejects.toThrow(
      "a part was refused as too large on the way to throne (413)",
    )
    expect(calls.at(-1)).toBe("DELETE /api/paste-file/uploads/u1")
  })

  it("gives up after a few tries when the connection stays down", async () => {
    const { wire } = fakeServer()
    const down: UploadWire = {
      ...wire,
      send: async () => {
        throw new TypeError("Failed to fetch")
      },
    }
    await expect(uploadPasteWithProgress(file(10), "", () => {}, down)).rejects.toThrow(
      "Failed to fetch",
    )
  })
})
