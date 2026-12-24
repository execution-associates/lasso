// The three things done in a bot's folder (bot-place.ts), each run as herdr-core
// runs it beside a real bot: the script under sh, in the folder, its bytes on
// stdin. Whatever the bot, or a person's file name, or a link left in the
// folder says, nothing is written or read outside where it should be.
import { afterEach, describe, expect, test } from "bun:test"
import { formerName } from "@throne/protocol"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import type { Terminal } from "@throne/protocol"
import {
  botPlace,
  canType,
  chatByLines,
  chatLabel,
  CHUNK_BYTES,
  cappedOutput,
  localName,
  OUTPUT_CAP,
  TRUNCATED_TAG,
} from "../src/bot-place.ts"

const made: string[] = []
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const tempRoot = () => {
  const dir = mkdtempSync(join(tmpdir(), "bot-place-"))
  made.push(dir)
  return dir
}
const mustWrite = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

/** herdr-core's machine.exec, here: argv in cwd, stdin from input, everything it started ended at its timeout. */
async function exec(params: Record<string, unknown>) {
  const cap = 8 * 1024 * 1024
  if (Buffer.from(String(params.input ?? ""), "base64").byteLength > cap) {
    throw new Error("input is more than 8 MiB")
  }
  const child = Bun.spawn(params.argv as string[], {
    cwd: params.cwd as string,
    stdin: typeof params.input === "string" ? Buffer.from(params.input, "base64") : "ignore",
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
  })
  let timedOut = false
  const timer = setTimeout(
    () => {
      timedOut = true
      process.kill(-child.pid, "SIGTERM")
    },
    Number(params.timeout) * 1000,
  )
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).arrayBuffer(),
    child.exited,
  ])
  clearTimeout(timer)
  return {
    code: timedOut ? null : code,
    signal: timedOut ? 15 : null,
    stdout: Buffer.from(stdout).subarray(0, cap).toString("base64"),
    stderr: Buffer.from(stderr).toString("base64"),
    timed_out: timedOut,
    truncated: stdout.byteLength > cap,
  }
}

const terminal = {
  address: "t1",
  live: true,
  createdMs: 0,
  labels: { [chatLabel]: chatByLines },
  status: { state: "idle" },
} as unknown as Terminal

const placeIn = (root: string) =>
  botPlace({
    call: async <T>(method: string, params: Record<string, unknown>) => {
      if (method !== "machine.exec") throw new Error(method)
      return (await exec(params)) as T
    },
    terminal,
    folder: root,
    machine: null,
  })
const save = (root: string, dir: string, name: string, text: string) =>
  placeIn(root).saveInbox(dir, name, new TextEncoder().encode(text))
const read = async (root: string, path: string, max = 1 << 20) =>
  new TextDecoder().decode((await placeIn(root).readOutbox(path, max)).bytes)

describe("the inbox", () => {
  test("saves under the message's folder, and a second file of a name beside the first", async () => {
    const root = tempRoot()
    const path = await save(root, "m_abc123", "report.pdf", "hello")
    expect(path).toBe(".throne-chat/inbox/m_abc123/report.pdf")
    expect(readFileSync(join(root, path), "utf8")).toBe("hello")
    const again = await save(root, "m_abc123", "report.pdf", "second")
    expect(again).toBe(".throne-chat/inbox/m_abc123/1-report.pdf")
    expect(readFileSync(join(root, path), "utf8")).toBe("hello")
  })

  test("a name cannot name another folder", async () => {
    const root = tempRoot()
    for (const [name, kept] of Object.entries({
      "../../../etc/cron.d/evil": "evil",
      "/etc/passwd": "passwd",
      "..\\..\\x.bat": "x.bat",
      "..": "file",
      ".ssh": "ssh",
      "a/../../b": "b",
      "nul\u0000byte": "nul_byte",
      "": "file",
    })) {
      const path = await save(root, "m_1", name, "x")
      expect(path.startsWith(".throne-chat/inbox/m_1/")).toBe(true)
      expect(path.endsWith(kept)).toBe(true)
    }
    expect(localName("x".repeat(500))).toHaveLength(100)
    expect(readdirSync(root)).toEqual([".throne-chat"])
  })

  test("refuses what is not an id a folder is made for", async () => {
    const root = tempRoot()
    for (const id of ["../outbox", "m_../../x", "..", "", "m_", "x", "m_a/b", "m_a\u0000"]) {
      await expect(save(root, id, "f.txt", "x")).rejects.toThrow()
    }
    expect(readdirSync(root)).toEqual([])
  })

  test("refuses a folder that leads elsewhere", async () => {
    const outside = tempRoot()
    let root = tempRoot()
    mkdirSync(join(root, ".throne-chat"))
    symlinkSync(outside, join(root, ".throne-chat", "inbox"))
    await expect(save(root, "m_1", "f.txt", "x")).rejects.toThrow("does not lead where it should")
    root = tempRoot()
    symlinkSync(outside, join(root, ".throne-chat"))
    await expect(save(root, "m_2", "f.txt", "x")).rejects.toThrow("does not lead where it should")
    root = tempRoot()
    mkdirSync(join(root, ".throne-chat", "inbox"), { recursive: true })
    symlinkSync(outside, join(root, ".throne-chat", "inbox", "m_3"))
    await expect(save(root, "m_3", "f.txt", "x")).rejects.toThrow("does not lead where it should")
    expect(readdirSync(outside, { recursive: true })).toEqual([])
  })

  test("never writes through a link left where a file would go", async () => {
    const root = tempRoot()
    const outside = tempRoot()
    const victim = join(outside, "victim.txt")
    mustWrite(victim, "untouched")
    const dir = join(root, ".throne-chat", "inbox", "m_1")
    mkdirSync(dir, { recursive: true })
    symlinkSync(victim, join(dir, "f.txt"))
    expect(await save(root, "m_1", "f.txt", "new")).toBe(".throne-chat/inbox/m_1/1-f.txt")
    expect(readFileSync(victim, "utf8")).toBe("untouched")
  })
})

describe("the outbox", () => {
  const outboxRoot = () => {
    const root = tempRoot()
    const outside = tempRoot()
    mustWrite(join(root, ".throne-chat", "outbox", "report.pdf"), "pdf")
    mustWrite(join(root, ".throne-chat", "outbox", "sub", "deep.txt"), "deep")
    mustWrite(join(root, "secret.env"), "TOKEN=x")
    mustWrite(join(outside, "theirs.txt"), "theirs")
    return { root, outside }
  }

  test("names a file however it is spelled", async () => {
    const { root } = outboxRoot()
    const full = join(root, ".throne-chat", "outbox", "report.pdf")
    for (const path of [
      "report.pdf",
      ".throne-chat/outbox/report.pdf",
      "./.throne-chat/outbox/report.pdf",
      full,
      "sub/../report.pdf",
    ]) {
      expect(await read(root, path)).toBe("pdf")
    }
    expect(await read(root, "sub/deep.txt")).toBe("deep")
  })

  test("refuses everything outside it, saying no more than it must", async () => {
    const { root, outside } = outboxRoot()
    symlinkSync(join(root, "secret.env"), join(root, ".throne-chat", "outbox", "link.env"))
    symlinkSync(outside, join(root, ".throne-chat", "outbox", "linkdir"))
    for (const path of [
      "../../secret.env",
      "../outbox/../../secret.env",
      "sub/../../../secret.env",
      join(root, "secret.env"),
      join(outside, "theirs.txt"),
      "/etc/passwd",
      "link.env",
      "linkdir/theirs.txt",
      ".throne-chat/outbox/../../secret.env",
      "secret.env",
      "sub",
      "",
      "missing.pdf",
    ]) {
      const refused = await read(root, path).then(
        () => undefined,
        (error: Error) => error,
      )
      expect(refused).toBeInstanceOf(Error)
      expect(refused!.message).not.toContain("TOKEN")
      expect(refused!.message).not.toContain(outside)
    }
    await expect(read(root, "report.pdf", 2)).rejects.toThrow("over the size limit")
  })

  test("a missing outbox, or one that leads elsewhere, attaches nothing", async () => {
    const { root, outside } = outboxRoot()
    rmSync(join(root, ".throne-chat"), { recursive: true })
    await expect(read(root, "report.pdf")).rejects.toThrow("create it")
    mkdirSync(join(root, ".throne-chat"))
    symlinkSync(outside, join(root, ".throne-chat", "outbox"))
    await expect(read(root, "theirs.txt")).rejects.toThrow()
  })
})

test("a file of 10 MiB goes in and comes out whole, past herdr-core's 8 MiB an exec", async () => {
  const root = tempRoot()
  const bytes = new Uint8Array(10 * 1024 * 1024)
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 7 + (i >> 16)) & 255
  expect(bytes.length).toBeGreaterThan(CHUNK_BYTES)
  const path = await placeIn(root).saveInbox("m_big", "big.bin", bytes)
  expect(Buffer.compare(readFileSync(join(root, path)), bytes)).toBe(0)
  mustWrite(join(root, ".throne-chat", "outbox", "keep"), "")
  writeFileSync(join(root, ".throne-chat", "outbox", "big.bin"), bytes)
  const back = await placeIn(root).readOutbox("big.bin", bytes.length)
  expect(Buffer.compare(back.bytes, bytes)).toBe(0)
})

test("a session started without throne-chat's HTTP entry is typed nothing", async () => {
  const calls: string[] = []
  const at = (labels: Record<string, string>) =>
    botPlace({
      call: async <T>(method: string) => {
        calls.push(method)
        return {} as T
      },
      terminal: { ...terminal, labels },
      folder: "/bots/x",
      machine: null,
      inject: async () => {
        calls.push("inject")
        return true
      },
    })
  const old = at({ "throne.kind": "bot" })
  expect(old.hears).toBe(false)
  expect(await old.send("[chat x] hi", { id: 1 })).toBe(false)
  expect(calls).toEqual([])
  const now = at({ [chatLabel]: chatByLines })
  expect(now.hears).toBe(true)
  expect(await now.send("[chat x] hi", { id: 1 })).toBe(true)
})

describe("a watch's command", () => {
  const run = (root: string, command: string, timeout_seconds = 10) =>
    placeIn(root).runWatch({
      run_id: "r_1",
      job_id: "j_1",
      job: "disk",
      bot: "jess",
      command,
      timeout_seconds,
    })

  test("runs under sh in the bot's folder, with no stdin and only its own variables", async () => {
    const root = tempRoot()
    process.env.CANARY_SECRET = "canary-value"
    const ran = await run(
      root,
      'pwd -P; read line || echo "no stdin"; env | sort | grep -v -E "^(PWD|OLDPWD|SHLVL|_)="',
    )
    expect(ran.exit_code).toBe(0)
    const [where, stdin, ...env] = ran.output.trim().split("\n")
    expect(where).toBe(realpathSync(root))
    expect(stdin).toBe("no stdin")
    expect(env.map((line) => line.split("=")[0]).toSorted()).toEqual(
      [
        "HOME",
        "LANG",
        "PATH",
        ...["THRONE_BOT", "THRONE_JOB"].flatMap((name) => [name, formerName(name)]),
        ...(process.env.TZ ? ["TZ"] : []),
      ]
        .filter((key) => key !== "LANG" || process.env.LANG)
        .toSorted(),
    )
    expect(ran.output).toContain("THRONE_JOB=disk")
    expect(ran.output).toContain("THRONE_BOT=jess")
    expect(ran.output).not.toContain("canary-value")
  })

  test("past its timeout it is ended with everything it started, and says so", async () => {
    const root = tempRoot()
    const ran = await run(root, "echo waiting; (sleep 30; touch late) & sleep 30", 1)
    expect(ran).toMatchObject({ exit_code: 124, timed_out: true })
    expect(ran.output).toContain("waiting")
    await Bun.sleep(300)
    expect(readdirSync(root)).toEqual([])
  })

  test("keeps 64 KiB of its output and marks the cut", () => {
    const big = new Uint8Array(OUTPUT_CAP + 10).fill(0x61)
    const out = cappedOutput(big, false)
    expect(out.endsWith(TRUNCATED_TAG)).toBe(true)
    expect(out.length).toBe(OUTPUT_CAP + TRUNCATED_TAG.length)
    expect(cappedOutput(new TextEncoder().encode("ok\n"), false)).toBe("ok\n")
  })
})

test("a terminal is typed into once it is up a moment, reports a status and shows no dialog", () => {
  const at = (status: unknown, createdMs = 0) =>
    ({ ...terminal, createdMs, status }) as unknown as Terminal
  expect(canType(at({ state: "idle" }), 10_000)).toBe(true)
  expect(canType(at({ state: "working" }), 10_000)).toBe(true)
  expect(canType(at(undefined), 10_000)).toBe(false)
  expect(canType(at({ state: "blocked" }), 10_000)).toBe(false)
  expect(canType(at({ state: "idle" }, 9_000), 10_000)).toBe(false)
})
