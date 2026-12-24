import { expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ActionError } from "../src/actions.ts"
import { fileActions, Files, versionOf, type OpenRequest } from "../src/files.ts"

// herdr-core as far as Files uses it: exec runs here, file.read/write touch the disk.
const calls: Array<{ method: string; on?: unknown }> = []
const call = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
  calls.push({ method, on: params.on })
  if (method === "machine.exec") {
    const run = Bun.spawnSync(params.argv as Array<string>, { stdout: "pipe", stderr: "pipe" })
    return { code: run.exitCode, stdout: Buffer.from(run.stdout).toString("base64") } as T
  }
  if (method === "file.read") {
    const path = params.path as string
    let bytes: Buffer
    try {
      bytes = readFileSync(path)
    } catch {
      throw Object.assign(new Error("no file"), { kind: "not_found" })
    }
    if (bytes.includes(0)) throw Object.assign(new Error("not text"), { kind: "not_text" })
    return { text: bytes.toString("utf8") } as T
  }
  if (method === "file.write") {
    writeFileSync(params.path as string, Buffer.from(params.data as string, "base64"))
    return { path: params.path, bytes: 0 } as T
  }
  throw new Error(`unexpected ${method}`)
}

const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), "throne-files-"))
  mkdirSync(join(dir, "src"))
  writeFileSync(join(dir, "README.md"), "# hi\n")
  writeFileSync(join(dir, ".env"), "SECRET=1\n")
  writeFileSync(join(dir, "pic.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  writeFileSync(join(dir, "blob.bin"), Buffer.from([1, 0, 2]))
  return dir
}

test("a folder lists folders first, hidden files and links marked, git's ignored files marked", async () => {
  const dir = folder()
  Bun.spawnSync(["git", "init", "-q", dir])
  writeFileSync(join(dir, ".gitignore"), "build/\n*.log\n")
  mkdirSync(join(dir, "build"))
  writeFileSync(join(dir, "x.log"), "")
  symlinkSync(join(dir, "README.md"), join(dir, "link.md"))
  const { entries } = await new Files(call).list(null, dir)
  expect(entries[0]).toMatchObject({ dir: true })
  const by = Object.fromEntries(entries.map((one) => [one.name, one]))
  expect(by.src).toMatchObject({ dir: true, ignored: false })
  expect(by.build).toMatchObject({ dir: true, ignored: true })
  expect(by["x.log"]).toMatchObject({ ignored: true })
  expect(by[".env"]).toMatchObject({ dir: false })
  expect(by["link.md"]).toMatchObject({ link: true })
  expect(by[".git"]).toMatchObject({ dir: true })
})

test("a missing folder is a 404, and a relative path is refused", async () => {
  const files = new Files(call)
  await expect(files.list(null, "/no/such/folder")).rejects.toMatchObject({ status: 404 })
  await expect(files.list(null, "relative/path")).rejects.toBeInstanceOf(ActionError)
})

test("a file reads as text with its version, a picture as media with its size, a binary with its size", async () => {
  const dir = folder()
  const files = new Files(call)
  expect(await files.read(null, join(dir, "README.md"))).toEqual({
    kind: "text",
    path: join(dir, "README.md"),
    text: "# hi\n",
    version: versionOf("# hi\n"),
  })
  const pic = await files.read(null, join(dir, "pic.png"))
  expect(pic).toMatchObject({ kind: "media", media: "image", mediaType: "image/png", size: 4 })
  expect(await files.read(null, join(dir, "blob.bin"))).toMatchObject({ kind: "binary", size: 3 })
  expect(await files.read(null, join(dir, "gone.txt"))).toMatchObject({ kind: "missing" })
})

test("a save over the version it read writes; over a newer copy it is a 409 and changes nothing", async () => {
  const dir = folder()
  const files = new Files(call)
  const path = join(dir, "README.md")
  const read = await files.read(null, path)
  const base = read.kind === "text" ? read.version : ""
  expect(await files.write(null, path, "# edited\n", base)).toEqual({
    path,
    version: versionOf("# edited\n"),
  })
  expect(readFileSync(path, "utf8")).toBe("# edited\n")
  // Someone else's save came in between: the stale editor is refused.
  writeFileSync(path, "# theirs\n")
  await expect(files.write(null, path, "# mine\n", base)).rejects.toMatchObject({ status: 409 })
  expect(readFileSync(path, "utf8")).toBe("# theirs\n")
  // A new file is saved over "".
  await files.write(null, join(dir, "src", "new.ts"), "export {}\n", "")
  expect(readFileSync(join(dir, "src", "new.ts"), "utf8")).toBe("export {}\n")
})

test("a save never goes through a symlink, the file's or its folder's", async () => {
  const dir = folder()
  const outside = mkdtempSync(join(tmpdir(), "throne-outside-"))
  writeFileSync(join(outside, "target.txt"), "keep\n")
  symlinkSync(join(outside, "target.txt"), join(dir, "linked.txt"))
  symlinkSync(outside, join(dir, "out"))
  const files = new Files(call)
  const base = versionOf("keep\n")
  await expect(files.write(null, join(dir, "linked.txt"), "x", base)).rejects.toThrow(/link/)
  await expect(files.write(null, join(dir, "out", "target.txt"), "x", base)).rejects.toThrow(/link/)
  expect(readFileSync(join(outside, "target.txt"), "utf8")).toBe("keep\n")
})

test("another machine is read and written there", async () => {
  calls.length = 0
  const dir = folder()
  await new Files(call).read("macmini", join(dir, "README.md"))
  expect(calls.every((one) => one.on === "macmini")).toBe(true)
})

test("open_file: an agent's relative path is from its folder, on its machine, and every page hears it", async () => {
  const files = new Files(call)
  const heard: Array<OpenRequest> = []
  const stop = files.watch((one) => heard.push(one))
  const open = fileActions({
    files,
    terminalAt: () => undefined,
    sessionTerminal: async (session) =>
      session === "s1" ? { address: "box/t7", machine: "box", cwd: "/w/app" } : undefined,
  }).find((one) => one.name === "open_file")!
  const run = open.run as (args: Record<string, unknown>) => Promise<unknown>
  expect(await run({ path: "docs/plan.md", line: 12, session: "s1" })).toEqual({
    path: "/w/app/docs/plan.md",
    host: "box",
    shown: 1,
  })
  expect(heard[0]).toMatchObject({
    path: "/w/app/docs/plan.md",
    host: "box",
    line: 12,
    terminal: "box/t7",
  })
  stop()
  // Nobody listening: it says so, and a relative path with no agent is refused.
  expect(await run({ path: "/etc/hosts" })).toMatchObject({ shown: 0, host: null })
  await expect(run({ path: "notes.md" })).rejects.toBeInstanceOf(ActionError)
})

test("open_file: the terminal named comes before its session, and no agent shows it on no page", async () => {
  const files = new Files(call)
  const heard: Array<OpenRequest> = []
  const stop = files.watch((one) => heard.push(one))
  const open = fileActions({
    files,
    terminalAt: (address) =>
      address === "t5" ? { address: "t5", machine: null, cwd: "/w/a" } : undefined,
    // A fork before its first message reports its parent's session: another terminal.
    sessionTerminal: async (session) =>
      session === "s1" ? { address: "t9", machine: null, cwd: "/w/fork" } : undefined,
  }).find((one) => one.name === "open_file")!
  const run = open.run as (args: Record<string, unknown>) => Promise<unknown>
  expect(await run({ path: "plan.md", session: "s1", terminal: "t5" })).toEqual({
    path: "/w/a/plan.md",
    host: null,
    shown: 1,
  })
  expect(heard[0]?.terminal).toBe("t5")
  // A terminal throne does not know: the session finds it.
  expect(await run({ path: "plan.md", session: "s1", terminal: "t404" })).toMatchObject({
    path: "/w/fork/plan.md",
    shown: 1,
  })
  // Neither found: no page hears it, so the caller gives the person the path.
  expect(await run({ path: "/w/x.md", session: "gone" })).toMatchObject({ shown: 0 })
  expect(heard).toHaveLength(2)
  stop()
})
