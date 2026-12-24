import { expect, test } from "bun:test"
import type { BotMcpServer } from "@throne/protocol"
import type { ChildProcess } from "../src/botchannels.ts"
import { unpinText } from "../src/channel-push.ts"
import { backlogMs, judge, settleMs, type JudgeInput, type SeenRow } from "../src/channel-watch.ts"

const stdio = (name: string, args: Array<string>): BotMcpServer => ({
  name,
  kind: "stdio",
  command: "bun",
  args,
  url: null,
  env: {},
  headers: {},
  managed: false,
})
const whatsapp = stdio("whatsapp-channel", ["run", "/x/flaco/whatsapp-channel.ts"])
const gmail = stdio("gmail-channel", ["run", "/x/gmail-channel/src/shim/server.ts"])
const throne = "http://127.0.0.1:8390"
const now = 10_000_000
const proc = (
  pid: number,
  server: BotMcpServer,
  pushUrl: string | null = throne,
): ChildProcess => ({
  pid,
  args: `bun ${server.args.join(" ")}`,
  pushUrl,
})
const beat = (pid: number, source: string, at: number, extra: Partial<SeenRow> = {}): SeenRow => ({
  source,
  pid,
  beat_at: at,
  pushed_at: null,
  pending: 0,
  oldest_ms: null,
  ...extra,
})
const input = (over: Partial<JudgeInput> = {}): JudgeInput => ({
  bot: "flaco",
  pushing: true,
  running: true,
  launchedChannels: ["throne-chat", "whatsapp-channel", "gmail-channel"],
  servers: [whatsapp, gmail],
  processes: [proc(11, whatsapp), proc(12, gmail)],
  expected: throne,
  seen: [beat(11, "whatsapp-channel", now - 30_000), beat(12, "gmail-channel", now - 20_000)],
  launchedAt: now - 3_600_000,
  now,
  ...over,
})
const failing = (check: ReturnType<typeof judge>) =>
  check.channels.filter((one) => one.state === "failed").map((one) => one.detail)

test("every channel running, at throne's address and checking in: passed", () => {
  const check = judge(input())
  expect(check.state).toBe("passed")
  expect(check.channels.map((one) => one.name)).toEqual(["whatsapp-channel", "gmail-channel"])
})

test("a channel pushing to an old address fails at once, naming it and both addresses", () => {
  // flaco on Dec 19: its omp file pinned 8090, while throne listened on 8390.
  const check = judge(
    input({
      processes: [proc(11, whatsapp, "http://127.0.0.1:8090"), proc(12, gmail)],
      seen: [],
      launchedAt: now - 10_000,
    }),
  )
  expect(check.state).toBe("failed")
  expect(failing(check)).toEqual([
    "whatsapp-channel (pid 11) pushes to http://127.0.0.1:8090, but throne is at http://127.0.0.1:8390",
  ])
  expect(failing(judge(input({ processes: [proc(11, whatsapp, null), proc(12, gmail)] })))).toEqual(
    ["whatsapp-channel (pid 11) has no THRONE_URL: it cannot push to throne"],
  )
})

test("a channel not running fails once a launch has settled; before that it is on its way", () => {
  const gone = { processes: [proc(12, gmail)] }
  expect(failing(judge(input(gone)))).toEqual([
    "whatsapp-channel is not running under the bot's session",
  ])
  const fresh = judge(input({ ...gone, launchedAt: now - 5_000 }))
  expect(fresh.state).toBe("checking")
  expect(judge(input({ servers: [gmail] })).channels[0]!.detail).toContain("no MCP file")
})

test("a server that checks in and goes silent fails; one that never checks in is judged by its address", () => {
  expect(
    failing(
      judge(
        input({
          seen: [beat(11, "whatsapp-channel", now - 600_000), beat(12, "gmail-channel", now)],
        }),
      ),
    ),
  ).toEqual(["whatsapp-channel last checked in with throne 10 min ago"])
  // Never a check-in from either: older servers. Their address is all throne can check.
  const quiet = judge(input({ seen: [] }))
  expect(quiet.state).toBe("passed")
  expect(quiet.channels[0]!.detail).toContain("does not check in")
})

test("after a restart, a server that checked in before must check in again: that is its test event", () => {
  const launchedAt = now - 10_000
  // Its old process checked in before either launch; the new one (pid 21) has not yet.
  const old = [beat(1, "whatsapp-channel", now - settleMs - 60_000), beat(12, "gmail-channel", now)]
  const procs = [proc(21, whatsapp), proc(12, gmail)]
  expect(judge(input({ processes: procs, seen: old, launchedAt })).state).toBe("checking")
  expect(
    failing(judge(input({ processes: procs, seen: old, launchedAt: now - settleMs - 1 }))),
  ).toEqual(["whatsapp-channel has not checked in with throne since the bot started"])
  // Its first check-in lands.
  const landed = judge(
    input({
      processes: procs,
      seen: [...old, beat(21, "whatsapp-channel", now - 1000)],
      launchedAt,
    }),
  )
  expect(landed.state).toBe("passed")
})

test("a backlog that has waited or grown for 15 minutes fails, naming the channel", () => {
  const held = [
    beat(11, "whatsapp-channel", now - 5_000, { pending: 4, oldest_ms: backlogMs + 60_000 }),
    beat(12, "gmail-channel", now),
  ]
  expect(failing(judge(input({ seen: held })))).toEqual([
    "whatsapp-channel holds 4 events undelivered, the oldest waiting 16 min",
  ])
  const minute = 60_000
  const grew = new Map([
    [
      "gmail-channel",
      [0, 5, 10, 15, 16].map((m) => ({ at: now - 16 * minute + m * minute, pending: 1 + m })),
    ],
  ])
  expect(failing(judge(input({ backlogs: grew })))).toEqual([
    "gmail-channel's undelivered events grew from 1 to 17 over 16 min",
  ])
  // It drained once inside the window: not a growing backlog.
  const drained = new Map([
    [
      "gmail-channel",
      [3, 0, 2, 5].map((p, i) => ({ at: now - 16 * minute + i * 5.5 * minute, pending: p })),
    ],
  ])
  expect(judge(input({ backlogs: drained })).state).toBe("passed")
})

test("a bot that pushes nothing through throne has nothing to check; one not running fails", () => {
  expect(judge(input({ pushing: false })).state).toBe("none")
  expect(judge(input({ launchedChannels: ["throne-chat"] })).state).toBe("none")
  // A restart's session that died is no pass.
  expect(judge(input({ running: false }))).toMatchObject({
    state: "failed",
    detail: "the bot is not running",
  })
  expect(judge(input({ running: false, launchedAt: now - 5_000 })).state).toBe("checking")
})

test("what throne cannot see is unverified, never passed", () => {
  expect(judge(input({ processes: null })).state).toBe("unverified")
  const remote = {
    ...whatsapp,
    kind: "http" as const,
    command: null,
    args: [],
    url: "https://x/mcp",
  }
  expect(judge(input({ servers: [remote, gmail] })).state).toBe("unverified")
})

test("only the bot's own session counts: a claude run by hand in its folder is not the bot", () => {
  const handRun = { ...proc(31, whatsapp, null), session: null }
  const mine = (pid: number, server: BotMcpServer) => ({ ...proc(pid, server), session: "flaco" })
  expect(judge(input({ processes: [mine(11, whatsapp), mine(12, gmail), handRun] })).state).toBe(
    "passed",
  )
  // Its own server gone, a hand-run copy left: not running.
  expect(failing(judge(input({ processes: [mine(12, gmail), handRun] })))).toEqual([
    "whatsapp-channel is not running under the bot's session",
  ])
})

test("a server started through a wrapper checks in as its descendant, across a throne restart", () => {
  // throne restarted: it knows no launch time, so only pids tie rows to the server.
  const wrapped = { ...proc(11, whatsapp), descendants: [44] }
  const seen = [beat(44, "whatsapp-channel", now - 20_000), beat(12, "gmail-channel", now)]
  expect(
    judge(input({ processes: [wrapped, proc(12, gmail)], seen, launchedAt: undefined })).state,
  ).toBe("passed")
})

test("a check-in long ago does not make a server one that checks in forever", () => {
  const ancient = [
    beat(1, "whatsapp-channel", now - 2 * 86_400_000),
    beat(12, "gmail-channel", now),
  ]
  expect(
    judge(input({ processes: [proc(21, whatsapp), proc(12, gmail)], seen: ancient })).state,
  ).toBe("passed")
})

test("unpinning takes the push keys out of every server and keeps everything else", () => {
  const file = {
    mcpServers: {
      "whatsapp-channel": {
        command: "bun",
        env: {
          THRONE_URL: "http://127.0.0.1:8090",
          THRONE_BOT: "flaco",
          THRONE_CHANNEL_TOKEN: "pb_x",
          THRONE_PUSH_SOURCE: "whatsapp-channel",
          WA_SELF_JIDS: "1@s",
        },
      },
      throne: { type: "http", url: "http://127.0.0.1:8090/mcp" },
    },
    other: true,
  }
  const got = unpinText(".omp/mcp.json", JSON.stringify(file))!
  expect(got.taken).toEqual([
    {
      file: ".omp/mcp.json",
      server: "whatsapp-channel",
      key: "THRONE_URL",
      was: "http://127.0.0.1:8090",
    },
    { file: ".omp/mcp.json", server: "whatsapp-channel", key: "THRONE_BOT", was: null },
    { file: ".omp/mcp.json", server: "whatsapp-channel", key: "THRONE_CHANNEL_TOKEN", was: null },
  ])
  expect(JSON.parse(got.text)).toEqual({
    mcpServers: {
      "whatsapp-channel": {
        command: "bun",
        env: { THRONE_PUSH_SOURCE: "whatsapp-channel", WA_SELF_JIDS: "1@s" },
      },
      throne: { type: "http", url: "http://127.0.0.1:8090/mcp" },
    },
    other: true,
  })
  expect(
    unpinText(".mcp.json", JSON.stringify({ mcpServers: { a: { env: { X: "1" } } } })),
  ).toBeNull()
  expect(unpinText(".mcp.json", "not json")).toBeNull()
})
