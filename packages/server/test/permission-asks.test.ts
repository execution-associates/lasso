import { afterEach, expect, test } from "bun:test"
import type { Db } from "@throne/chat-server/pg"
import type { PermissionDialog, Terminal } from "@throne/protocol"
import { AgentAsks, type AgentAskView } from "../src/agent-asks.ts"
import {
  PermissionAsks,
  permissionAsk,
  promptKey,
  promptOf,
  sameDialog,
} from "../src/permission-asks.ts"
import { memoryStore } from "../src/store.ts"

const dbs: Db[] = []
afterEach(async () => {
  await Promise.all(dbs.splice(0).map((db) => db.close()))
})

const bash: PermissionDialog = {
  title: "Bash command",
  body: "rm -rf build",
  question: "Do you want to proceed?",
}

const blocked = (more: Partial<Terminal> = {}, dialog: PermissionDialog = bash): Terminal => ({
  address: "t1",
  name: null,
  title: "Fix it",
  cwd: "/p",
  program: "claude",
  live: true,
  status: { state: "blocked", kind: "permission", msg: "permission prompt", permission: dialog },
  statusMs: 1000,
  turn: 1,
  labels: { "throne.kind": "agent" },
  cols: 80,
  rows: 24,
  createdMs: 0,
  ...more,
})

test("a permission prompt is filed for; a plan, a folder's trust, a bot's and a split's are not", () => {
  expect(promptOf(blocked())).toEqual(bash)
  // An agent working for another asks the person as any agent does.
  expect(promptOf(blocked({ labels: { "throne.kind": "agent", "throne.parent": "t0" } }))).toEqual(
    bash,
  )
  // The plan's approval is the mod's own ask.
  const plan = { title: "Ready to code?", body: "", question: "Would you like to proceed?" }
  expect(promptOf(blocked({}, plan))).toBeUndefined()
  expect(
    promptOf(
      blocked({
        status: {
          state: "blocked",
          kind: "permission",
          msg: "trust this folder",
          permission: bash,
        },
      }),
    ),
  ).toBeUndefined()
  expect(promptOf(blocked({ labels: { "throne.kind": "bot" } }))).toBeUndefined()
  expect(promptOf(blocked({ parent: "t0" }))).toBeUndefined()
  expect(promptOf(blocked({ live: false }))).toBeUndefined()
  // Not read off its screen yet: nothing says what would be allowed.
  expect(
    promptOf(
      blocked({ status: { state: "blocked", kind: "permission", msg: "permission prompt" } }),
    ),
  ).toBeUndefined()
})

test("each dialog has its own key: a later one under the same status is another ask", () => {
  const first = promptKey(blocked(), bash)
  expect(promptKey(blocked(), bash)).toBe(first)
  expect(promptKey(blocked(), { ...bash, body: "git push" })).not.toBe(first)
  expect(promptKey(blocked({ statusMs: 9000 }), bash)).not.toBe(first)
  expect(sameDialog(promptKey(blocked({ statusMs: 998 }), bash), first)).toBe(true)
  expect(sameDialog(promptKey(blocked({ statusMs: 9000 }), bash), first)).toBe(false)
})

test("the ask names the call, by the status when it names one, else the dialog", () => {
  const named = blocked({
    status: {
      state: "blocked",
      kind: "permission",
      msg: "approve Bash: rm -rf build",
      permission: bash,
    },
  })
  expect(permissionAsk(named, bash, "k").question).toBe("Allow Bash: rm -rf build?")
  const mcp = {
    title: "Tool use",
    body: 'claude.ai throne - connect_gateway_server(id: "mailcal") (MCP)',
    question: "Do you want to proceed?",
  }
  expect(permissionAsk(blocked({}, mcp), mcp, "k")).toMatchObject({
    question: 'Allow claude.ai throne - connect_gateway_server(id: "mailcal") (MCP)?',
    options: [
      { id: "allow", label: "Yes, allow once" },
      { id: "deny", label: "No" },
    ],
    source: "hook",
    dedupe_key: "k",
  })
  const signIn = { ...mcp, body: 'throne - complete_gateway_server(code: "private-code") (MCP)' }
  expect(JSON.stringify(permissionAsk(blocked({}, signIn), signIn, "k"))).not.toContain("private-")
})

// Failure injection: a store and a fleet of the real shapes, herdr-core's calls faked.
const fleetWith = async (screen: () => string) => {
  const db = await memoryStore()
  dbs.push(db)
  let changes = 0
  let on: ((ask: AgentAskView) => void) | undefined
  const asks = new AgentAsks(db, {
    changed: (ask) => {
      changes++
      on?.(ask)
    },
  })
  let terminals: Terminal[] = [blocked()]
  const pressed: string[] = []
  const permission = new PermissionAsks({
    asks,
    terminals: () => terminals,
    call: async <T>(method: string, params: Record<string, unknown>) => {
      if (method === "terminal.keys") pressed.push(...(params.keys as string[]))
      return { text: screen() } as T
    },
  })
  on = (ask) => void permission.settled(ask)
  return {
    asks,
    permission,
    pressed,
    changes: () => changes,
    set: (next: Terminal[]) => {
      terminals = next
    },
  }
}
test("a late native omp review replaces the fallback and stays dismissed", async () => {
  const w = await fleetWith(() => "")
  w.set([
    blocked({
      program: "omp",
      status: { state: "blocked", kind: "permission", msg: "Review plan: deploy" },
    }),
  ])
  await w.permission.pass()
  const [fallback] = await w.asks.listOpen()
  expect(fallback?.agent.terminal_only).toBe(true)
  const { ask } = await w.asks.create(
    { address: "t1", title: "Fix it", session: "s" },
    { question: "Approve omp's plan?", source: "hook", dedupe_key: "omp:plan:review" },
  )
  await w.permission.pass()
  expect((await w.asks.listOpen()).map((one) => one.id)).toEqual([ask.id])
  await w.asks.drop(ask.id)
  await w.permission.pass()
  expect((await w.asks.get(fallback!.id)).state).toBe("withdrawn")
  expect(w.pressed).toEqual([])
})

const dialogScreen = (body: string) =>
  [
    "─".repeat(20),
    " Bash command",
    ` ${body}`,
    " Do you want to proceed?",
    " ❯ 1. Yes",
    "   2. No",
  ].join("\n")

test("an answer pressed once; one that cannot be pressed is reported once, never again", async () => {
  const w = await fleetWith(() => dialogScreen("rm -rf build"))
  await w.permission.pass()
  const [filed] = await w.asks.listOpen()
  expect(filed?.question).toBe("Allow rm -rf build?")
  await w.asks.answer(filed!.id, { choice: "allow" })
  await Bun.sleep(50)
  await w.permission.pass()
  await w.permission.pass()
  expect(w.pressed).toEqual(["1"])

  // The next prompt is answered in throne after the terminal moved on: nothing is pressed.
  const next = blocked({ statusMs: 2000 }, { ...bash, body: "git push" })
  w.set([next])
  await w.permission.pass()
  const [second] = await w.asks.listOpen()
  w.set([blocked({ status: { state: "working", kind: null, msg: null }, statusMs: 3000 })])
  await w.asks.answer(second!.id, { choice: "deny" })
  await Bun.sleep(50)
  const settled = w.changes()
  for (let i = 0; i < 3; i++) await w.permission.pass()
  await Bun.sleep(50)
  expect(w.pressed).toEqual(["1"])
  expect(w.changes()).toBe(settled)
  expect((await w.asks.get(second!.id)).answer?.label).toBe(
    "the dialog was no longer on screen: nothing was pressed",
  )
})

test("a dialog's countdown ticks: still one ask, and its answer is pressed", async () => {
  const left = (time: string) =>
    `rm -rf build\n ⚠ Claude Code will automatically block this request in ${time}, to avoid holding up an\n unattended session`
  let now = "1:43"
  const w = await fleetWith(() => dialogScreen(left(now)))
  const filed = new Set<string>()
  // The sentence can come up after the dialog did.
  for (now of ["", "1:43", "1:42", "0:59", "9s"]) {
    w.set([blocked({}, now ? { ...bash, body: left(now) } : bash)])
    await w.permission.pass()
    for (const one of await w.asks.listOpen()) filed.add(one.id)
  }
  // Filed again each second, the earlier ones withdrawn, would be five.
  expect(filed.size).toBe(1)
  // Answered a second later than the fleet last read it.
  now = "8s"
  await w.asks.answer([...filed][0]!, { choice: "deny" })
  await Bun.sleep(50)
  await w.permission.pass()
  expect(w.pressed).toEqual(["2"])
})

test("a prompt not read off its screen again yet keeps its ask: throne just started", async () => {
  const w = await fleetWith(() => "")
  await w.permission.pass()
  const [filed] = await w.asks.listOpen()
  w.set([blocked({ status: { state: "blocked", kind: "permission", msg: "permission prompt" } })])
  await w.permission.pass()
  expect((await w.asks.get(filed!.id)).state).toBe("open")
  // Read again, wrapped another way: the same dialog.
  w.set([blocked({}, { ...bash, body: "rm -rf\n  build" })])
  await w.permission.pass()
  expect((await w.asks.listOpen()).map((one) => one.id)).toEqual([filed!.id])
  w.set([blocked({ status: { state: "idle", kind: null, msg: null }, statusMs: 5000 })])
  await w.permission.pass()
  expect((await w.asks.get(filed!.id)).state).toBe("withdrawn")
})

test("an agent's own ask under a permission-like key is never taken for one", async () => {
  const w = await fleetWith(() => "")
  w.set([blocked({ status: { state: "working", kind: null, msg: null } })])
  const own = await w.asks.create(
    { address: "t1", title: "Fix it" },
    { question: "Deploy?", options: [{ label: "Yes" }], dedupe_key: "permission:deploy" },
  )
  await w.permission.pass()
  expect((await w.asks.get(own.ask.id)).state).toBe("open")
})
