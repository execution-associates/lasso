import { expect, test } from "bun:test"
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  PasteUploads,
  chunkedMax,
  partMax,
  pasteFileName,
  remotePasteMax,
  servePasteFile,
} from "../src/paste.ts"

const at = new Date(2026, 10, 28, 22, 19, 50)

test("a pasted file keeps its base name after a stamp; an unnamed image is clipboard-<stamp>", () => {
  expect(pasteFileName("Screen Shot.png", "image/png", at)).toBe(
    "2026-11-28-221950-Screen-Shot.png",
  )
  expect(pasteFileName("../../etc/passwd", "", at)).toBe("2026-11-28-221950-passwd")
  expect(pasteFileName("C:\\Users\\me\\a b.jpg", "", at)).toBe("2026-11-28-221950-a-b.jpg")
  expect(pasteFileName("", "image/png", at)).toBe("clipboard-2026-11-28-221950.png")
  expect(pasteFileName("..", "application/x-what", at)).toBe("clipboard-2026-11-28-221950")
})

const refuse = async <T>(): Promise<T> => {
  throw new Error("no herdr-core here")
}

test("on this machine it lands under ~/.throne/uploads/dropped-files and answers the path", async () => {
  const home = await mkdtemp(join(tmpdir(), "throne-paste-"))
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
  const answer = await servePasteFile(
    new Request("http://x/api/paste-file?name=shot.png", {
      method: "POST",
      body: bytes,
      headers: { "content-type": "image/png" },
    }),
    new URL("http://x/api/paste-file?name=shot.png"),
    { call: refuse, home },
  )
  expect(answer.status).toBe(200)
  const { path } = (await answer.json()) as { path: string }
  const dir = join(home, ".throne", "uploads", "dropped-files")
  expect(path.startsWith(`${dir}/`)).toBe(true)
  expect(path.endsWith("-shot.png")).toBe(true)
  expect(new Uint8Array(await readFile(path))).toEqual(bytes)
  expect(await readdir(dir)).toHaveLength(1)
})

test("an empty body, a GET and a bad machine are refused; nothing is written", async () => {
  const home = await mkdtemp(join(tmpdir(), "throne-paste-"))
  const post = (query: string, body: BodyInit | null) =>
    servePasteFile(
      new Request(`http://x/api/paste-file${query}`, { method: "POST", body }),
      new URL(`http://x/api/paste-file${query}`),
      { call: refuse, home },
    )
  expect((await post("", new Uint8Array())).status).toBe(400)
  expect((await post("?machine=../x", new Uint8Array([1]))).status).toBe(400)
  const get = await servePasteFile(
    new Request("http://x/api/paste-file"),
    new URL("http://x/api/paste-file"),
    { call: refuse, home },
  )
  expect(get.status).toBe(405)
  expect(await readdir(home)).toEqual([])
})

test("on another machine it is written there through herdr-core, its stdin the bytes", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const call = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
    calls.push({ method, params })
    const name = (params.argv as Array<string>)[4]
    return {
      code: 0,
      stdout: Buffer.from(`/home/dev/.throne/uploads/dropped-files/${name}`).toString("base64"),
    } as T
  }
  const answer = await servePasteFile(
    new Request("http://x/api/paste-file?name=a.txt&machine=box", {
      method: "POST",
      body: "hello",
    }),
    new URL("http://x/api/paste-file?name=a.txt&machine=box"),
    { call },
  )
  const { path } = (await answer.json()) as { path: string }
  expect(path).toMatch(
    /^\/home\/dev\/\.throne\/uploads\/dropped-files\/\d{4}-\d\d-\d\d-\d{6}-a\.txt$/,
  )
  expect(calls[0]?.method).toBe("machine.exec")
  expect(calls[0]?.params.on).toBe("box")
  expect(Buffer.from(String(calls[0]?.params.input), "base64").toString()).toBe("hello")
})

test("a name that climbs out lands inside the uploads folder all the same", async () => {
  const home = await mkdtemp(join(tmpdir(), "throne-paste-"))
  const query = `?name=${encodeURIComponent("../../../.ssh/authorized_keys")}`
  const answer = await servePasteFile(
    new Request(`http://x/api/paste-file${query}`, { method: "POST", body: "key" }),
    new URL(`http://x/api/paste-file${query}`),
    { call: refuse, home },
  )
  const { path } = (await answer.json()) as { path: string }
  const dir = join(home, ".throne", "uploads", "dropped-files")
  expect(path).toMatch(/\/dropped-files\/\d{4}-\d\d-\d\d-\d{6}-authorized_keys$/)
  expect(await readdir(dir)).toEqual([path.slice(dir.length + 1)])
  expect(await readdir(home)).toEqual([".throne"])
})

test("a file over the cap is refused before anything is written or sent on", async () => {
  const calls: Array<string> = []
  const call = async <T>(method: string): Promise<T> => {
    calls.push(method)
    return { code: 0, stdout: "" } as T
  }
  const big = new Uint8Array(remotePasteMax + 1)
  const answer = await servePasteFile(
    new Request("http://x/api/paste-file?name=big.bin&machine=box", { method: "POST", body: big }),
    new URL("http://x/api/paste-file?name=big.bin&machine=box"),
    { call },
  )
  expect(answer.status).toBe(413)
  expect(((await answer.json()) as { error: string }).error).toBe("file too large")
  expect(calls).toEqual([])
})

// ---- in parts -----------------------------------------------------------------

const served = (uploads: PasteUploads) =>
  Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // Bun's own limit stays at its default (128 MiB), as throne's listeners do:
    // a file bigger than that has to come in parts.
    fetch: (request) => uploads.serve(request, new URL(request.url)),
  })

test("a file over 100 MB comes in parts through a real listener and lands whole on disk", async () => {
  // Under the checkout, not /tmp: /tmp is RAM here.
  const home = await mkdtemp(join(import.meta.dir, ".paste-big-"))
  const server = served(new PasteUploads({ call: refuse, home }))
  try {
    const size = 150 * 1024 * 1024 + 12345
    const file = new Uint8Array(size)
    for (let i = 0; i < size; i += 4096) file[i] = (i / 4096) & 0xff
    file[size - 1] = 0x7f
    const base = `http://127.0.0.1:${server.port}/api/paste-file/uploads`
    // One request of it all is refused before throne's code runs: the 413 of the bug.
    const whole = await fetch(`http://127.0.0.1:${server.port}/api/paste-file`, {
      method: "POST",
      body: file,
    })
    expect(whole.status).toBe(413)

    const start = await fetch(`${base}?name=IMG_2559.MOV&type=video/quicktime&size=${size}`, {
      method: "POST",
    })
    expect(start.status).toBe(201)
    const { id, part } = (await start.json()) as { id: string; part: number }
    expect(part).toBe(partMax)
    let offset = 0
    let parts = 0
    while (offset < size) {
      const put = await fetch(`${base}/${id}?offset=${offset}`, {
        method: "PUT",
        body: file.slice(offset, offset + part),
      })
      expect(put.status).toBe(200)
      offset = ((await put.json()) as { received: number }).received
      parts += 1
      // A part sent again after a lost answer changes nothing.
      if (parts === 3) {
        const again = await fetch(`${base}/${id}?offset=${offset - part}`, {
          method: "PUT",
          body: file.slice(offset - part, offset),
        })
        expect(((await again.json()) as { received: number }).received).toBe(offset)
      }
    }
    expect(parts).toBe(Math.ceil(size / partMax))
    const done = await fetch(`${base}/${id}/finish`, { method: "POST" })
    expect(done.status).toBe(200)
    const { path } = (await done.json()) as { path: string }
    const dir = join(home, ".throne", "uploads", "dropped-files")
    expect(path).toMatch(/\/dropped-files\/\d{4}-\d\d-\d\d-\d{6}-IMG_2559\.MOV$/)
    const landed = new Uint8Array(await readFile(path))
    expect(landed.byteLength).toBe(size)
    expect(Buffer.compare(landed, file)).toBe(0)
    expect(await readdir(join(dir, ".partial"))).toEqual([])
  } finally {
    await server.stop(true)
    await rm(home, { recursive: true, force: true })
  }
}, 60_000)

test("a part out of order is refused with what the server has; finishing early is refused", async () => {
  const home = await mkdtemp(join(tmpdir(), "throne-paste-"))
  const uploads = new PasteUploads({ call: refuse, home })
  const hit = (method: string, path: string, body?: BodyInit) =>
    uploads.serve(
      new Request(`http://x/api/paste-file/${path}`, { method, ...(body ? { body } : {}) }),
      new URL(`http://x/api/paste-file/${path}`),
    )
  const size = partMax + 10
  const { id } = (await (await hit("POST", `uploads?name=a.bin&size=${size}`)).json()) as {
    id: string
  }
  const skipped = await hit("PUT", `uploads/${id}?offset=${partMax}`, new Uint8Array(10))
  expect(skipped.status).toBe(409)
  expect(await skipped.json()).toEqual({ error: "a part is missing", received: 0 })
  // A short part that is not the last would leave a hole.
  expect((await hit("PUT", `uploads/${id}?offset=0`, new Uint8Array(5))).status).toBe(400)
  expect((await hit("POST", `uploads/${id}/finish`)).status).toBe(409)
  const big = await hit("PUT", `uploads/${id}?offset=0`, new Uint8Array(partMax + 1))
  expect(big.status).toBe(413)
  expect((await hit("DELETE", `uploads/${id}`)).status).toBe(200)
  expect((await hit("PUT", `uploads/${id}?offset=0`, new Uint8Array(1))).status).toBe(404)
  expect(await readdir(join(home, ".throne", "uploads", "dropped-files", ".partial"))).toEqual([])
  expect((await hit("POST", `uploads?size=${chunkedMax + 1}`)).status).toBe(413)
  expect((await hit("POST", "uploads?size=0")).status).toBe(400)
})

test("in parts to another machine, each part is written at its offset there through herdr-core", async () => {
  const calls: Array<{ argv: Array<string>; input?: string }> = []
  const call = async <T>(_method: string, params: Record<string, unknown>): Promise<T> => {
    const argv = params.argv as Array<string>
    calls.push({ argv, input: params.input as string | undefined })
    const out = argv[2]!.includes("mv ") ? `/home/dev/.throne/uploads/dropped-files/${argv[5]}` : ""
    return { code: 0, stdout: Buffer.from(out).toString("base64") } as T
  }
  const uploads = new PasteUploads({ call, home: "/nowhere" })
  const hit = (method: string, path: string, body?: BodyInit) =>
    uploads.serve(
      new Request(`http://x/api/paste-file/${path}`, { method, ...(body ? { body } : {}) }),
      new URL(`http://x/api/paste-file/${path}`),
    )
  const size = partMax + 3
  const { id } = (await (
    await hit("POST", `uploads?name=v.mov&machine=box&size=${size}`)
  ).json()) as { id: string }
  await hit("PUT", `uploads/${id}?offset=0`, new Uint8Array(partMax))
  await hit("PUT", `uploads/${id}?offset=${partMax}`, new Uint8Array([1, 2, 3]))
  const { path } = (await (await hit("POST", `uploads/${id}/finish`)).json()) as { path: string }
  expect(path).toMatch(/\/dropped-files\/\d{4}-\d\d-\d\d-\d{6}-v\.mov$/)
  const writes = calls.filter((one) => one.argv[2]!.startsWith("dd "))
  expect(writes.map((one) => one.argv.slice(4))).toEqual([
    [`.throne/uploads/dropped-files/.partial/${id}`, "0"],
    [`.throne/uploads/dropped-files/.partial/${id}`, "8"],
  ])
  expect(Buffer.from(writes[1]!.input!, "base64")).toEqual(Buffer.from([1, 2, 3]))
  // finish checks the size there before it moves the file into place
  expect(calls.at(-1)?.argv.at(-1)).toBe(String(size))
})
