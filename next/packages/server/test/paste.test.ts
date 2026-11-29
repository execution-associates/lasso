import { expect, test } from "bun:test"
import { mkdtemp, readFile, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pasteFileName, remotePasteMax, servePasteFile } from "../src/paste.ts"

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

test("on this machine it lands under ~/.lasso/uploads/dropped-files and answers the path", async () => {
  const home = await mkdtemp(join(tmpdir(), "lasso-paste-"))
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
  const dir = join(home, ".lasso", "uploads", "dropped-files")
  expect(path.startsWith(`${dir}/`)).toBe(true)
  expect(path.endsWith("-shot.png")).toBe(true)
  expect(new Uint8Array(await readFile(path))).toEqual(bytes)
  expect(await readdir(dir)).toHaveLength(1)
})

test("an empty body, a GET and a bad machine are refused; nothing is written", async () => {
  const home = await mkdtemp(join(tmpdir(), "lasso-paste-"))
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
      stdout: Buffer.from(`/home/dev/.lasso/uploads/dropped-files/${name}`).toString("base64"),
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
    /^\/home\/dev\/\.lasso\/uploads\/dropped-files\/\d{4}-\d\d-\d\d-\d{6}-a\.txt$/,
  )
  expect(calls[0]?.method).toBe("machine.exec")
  expect(calls[0]?.params.on).toBe("box")
  expect(Buffer.from(String(calls[0]?.params.input), "base64").toString()).toBe("hello")
})

test("a name that climbs out lands inside the uploads folder all the same", async () => {
  const home = await mkdtemp(join(tmpdir(), "lasso-paste-"))
  const query = `?name=${encodeURIComponent("../../../.ssh/authorized_keys")}`
  const answer = await servePasteFile(
    new Request(`http://x/api/paste-file${query}`, { method: "POST", body: "key" }),
    new URL(`http://x/api/paste-file${query}`),
    { call: refuse, home },
  )
  const { path } = (await answer.json()) as { path: string }
  const dir = join(home, ".lasso", "uploads", "dropped-files")
  expect(path).toMatch(/\/dropped-files\/\d{4}-\d\d-\d\d-\d{6}-authorized_keys$/)
  expect(await readdir(dir)).toEqual([path.slice(dir.length + 1)])
  expect(await readdir(home)).toEqual([".lasso"])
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
