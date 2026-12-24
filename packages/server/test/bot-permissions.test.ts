// A bot's permission dialog as its owner's ask (bot-permissions.ts): filed
// once, known by one id while it is up, and pressed only while the very
// command it was filed for is on screen.
import { expect, test } from "bun:test"
import type { Store } from "@throne/chat-server"
import type { PermissionDialog, Terminal } from "@throne/protocol"
import { BotPermissions } from "../src/bot-permissions.ts"
import { chatByLines, chatLabel } from "../src/bot-place.ts"
import { permissionDialog } from "../src/dialogs.ts"

const screenOf = (command: string) =>
  [
    "─".repeat(40),
    " Bash command",
    "╌".repeat(40),
    `   ${command}`,
    "╌".repeat(40),
    " Do you want to proceed?",
    " ❯ 1. Yes",
    "   2. No",
    "",
  ].join("\n")

/** One bot, one terminal, and Chat's asks as far as this reaches them. */
function world() {
  const asks: Array<{
    permission_request_id: string
    permission: string
    state: string
    created_at: string
  }> = []
  const state = {
    command: "ls",
    statusMs: 1_000,
    blocked: true,
    read: true,
    refuse: undefined as string | undefined,
    labels: { "throne.kind": "bot", "throne.bot": "echo", [chatLabel]: chatByLines } as Record<
      string,
      string
    >,
    keys: [] as string[],
  }
  const dialog = (): PermissionDialog => permissionDialog(screenOf(state.command))!
  const terminal = () =>
    ({
      address: "t1",
      live: true,
      createdMs: 0,
      labels: state.labels,
      statusMs: state.statusMs,
      status: state.blocked
        ? {
            state: "blocked",
            kind: "permission",
            msg: "Bash",
            permission: state.read ? dialog() : undefined,
          }
        : { state: "idle" },
    }) as unknown as Terminal
  const store = {
    db: {
      get: async (sql: string) =>
        sql.includes("chat_bots") ? { id: "b_1" } : asks.toReversed()[0],
      all: async () => asks.filter((one) => one.state === "open"),
    },
    permissionRequest: async (_: string, req: Parameters<Store["permissionRequest"]>[1]) => {
      if (state.refuse) throw Object.assign(new Error("refused"), { code: state.refuse })
      asks.push({
        permission_request_id: req.request_id,
        permission: JSON.stringify(req),
        state: "open",
        created_at: new Date(state.statusMs + 100).toISOString(),
      })
      return { ask_id: `ask_${asks.length}` }
    },
    expirePermissionAsks: async () => {
      for (const one of asks) if (one.state === "open") one.state = "expired"
      return 0
    },
  } as unknown as Store
  const make = () =>
    new BotPermissions({
      store,
      terminals: () => [terminal()],
      call: async <T>(method: string, params: Record<string, unknown>) => {
        if (method === "terminal.keys") state.keys.push(...(params.keys as string[]))
        return { text: screenOf(state.command) } as T
      },
      sleep: async () => {},
    })
  return { asks, state, make }
}

test("a verdict for one command is not pressed on the next Bash dialog", async () => {
  const { asks, state, make } = world()
  const permissions = make()
  await permissions.pass()
  const first = asks[0]!.permission_request_id
  // The status still shows the first dialog; the screen already shows another.
  const shown = state.command
  const answered = permissions.answer("echo", first, "allow")
  state.command = "rm -rf /"
  await expect(answered).rejects.toThrow("nothing was pressed")
  expect(state.keys).toEqual([])
  state.command = shown
  await permissions.answer("echo", first, "allow")
  expect(state.keys.length).toBeGreaterThan(0)
})

test("one dialog keeps its id as its status time drifts, across a reconnect and a restart", async () => {
  const { asks, state, make } = world()
  const permissions = make()
  await permissions.pass()
  const id = asks[0]!.permission_request_id
  state.statusMs += 2
  await permissions.pass()
  // Blocked and not read again yet: nothing expires.
  state.read = false
  await permissions.pass()
  state.read = true
  state.statusMs += 3
  await permissions.pass()
  expect(asks.map((one) => one.state)).toEqual(["open"])
  await permissions.answer("echo", id, "allow")

  const restarted = make()
  state.statusMs += 2
  await restarted.pass()
  expect(asks.map((one) => one.state)).toEqual(["open"])
  await restarted.answer("echo", id, "allow")

  // A later dialog of the same words is another.
  state.blocked = false
  await restarted.pass()
  state.blocked = true
  state.statusMs += 60_000
  await restarted.pass()
  expect(asks.map((one) => one.state)).toEqual(["expired", "open"])
  expect(asks[1]!.permission_request_id).not.toBe(id)
})

test("a dialog's countdown runs on: one ask, across a restart too", async () => {
  const { asks, state, make } = world()
  const left = (time: string) =>
    `ls\n ⚠ Claude Code will automatically block this request in ${time}, to avoid holding up an unattended session`
  const permissions = make()
  for (const time of ["1:43", "1:42", "9s"]) {
    state.command = left(time)
    await permissions.pass()
  }
  const restarted = make()
  state.command = left("8s")
  state.statusMs += 2
  await restarted.pass()
  expect(asks.map((one) => one.state)).toEqual(["open"])
  await restarted.answer("echo", asks[0]!.permission_request_id, "deny")
  expect(state.keys.length).toBeGreaterThan(0)
})

test("a refused or failed filing is tried again", async () => {
  const { asks, state, make } = world()
  const permissions = make()
  state.refuse = "permission_relay_off"
  await permissions.pass()
  expect(asks).toEqual([])
  state.refuse = "no_database"
  await permissions.pass()
  state.refuse = undefined
  await permissions.pass()
  await permissions.pass()
  expect(asks).toHaveLength(1)
})

test("a session that relays its own approvals is left to it", async () => {
  const { asks, state, make } = world()
  delete state.labels[chatLabel]
  await make().pass()
  expect(asks).toEqual([])
})
