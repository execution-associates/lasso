import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { mkdir, readFile, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"

const root = mkdtempSync(join(tmpdir(), "throne-sdk-"))
process.env.THRONE_SDK_DIR = root
afterAll(() => rmSync(root, { recursive: true, force: true }))

const { prepareSdkAgent, readSdkEvents, sdkDir, sendSdk, SdkUnreachable } =
  await import("../src/sdk/agents.ts")
const { Inbox, renderPlain, statusReport } = await import("../src/sdk/runner.ts")
const { throneSpend, organizationSpend, readCredits } = await import("../src/sdk/credits.ts")
const { cycleEnd, cycleStart, defaultClaudeApi } = await import("../src/sdk/settings.ts")

test("an agent's folder holds its spec, and its key only for the user, to be read once", async () => {
  const dir = await prepareSdkAgent("abc123def", { cwd: "/w", prompt: "hi" }, "sk-ant-x")
  expect(dir).toBe(join(root, "abc123def"))
  expect(JSON.parse(await readFile(join(dir, "spec.json"), "utf8"))).toEqual({
    cwd: "/w",
    prompt: "hi",
  })
  expect((await stat(join(dir, "key"))).mode & 0o777).toBe(0o600)
  expect((await stat(dir)).mode & 0o777).toBe(0o700)
  expect(() => sdkDir("../etc")).toThrow()
})

test("the inbox hands the SDK each message in order, waiting when it is empty", async () => {
  const inbox = new Inbox()
  const reader = inbox[Symbol.asyncIterator]()
  inbox.push("one")
  const first = await reader.next()
  const pending = reader.next()
  inbox.push("two")
  const second = await pending
  expect([first.value?.message.content, second.value?.message.content]).toEqual(["one", "two"])
  inbox.close()
  expect((await reader.next()).done).toBe(true)
})

test("the terminal shows the reply as it streams, and the tools it calls", () => {
  const event = (e: unknown, parent: string | null = null) =>
    ({
      type: "stream_event",
      event: e,
      parent_tool_use_id: parent,
      uuid: "u",
      session_id: "s",
    }) as unknown as SDKMessage
  expect(
    renderPlain(event({ type: "content_block_delta", delta: { type: "text_delta", text: "Hel" } })),
  ).toBe("Hel")
  expect(
    renderPlain(
      event({ type: "content_block_start", content_block: { type: "tool_use", name: "Bash" } }),
    ),
  ).toBe("\n⏺ Bash\n")
  // A subagent's own stream stays out of the main render.
  expect(
    renderPlain(
      event({ type: "content_block_delta", delta: { type: "text_delta", text: "x" } }, "t1"),
    ),
  ).toBe("")
})

test("the runner tells herdr-core its status over OSC 7501, its message one base64 line", () => {
  expect(statusReport("working")).toBe("\x1b]7501;state=working:app=throne-sdk\x1b\\")
  expect(statusReport("idle", "  ")).toBe("\x1b]7501;state=idle:app=throne-sdk\x1b\\")
  const report = statusReport("error", "Rate limited\nretry later")
  // oxlint-disable-next-line no-control-regex
  const msg = /:msg=([^\x1b]+)\x1b/.exec(report)?.[1] ?? ""
  expect(report.startsWith("\x1b]7501;state=error:app=throne-sdk:msg=")).toBe(true)
  expect(Buffer.from(msg, "base64").toString("utf8")).toBe("Rate limited")
})

test("events are read from an offset, whole lines only", async () => {
  const dir = sdkDir("eee111fff")
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, "events.jsonl"), '{"a":1}\n{"b":2}\n{"c":')
  const first = await readSdkEvents("eee111fff", 0)
  expect(first.events).toEqual([{ a: 1 }, { b: 2 }])
  expect(first.next).toBe(16)
  expect((await readSdkEvents("eee111fff", first.next)).events).toEqual([])
  expect((await readSdkEvents("nothere12", 0)).events).toEqual([])
})

test("a command reaches the runner's socket; a stopped runner is said plainly", async () => {
  const dir = sdkDir("aaa222bbb")
  await mkdir(dir, { recursive: true })
  const got: Array<string> = []
  const server = Bun.listen({
    unix: join(dir, "control.sock"),
    socket: { data: (_s, chunk) => void got.push(new TextDecoder().decode(chunk)) },
  })
  await sendSdk("aaa222bbb", { type: "user", text: "more" })
  await Bun.sleep(50)
  server.stop(true)
  expect(got.join("")).toBe('{"type":"user","text":"more"}\n')
  await expect(sendSdk("ccc333ddd", { type: "interrupt" })).rejects.toBeInstanceOf(SdkUnreachable)
})

test("the cycle runs from its renewal day to the next", () => {
  const now = new Date("2026-11-28T12:00:00Z")
  expect(cycleStart(3, now).toISOString()).toBe("2026-11-03T00:00:00.000Z")
  expect(cycleEnd(3, now).toISOString()).toBe("2026-12-03T00:00:00.000Z")
  expect(cycleStart(3, new Date("2026-12-03T00:00:01Z")).toISOString()).toBe(
    "2026-12-03T00:00:00.000Z",
  )
})

test("credits: the organization's spend through the Admin API, in cents, every page", async () => {
  const urls: Array<string> = []
  const fake = (async (url: URL, init?: RequestInit) => {
    urls.push(url.toString())
    expect(new Headers(init?.headers).get("x-api-key")).toBe("sk-ant-admin-x")
    const second = url.searchParams.get("page") === "p2"
    return Response.json({
      data: [{ results: [{ amount: second ? "250" : "1000.5" }] }],
      has_more: !second,
      next_page: second ? null : "p2",
    })
  }) as unknown as typeof fetch
  const spent = await organizationSpend("sk-ant-admin-x", new Date(0), new Date(1), fake)
  expect(spent).toBeCloseTo(12.505)
  expect(urls).toHaveLength(2)
  const credits = await readCredits(
    { ...defaultClaudeApi, adminKey: "env:X" },
    async () => "sk-ant-admin-x",
    new Date("2026-11-28T12:00:00Z"),
    fake,
  )
  expect(credits).toMatchObject({
    source: "organization",
    grantUsd: 200,
    renews: "2026-12-03T00:00:00.000Z",
  })
  expect(credits.remainingUsd).toBeCloseTo(187.495)
})

test("credits without an Admin key are throne's own agents' spend, and say so; a refused Admin API too", async () => {
  const dir = sdkDir("fff444aaa")
  await mkdir(dir, { recursive: true })
  const at = Date.parse("2026-11-20T00:00:00Z")
  await writeFile(
    join(dir, "spend.jsonl"),
    `${JSON.stringify({ at, usd: 1.5 })}\n${JSON.stringify({ at: Date.parse("2026-10-01T00:00:00Z"), usd: 9 })}\n`,
  )
  expect(await throneSpend(Date.parse("2026-11-03T00:00:00Z"))).toBeCloseTo(1.5)
  const now = new Date("2026-11-28T00:00:00Z")
  expect(await readCredits(defaultClaudeApi, async () => "", now)).toMatchObject({
    source: "throne",
    spentUsd: 1.5,
    remainingUsd: 198.5,
  })
  const refused = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch
  const fallback = await readCredits(
    { ...defaultClaudeApi, adminKey: "env:X" },
    async () => "k",
    now,
    refused,
  )
  expect(fallback).toMatchObject({ source: "throne", error: "the Admin API answered 401" })
})
